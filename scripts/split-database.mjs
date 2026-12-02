#!/usr/bin/env node
/**
 * split-database.mjs — 把 raw-database.json 拆分为结构化数据文件
 * 数据来自 datawxq 前端内嵌的官方卡牌资料库（权威来源）
 *
 * 用法：node scripts/split-database.mjs [raw 路径，默认 data/raw-database.json]
 *
 * 各数据集按「内容特征」定位，不按导出名：seo 模块里的导出名是压缩产物（bk/bj/cf…），
 * 官网每次发版都会变——2026-09-14 写死的键名到 09-21 就已对不上，写死必然过期。
 * 特征对不上时直接报错，绝不把错位的数据写进库。
 */
import { readFile, writeFile } from 'node:fs/promises';

const raw = JSON.parse(await readFile(process.argv[2] || 'data/raw-database.json', 'utf8'));
const arrays = Object.entries(raw)
  .filter(([, v]) => Array.isArray(v?.data))
  .map(([key, v]) => ({ key, rows: v.data }));
const has = (o, keys) => !!o && typeof o === 'object' && keys.every((k) => k in o);
const listOf = (hits) => hits.map((h) => `${h.key}:${h.rows.length}条`).join(' / ') || '无';
const pick = (label, spec, hits) => {
  if (hits.length !== 1) {
    throw new Error(`按特征 [${spec}] 定位「${label}」命中 ${hits.length} 个数组（${listOf(hits)}），应恰好 1 个——官网数据结构可能变了，先检查 extract-database.mjs 的产物`);
  }
  console.log(`${label.padEnd(19)} ← 导出 ${hits[0].key.padEnd(4)} ${hits[0].rows.length} 条`);
  return hits[0].rows;
};
const shaped = (keys) => arrays.filter((a) => a.rows.length && a.rows.filter((o) => has(o, keys)).length >= a.rows.length * 0.9);

/**
 * 详情表：英雄/装备/天赋三张同构（都带 cardGetDescription + typeName），按 type 字段区分。
 * 同一 type 还会按玩法再分一份（gameType：wanxiang = 万象大赛·排位主模式 / diamond = 钻石狂潮），
 * 只取万象大赛——教练服务的是排位，钻石狂潮的卡牌不入库。
 */
function findDetails(label, type) {
  const isMain = (o) => has(o, ['cardGetDescription', 'typeName']) && o.type === type && (o.gameType ?? 'wanxiang') === 'wanxiang';
  return pick(label, `cardGetDescription, typeName, type=${type}, gameType=wanxiang`, arrays.filter((a) => a.rows.length && a.rows.filter(isMain).length >= a.rows.length * 0.9));
}
/**
 * 基础表：同形数组可能有多份——英雄表与「全单位表」（多 9 个召唤物：小鹿、机械仆从、先知图腾…）字段完全相同，
 * 光看字段分不出来。以详情表为准：每一条都能在详情表里找到的候选里取最大的那份。
 */
function findBase(label, keys, detail) {
  const spec = `${keys.join(', ')}，且 id 全部出现在对应详情表`;
  const detailIds = new Set(detail.map((o) => String(o.id)));
  const ok = shaped(keys).filter((a) => a.rows.every((o) => detailIds.has(String(o.id))));
  if (!ok.length) return pick(label, spec, []);
  const best = ok.reduce((m, a) => (a.rows.length > m.rows.length ? a : m));
  return pick(label, spec, [best]);
}

const heroDetails = findDetails('hero-details', 'hero');
const heroes = findBase('heroes', ['rawId', 'faction', 'avatar', 'price', 'awakening'], heroDetails);
const commanders = pick('commanders', 'skillText, skillIcon, artwork, summary', shaped(['skillText', 'skillIcon', 'artwork', 'summary']));
const commanderDetails = pick('commander-details', 'lordId, roleIndex, videoId', shaped(['lordId', 'roleIndex', 'videoId']));
const equipmentDetails = findDetails('equipment-details', 'equipment');
const equipments = findBase('equipment', ['rawId', 'sourceCards', 'previewCards', 'subType'], equipmentDetails);
const talentDetails = findDetails('talent-details', 'talent');
const talents = findBase('talents', ['icon', 'group', 'quality'], talentDetails);
// 效果牌：2026-09 之后万象大赛新增的牌类，对局里的出现量已远超天赋（2026-12 抽样 355 张 vs 40 张）
const effectDetails = findDetails('effect-details', 'effect');
const effects = findBase('effects', ['icon', 'group', 'quality'], effectDetails);

// 棋手两表没有参与上面的互锚，单独校验：基础表每一条都要能在详情表里找到（id 按字符串比）
{
  const detailIds = new Set(commanderDetails.map((o) => String(o.id)));
  const missing = commanders.filter((o) => !detailIds.has(String(o.id)));
  if (missing.length) {
    throw new Error(`棋手基础表有 ${missing.length}/${commanders.length} 条在详情表里找不到（如 ${missing[0].id} ${missing[0].name}）——数据集可能定位错了`);
  }
}

// 旧种子里的社区笔记（T0 阵容标注等），按名字合并进新棋手数据
const SEED_NOTES = {
  小妲己: '逐鹿战术牌流（社区T0）',
  瑶妹: '瑶妹李信牺牲流（社区T0）',
  庄小鱼: '古币花木兰流（社区推荐）',
  乔汐: '乔汐司空震流（社区推荐）',
  白歌: '全员999流（官方推荐/社区T0）',
  常小娥: '海陆空流（官方推荐·新手友好）',
  镜: '6级天赋万镜（高阶秘技牌）',
  马可: '养猪流（官方推荐）',
  玉环: '日落海整备流核心棋手（社区T0）',
  香香: '图腾开团射（官方推荐/社区T0）；其普攻瞄准右上角，站位需避开',
  闹闹: '日落海整备流（官方推荐·新手丝滑上分）',
  小菟: '养成4个精英英雄',
  姜导: '养玄策/炸盾万血廉颇（社区T0）',
  明先生: '泳池派对全屏召唤流（官方推荐）',
};

const TODAY = new Date().toISOString().slice(0, 10);
const SOURCE = 'datawxq.com 前端内嵌官方卡牌库（scripts/extract-database.mjs 提取）';
const stamp = (o) => ({ ...o, source: SOURCE, verified: true, updatedAt: TODAY });

const heroList = heroes.map(stamp);
const commanderList = commanders.map((c) => ({ ...stamp(c), note: SEED_NOTES[c.name] || null }));
const equipmentList = equipments.map(stamp);
const talentList = talents.map(stamp);
const effectList = effects.map(stamp);

// 阵营从英雄数据派生
const factionMap = new Map();
for (const h of heroList) {
  if (!h.faction) continue;
  if (!factionMap.has(h.faction)) factionMap.set(h.faction, []);
  factionMap.get(h.faction).push(h.name);
}
const factions = [...factionMap.entries()].map(([name, list]) => ({
  name,
  heroes: list,
  bonus: null,
  note: name === '无阵营' ? '不依赖阵营羁绊' : null,
  source: '由 heroes.json 派生',
  verified: true,
  updatedAt: TODAY,
}));

const files = {
  'data/heroes.json': heroList,
  'data/hero-details.json': heroDetails,
  'data/commanders.json': commanderList,
  'data/commander-details.json': commanderDetails,
  'data/equipment.json': equipmentList,
  'data/equipment-details.json': equipmentDetails,
  'data/talents.json': talentList,
  'data/talent-details.json': talentDetails,
  'data/effects.json': effectList,
  'data/effect-details.json': effectDetails,
  'data/factions.json': factions,
};
for (const [file, data] of Object.entries(files)) {
  await writeFile(file, JSON.stringify(data, null, 1));
  console.log(`${file}: ${data.length} 条`);
}
