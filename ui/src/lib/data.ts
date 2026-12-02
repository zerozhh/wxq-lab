// data.ts — 数据加载（fetch + 内存缓存）
import type {
  Hero, Commander, Equipment, Talent, Faction,
  RankingResponse, TrendResponse, LineupsResponse, Lineup, MetaSnapshot,
  EquipmentFitResponse, ExploreBody, ExploreResponse, ExploreMatch,
} from '../types';

const cache = new Map<string, Promise<unknown>>();

function j<T>(url: string): Promise<T> {
  if (!cache.has(url)) {
    cache.set(url, fetch(url).then((res) => {
      if (!res.ok) throw new Error(`${url} → ${res.status}`);
      return res.json() as Promise<T>;
    }));
  }
  return cache.get(url) as Promise<T>;
}

function post<T>(url: string, body: unknown): Promise<T> {
  if (!cache.has(url)) {
    cache.set(url, fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((res) => {
      if (!res.ok) throw new Error(`${url} → ${res.status}`);
      return res.json() as Promise<T>;
    }));
  }
  return cache.get(url) as Promise<T>;
}

export const db = {
  heroes: () => j<Hero[]>('/data/heroes.json'),
  heroDetails: () => j<Hero[]>('/data/hero-details.json'),
  commanders: () => j<Commander[]>('/data/commanders.json'),
  commanderDetails: () => j<Commander[]>('/data/commander-details.json'),
  equipment: () => j<Equipment[]>('/data/equipment.json'),
  equipmentDetails: () => j<Equipment[]>('/data/equipment-details.json'),
  talents: () => j<Talent[]>('/data/talents.json'),
  effects: () => j<Talent[]>('/data/effects.json'), // 效果牌：结构与天赋相同（data/effects.json）
  factions: () => j<Faction[]>('/data/factions.json'),
};

export async function metaDirs(): Promise<string[]> {
  return j<string[]>('/__/meta-dirs');
}

// 装备搭配：每件装备 × 携带英雄 × 胜率提升（经本地服务器代理规避 CORS）
export function equipmentFit(): Promise<EquipmentFitResponse> {
  return post<EquipmentFitResponse>('/api/datatft/equipment-fit', {});
}

// 装备搭配的快照回退：live 接口异常（如限流/42000）时，用最近一份有效的本地快照
export async function equipmentFitSnapshot(): Promise<EquipmentFitResponse | null> {
  let dirs: string[] = [];
  try { dirs = await metaDirs(); } catch { return null; }
  for (const d of dirs) {
    try {
      const r = await fetch(`/data/meta/${d}/api/equipment-fit.json`);
      if (!r.ok) continue;
      const body = await r.json() as EquipmentFitResponse;
      if (body?.data?.items?.length) return body;
    } catch { /* 试下一份 */ }
  }
  return null;
}

// 对局数组字段统一补齐：精简结构不带 hero_ids / hero_names / faction_ids / item_names，英雄信息只在 units 里
// （页面曾直接对 hero_ids 做 .slice，无条件查询一打开就报错）
function normalizeMatch(m: ExploreMatch): ExploreMatch {
  const units = m.units ?? [];
  return {
    ...m,
    hero_ids: m.hero_ids ?? units.map((u) => u.hero_id),
    hero_names: m.hero_names ?? units.map((u) => u.hero_name),
    faction_ids: m.faction_ids ?? [],
    item_names: m.item_names ?? [],
    talent_names: m.talent_names ?? [],
  };
}

// 对局检索：按英雄/棋手/装备/阵营/天赋筛选真实对局（POST /wzwxq/explore，经代理）
// 请求不要带 version（写死版本号会拿到已结束补丁的数据，2026-11-29 起直接报 42000）
export async function explore(body: ExploreBody): Promise<ExploreResponse> {
  const res = await post<ExploreResponse>('/api/datatft/explore', body);
  return res?.data ? { ...res, data: { ...res.data, matches: (res.data.matches ?? []).map(normalizeMatch) } } : res;
}

// 装备 id → 名称映射（基础装备 + 详情里的成装预览合并）
export async function equipNameMap(): Promise<Record<string, string>> {
  const [es, details] = await Promise.all([
    j<Equipment[]>('/data/equipment.json'),
    j<Equipment[]>('/data/equipment-details.json').catch(() => [] as Equipment[]),
  ]);
  const names: Record<string, string> = {};
  for (const e of [...es, ...details]) {
    names[String(e.id)] = e.name;
    (e.previewCards || []).forEach((pc) => (names[String(pc.id)] = pc.name));
  }
  return names;
}

// 装备 id → 名称+图标（阵容卡卡格上的小装备图标用）
// 注意：equipment-details.json 的顶层条目没有 image 字段，直接合并会把图标冲成 undefined
// ——所以顶层只写真值，previewCards（带 icon）最后写
export async function equipInfoMap(): Promise<Record<string, { name: string; image?: string }>> {
  const [es, details] = await Promise.all([
    j<Equipment[]>('/data/equipment.json'),
    j<Equipment[]>('/data/equipment-details.json').catch(() => [] as Equipment[]),
  ]);
  const info: Record<string, { name: string; image?: string }> = {};
  for (const e of [...es, ...details]) {
    if (e.image) info[String(e.id)] = { name: e.name, image: e.image };
  }
  for (const e of [...es, ...details]) {
    (e.previewCards || []).forEach((pc) => {
      info[String(pc.id)] = { name: pc.name, image: pc.image };
    });
  }
  return info;
}

// datawxq 自 2026-09-25 起不再返回 recommendedUnits[].heroName 与 coreHeroes[].name（只剩 id），
// 阵容卡因此只显示头像不显示名字。响应自带的 heroes[{id,name}] 覆盖阵容内全部英雄，
// 在加载层统一把名字补回来，组件层无需各自兜底；本地卡牌库作最后兜底。
function fillLineupNames(l: Lineup, fallback: Record<string, string>): Lineup {
  const nameOf = new Map<string, string>();
  for (const h of l.heroes ?? []) if (h.name) nameOf.set(String(h.id), h.name);
  for (const u of l.recommendedUnits ?? []) if (u.heroName) nameOf.set(String(u.heroId), u.heroName);
  for (const h of l.coreHeroes ?? []) if (typeof h !== 'string' && h.name) nameOf.set(String(h.id), h.name);
  const name = (id: string | undefined) => nameOf.get(String(id)) ?? fallback[String(id)] ?? '';
  return {
    ...l,
    coreHeroes: (l.coreHeroes ?? []).map((h) => (typeof h === 'string' ? h : { ...h, name: h.name || name(h.id) })),
    recommendedUnits: (l.recommendedUnits ?? []).map((u) => ({ ...u, heroName: u.heroName || name(u.heroId) })),
  };
}

export async function metaSnapshot(date: string): Promise<MetaSnapshot> {
  const base = `/data/meta/${date}/api`;
  const [heroes, commanders, equipment, lineups, trendHero, heroDb] = await Promise.all([
    j<RankingResponse>(`${base}/heroes.json`),
    j<RankingResponse>(`${base}/commanders.json`),
    j<RankingResponse>(`${base}/equipment.json`),
    j<LineupsResponse>(`${base}/lineups.json`),
    j<TrendResponse>(`${base}/trend-hero.json`).catch(() => null),
    db.heroes().catch(() => [] as Hero[]),
  ]);
  const heroNames = Object.fromEntries(heroDb.map((h) => [String(h.id), h.name]));
  const named: LineupsResponse = {
    ...lineups,
    data: { ...lineups.data, lineups: (lineups.data?.lineups ?? []).map((l) => fillLineupNames(l, heroNames)) },
  };
  return { date, heroes, commanders, equipment, lineups: named, trendHero };
}
