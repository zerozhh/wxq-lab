#!/usr/bin/env node
/**
 * fetch-meta.mjs — 直连万象棋大数据 API，拉取当日统计并生成摘要
 *
 * 接口（公开无需鉴权；2026-09-14 抓包确认，2026-12-02 修订）：
 *   GET  api.datatft.com/wzwxq/rankings/{heroes|commanders|equipment}?time=7
 *   GET  api.datatft.com/wzwxq/ranking-trends?type=hero&time=7
 *   POST api.datatft.com/wzwxq/equipment-fit      body {}
 *   POST api.datatft.com/wzwxq/lineups/search     body {}
 *
 * ⚠️ 请求不要带 version。数据站按游戏补丁版本分库，不传时默认返回最新版本（2026-12-02 实测）；
 *    写死版本号会让快照悄悄停在一个已结束的补丁上——2026-09-20 → 11-28 的 69 份快照全部如此。
 *
 * 用法：node scripts/fetch-meta.mjs [YYYY-MM-DD]
 * 输出：data/meta/<date>/api/*.json + source.json（来源/补丁/数据截止时间）+ summary.md
 * 落盘纪律：全部接口拉取成功并通过新鲜度护栏（snapshot-guard.mjs）之后才写文件，
 *          失败时不留半成品快照目录（UI 会把最新目录当成最新快照）。
 */
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { rankingSignature, trendFreshness, consecutiveSameDays, SAME_DAYS } from './snapshot-guard.mjs';
import { currentPatch } from './datawxq-site.mjs';

const DATE = process.argv[2] || new Date().toISOString().slice(0, 10);
const OUT = path.resolve('data/meta', DATE);
const API_DIR = path.join(OUT, 'api');
const API = 'https://api.datatft.com/wzwxq';
const UA = 'wxq-lab/0.1 (personal research, 1 req/day)';

/** 拉一个接口并校验，返回原始响应体文本（不落盘） */
async function pull(name, url, opts) {
  const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Content-Type': 'application/json' } });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const body = await res.text();
  let json;
  try { json = JSON.parse(body); } catch { throw new Error(`${name}: 响应不是 JSON`); }
  // 数据源会以 HTTP 200 + code:42000 返回错误体（限流「系统异常」/ 版本不存在「该版本数据暂无」），
  // 绝不能把它存成快照覆盖好数据
  if (json.code !== 1 || json.data == null) {
    throw new Error(`${name}: 数据源异常 code=${json.code} ${json.message || ''}`);
  }
  return body;
}

const data = {};
const bodies = {};
const grab = async (name, url, opts) => {
  bodies[name] = await pull(name, url, opts);
  data[name] = JSON.parse(bodies[name]);
};

// 趋势接口最先拉：它自带截止时间，是判断「数据源是否在返回过期数据」的哨兵
await grab('trend-hero', `${API}/ranking-trends?type=hero&time=7`);
const fresh = trendFreshness(data['trend-hero']);
if (!fresh.ok) throw new Error(`快照护栏：${fresh.reason}`);

await grab('heroes', `${API}/rankings/heroes?time=7`);
await grab('commanders', `${API}/rankings/commanders?time=7`);
await grab('equipment', `${API}/rankings/equipment?time=7`);
await grab('equipment-fit', `${API}/equipment-fit`, { method: 'POST', body: '{}' });
await grab('lineups', `${API}/lineups/search`, { method: 'POST', body: '{}' });

// 护栏 2：三张榜单与此前快照连续 SAME_DAYS 天语义相同 → 数据源冻结
const signature = rankingSignature(data);
const sameDays = await consecutiveSameDays(path.resolve('data/meta'), DATE, signature);
if (sameDays >= SAME_DAYS) {
  throw new Error(`快照护栏：英雄/棋手/装备三张榜单与此前 ${sameDays - 1} 份快照完全相同（已连续 ${sameDays} 天）——数据源冻结，本次不落盘`);
}
if (sameDays > 1) console.error(`⚠️ 三张榜单与此前 ${sameDays - 1} 份快照完全相同；再相同一天将判定冻结并失败`);

// 快照归属补丁：取数据站版本清单的最新项，只用于打标签——拿不到不阻断采集
const { patch, fromCache, error: patchError } = await currentPatch();
const patchNote = patchError
  ? `数据站版本清单获取失败（${patchError}）${patch ? '，沿用上次缓存的清单' : ''}`
  : null;

// —— 生成摘要（英雄榜单的 id 需要用本地卡牌库翻译成名字）——
let heroNames = {};
try {
  const heroes = JSON.parse(await readFile('data/heroes.json', 'utf8'));
  heroNames = Object.fromEntries(heroes.map((h) => [String(h.id), h]));
} catch {}

const pct = (x) => (x * 100).toFixed(1) + '%';
const bj = (ms) => (ms == null ? '—' : new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }) + '（北京时间）');

const heroRows = data.heroes?.data?.rows || [];
const heroLines = heroRows
  .filter((r) => r.count >= 1000)
  .slice(0, 20)
  .map((r, i) => {
    const h = heroNames[String(r.id)];
    const name = h ? h.name : `id:${r.id}`;
    const meta = h ? `${h.faction ?? '?'}·${h.quality ?? '?'}阶` : '';
    return `| ${i + 1} | ${name} | ${meta} | ${r.count} | ${pct(r.firstRate)} | ${pct(r.top3Rate)} | ${r.avgPlacement?.toFixed(2)} | ${r.avgLevel?.toFixed(0)} |`;
  });

const cmdRows = (data.commanders?.data?.rows || []).slice(0, 12);
const cmdLines = cmdRows.map(
  (r, i) =>
    `| ${i + 1} | ${r.name} | ${r.count} | ${pct(r.firstRate)} | ${pct(r.top3Rate)} | ${r.avgPlacement?.toFixed(2)} |`
);

let lineupLines = [];
const lineups = data.lineups?.data?.lineups || [];
for (const l of lineups.slice(0, 10)) {
  // 接口自 2026-09-25 起只给英雄 id（不再带 heroName）：响应自带的 heroes[{id,name}] → 本地卡牌库，逐级兜底
  const nameOf = new Map((l.heroes || []).map((h) => [String(h.id), h.name]));
  const units = (l.recommendedUnits || [])
    .map((u) => {
      const name = nameOf.get(String(u.heroId)) || u.heroName || heroNames[String(u.heroId)]?.name || `id:${u.heroId}`;
      return `${name}${u.appearanceRate >= 0.9 ? '' : `(${pct(u.appearanceRate)})`}`;
    })
    .slice(0, 8)
    .join('、');
  const stats = l.firstRate != null ? ` 登顶${pct(l.firstRate)}/前三${pct(l.top3Rate)}` : '';
  lineupLines.push(`- ${l.name ? `**${l.name}**：` : ''}${units}${stats}`);
}

const eqRows = (data.equipment?.data?.rows || []).slice(0, 12);
let eqNames = {};
try {
  const eq = JSON.parse(await readFile('data/equipment.json', 'utf8'));
  const walk = (list) => {
    for (const e of list) {
      eqNames[String(e.id)] = e.name;
      (e.previewCards || []).forEach((p) => (eqNames[String(p.id)] = p.name));
    }
  };
  walk(eq);
  const details = JSON.parse(await readFile('data/equipment-details.json', 'utf8'));
  walk(details);
} catch {}
const eqLines = eqRows.map(
  (r, i) =>
    `| ${i + 1} | ${eqNames[String(r.id)] || `id:${r.id}`} | ${r.count} | ${pct(r.firstRate)} | ${pct(r.top3Rate)} | ${r.avgPlacement?.toFixed(2)} |`
);

const base = data.equipment?.data?.base;
const patchText = patch
  ? `补丁 ${patch.label}（${patch.value}${patch.since ? `，${patch.since} 起` : ''}）`
  : '补丁未知';
const md = [
  `# 万象棋版本环境摘要 ${DATE}`,
  '',
  `> 数据源：万象棋大数据（datawxq.com）· 近 7 天真实对局 · ${patchText} · 数据截至 ${bj(fresh.endExclusive)}`,
  `> 生成时间 ${bj(Date.now())}${base ? ` · 装备榜样本：${base.count} 场对局` : ''}${patchNote ? ` · ⚠️ ${patchNote}` : ''}`,
  '',
  '## 英雄榜单（按登顶率，样本 ≥1000 场）',
  '',
  '| # | 英雄 | 阵营·阶 | 样本 | 登顶率 | 前三率 | 平均名次 | 平均等级 |',
  '|---|---|---|---|---|---|---|---|',
  ...heroLines,
  '',
  '## 棋手榜单',
  '',
  '| # | 棋手 | 样本 | 登顶率 | 前三率 | 平均名次 |',
  '|---|---|---|---|---|---|',
  ...cmdLines,
  '',
  '## 装备榜单',
  '',
  '| # | 装备 | 样本 | 登顶率 | 前三率 | 平均名次 |',
  '|---|---|---|---|---|---|',
  ...eqLines,
  '',
  '## 热门阵容（top 10）',
  '',
  ...lineupLines,
  '',
].join('\n');

// —— 护栏全部通过，落盘 ——
const provenance = {
  source: 'api.datatft.com/wzwxq（万象棋大数据 datawxq.com 公开接口，scripts/fetch-meta.mjs 实测拉取）',
  verified: true,
  fetchedAt: new Date().toISOString(),
  windowDays: 7,
  sampleGames: data.heroes?.data?.base?.count ?? null,
  dataAsOf: fresh.endExclusive, // 趋势数据截止时间（毫秒时间戳）——判断这份快照是否过期的依据
  trendFrom: data['trend-hero']?.data?.timestamps?.[0] ?? null,
  patch: patch ? { ...patch } : null, // 抓取时数据站的当前补丁；近 7 天窗口在补丁切换当周可能跨两个补丁
  patchFromCache: fromCache,
  note: patchNote,
  rankingSignature: signature,
  identicalDays: sameDays,
};
await mkdir(API_DIR, { recursive: true });
for (const [name, body] of Object.entries(bodies)) {
  await writeFile(path.join(API_DIR, `${name}.json`), body);
}
await writeFile(path.join(OUT, 'source.json'), `${JSON.stringify(provenance, null, 1)}\n`);
await writeFile(path.join(OUT, 'summary.md'), md);
console.log(md);
console.log(`✅ 完成：${OUT}`);
