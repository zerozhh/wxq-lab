#!/usr/bin/env node
/**
 * snapshot-guard.mjs — 快照新鲜度护栏（fetch-meta.mjs 落盘前调用；也可单独审计历史快照）
 *
 * 背景：2026-09-20 → 11-28 的 69 份快照天天显示「采集成功」，实际拿到的全是首发版（version=v1）的
 * 冻结数据——趋势截止时间停在 09-17，榜单数字两个多月不变，却没有任何检查发现。
 *
 * 两道检查，任一不过就让当日采集失败，绝不把过期/冻结的数据存成「今天的版本环境」：
 *   1) trendFreshness       趋势接口自带截止时间 endExclusive，必须落在最近 MAX_LAG_HOURS 小时内
 *   2) consecutiveSameDays  英雄/棋手/装备三张榜单的语义签名与此前快照连续 SAME_DAYS 天相同 → 判定冻结
 *                           按「语义」而非字节比较：同一份数据会被后端用不同键序序列化，比字节会漏判
 *
 * 用法：
 *   node scripts/snapshot-guard.mjs             审计 data/meta/ 全部快照，列出过期与冻结的日期段
 *   node scripts/snapshot-guard.mjs 2026-11-28  审计单日
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_LAG_HOURS = 48; // 趋势截止时间允许的最大滞后
export const SAME_DAYS = 3;      // 连续多少天榜单完全相同判为冻结（含当日）
export const RANKINGS = ['heroes', 'commanders', 'equipment'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 规范化：对象键排序、数组保序 → 同一份数据不论键序都得到同一字符串 */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** 三张榜单的语义签名（base + 每行全部字段，保持榜单顺序）；files = { heroes, commanders, equipment } 接口原始响应 */
export function rankingSignature(files) {
  const h = createHash('sha1');
  for (const name of RANKINGS) h.update(canonical(files[name]?.data ?? null)).update('\n');
  return h.digest('hex');
}

const iso = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

/** 趋势数据的截止时间（毫秒）：优先 endExclusive，缺失时用最后一个桶的起点 + 桶宽推算 */
function trendEnd(trend) {
  const d = trend?.data;
  if (Number.isFinite(d?.endExclusive)) return d.endExclusive;
  const last = Array.isArray(d?.timestamps) ? d.timestamps.at(-1) : NaN;
  if (Number.isFinite(last) && Number.isFinite(d?.bucketHours)) return last + d.bucketHours * 3.6e6;
  return NaN;
}

/** 趋势新鲜度：截止时间距 now 超过 MAX_LAG_HOURS 即判定数据源在返回过期数据 */
export function trendFreshness(trend, now = Date.now()) {
  const end = trendEnd(trend);
  if (!Number.isFinite(end)) {
    return { ok: false, endExclusive: null, lagHours: null, reason: '趋势数据缺少截止时间（endExclusive / timestamps），无法判断新鲜度' };
  }
  const lagHours = (now - end) / 3.6e6;
  if (lagHours > MAX_LAG_HOURS) {
    return {
      ok: false, endExclusive: end, lagHours,
      reason: `趋势数据截止于 ${iso(end)}，距抓取时刻已 ${lagHours.toFixed(0)} 小时（上限 ${MAX_LAG_HOURS}）——数据源在返回过期数据`,
    };
  }
  return { ok: true, endExclusive: end, lagHours };
}

/** 读某日三张榜单；缺任一文件返回 null（不参与比较） */
export async function readRankings(dir) {
  try {
    const files = {};
    for (const name of RANKINGS) files[name] = JSON.parse(await readFile(path.join(dir, 'api', `${name}.json`), 'utf8'));
    return files;
  } catch {
    return null;
  }
}

/**
 * 当日签名与此前的快照逐日比较（缺榜单的中断日跳过），返回连续相同的天数（含当日）。
 * 返回值 ≥ SAME_DAYS 即判定冻结。
 */
export async function consecutiveSameDays(metaDir, date, signature) {
  let names;
  try {
    names = (await readdir(metaDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && DATE_RE.test(d.name) && d.name < date)
      .map((d) => d.name).sort().reverse();
  } catch {
    return 1; // 没有历史快照目录：无从比较
  }
  let days = 1;
  for (const name of names) {
    const files = await readRankings(path.join(metaDir, name));
    if (!files) continue;
    if (rankingSignature(files) !== signature) break;
    days += 1;
  }
  return days;
}

// ---------- 命令行：审计历史快照 ----------
async function audit(only) {
  const metaDir = path.resolve('data/meta');
  const dates = (await readdir(metaDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && DATE_RE.test(d.name) && (!only || d.name === only))
    .map((d) => d.name).sort();
  if (!dates.length) { console.log('data/meta 下没有快照'); return; }

  const rows = [];
  let prev = null;
  for (const date of dates) {
    const dir = path.join(metaDir, date);
    const files = await readRankings(dir);
    let trend = null;
    try { trend = JSON.parse(await readFile(path.join(dir, 'api', 'trend-hero.json'), 'utf8')); } catch {}
    // 以快照日 23:59Z 作为「抓取时刻」的宽松上界：到当天结束趋势仍过期才判过期
    const f = trendFreshness(trend, Date.parse(`${date}T23:59:59Z`));
    const signature = files ? rankingSignature(files) : null;
    rows.push({
      date,
      trend: !trend?.data ? '无趋势数据' : f.ok ? '正常' : '过期',
      lagDays: Math.max(0, Math.floor((f.lagHours ?? 0) / 24)),
      trendEnd: f.endExclusive,
      ranking: !signature ? '缺榜单' : signature === prev ? '与前一份相同' : '有变化',
    });
    if (signature) prev = signature;
  }

  // 状态相同的连续日期压成一段
  const runs = [];
  for (const r of rows) {
    const last = runs.at(-1);
    if (last && last.trend === r.trend && last.ranking === r.ranking) {
      last.to = r.date; last.n += 1; last.lagDays = Math.max(last.lagDays, r.lagDays);
    } else {
      runs.push({ from: r.date, to: r.date, n: 1, trend: r.trend, ranking: r.ranking, lagDays: r.lagDays, trendEnd: r.trendEnd });
    }
  }

  console.log(`快照审计 data/meta（${dates.length} 天；口径：趋势截止时间滞后 ≤ ${MAX_LAG_HOURS}h，且榜单较前一份有变化）\n`);
  console.log(['日期段'.padEnd(27), '天数'.padEnd(6), '趋势截止'.padEnd(17), '最大滞后'.padEnd(9), '榜单'].join(''));
  const tally = {};
  for (const r of runs) {
    const span = r.from === r.to ? r.from : `${r.from} → ${r.to}`;
    const bad = r.trend !== '正常' || r.ranking !== '有变化';
    const verdict = bad ? (r.trend === '过期' ? '过期' : r.ranking === '与前一份相同' ? '冻结' : '无法判断') : '正常';
    tally[verdict] = (tally[verdict] || 0) + r.n;
    console.log([span.padEnd(29), String(r.n).padEnd(8), (r.trendEnd ? iso(r.trendEnd).slice(0, 10) : '—').padEnd(17), `${r.lagDays} 天`.padEnd(10), r.ranking.padEnd(14), bad ? `✗ ${verdict}` : '✓ 正常'].join(''));
  }
  console.log(`\n汇总：${Object.entries(tally).map(([k, v]) => `${k} ${v} 天`).join(' · ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await audit(process.argv[2]);
}
