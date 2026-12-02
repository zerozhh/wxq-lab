/**
 * datawxq-site.mjs — datawxq.com（万象棋大数据）前端结构的小工具，供 fetch-meta / extract-database 共用
 *
 * 官网是 Vue SPA：接口参数、统计版本清单、卡牌资料库都打包在 /assets/seo-*.js 这个共享模块里。
 * 模块名带内容哈希，官网每次发版都会变——所以一律先从首页找当前模块，绝不写死。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SITE = 'https://datawxq.com';
const UA = 'personal-research-bot/0.1 (static assets, 1 run/day)';
const CACHE_SOURCE = 'datawxq.com 前端内嵌的统计版本清单（scripts/datawxq-site.mjs 提取）';

const get = async (url) => {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.text();
};

/** 当前线上 seo-*.js 模块的站内路径（如 /assets/seo-OPvallEP.js）：首页 → 入口脚本 index-*.js 的依赖表 */
export async function seoChunkPath() {
  const entry = (await get(`${SITE}/`)).match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  if (!entry) throw new Error('datawxq.com 首页里找不到入口脚本 index-*.js（站点可能改版）');
  const chunk = (await get(SITE + entry)).match(/assets\/seo-[\w-]+\.js/)?.[0];
  if (!chunk) throw new Error('入口脚本里找不到 seo-*.js 模块（站点可能改版）');
  return `/${chunk}`;
}

/**
 * 数据站的「统计版本」清单 = 游戏补丁列表，首项为当前最新版本。
 * 清单是 seo 模块里的静态数组：[{value:"v261119",label:"v1.11.1"}, …, {value:"v1",label:"v260910"}]
 * value 是补丁日期编码（vYYMMDD，首发版写在 label 里），据此补出 since（上线日）。
 */
export async function fetchPatchList() {
  const js = await get(SITE + (await seoChunkPath()));
  const arr = js.match(/\[(?:\{value:"v\d{6}[a-z]?",label:"[^"]*"\},?)+(?:\{value:"v1",label:"[^"]*"\})?\]/)?.[0];
  if (!arr) throw new Error('seo-*.js 模块里找不到统计版本清单（站点可能改版）');
  return [...arr.matchAll(/\{value:"([^"]+)",label:"([^"]*)"\}/g)].map(([, value, label]) => {
    const ymd = (value.match(/^v(\d{6})/) || label.match(/^v(\d{6})/) || [])[1];
    return { value, label, since: ymd ? `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}` : null };
  });
}

/**
 * 当前补丁（清单首项）。清单有变化时写入 cacheFile（data/versions.json，随快照提交，留下补丁时间线）。
 * 永不抛错——补丁只是标签，不该阻断采集：拿不到最新清单时退回旧缓存（stale=true），连缓存都没有则 patch=null。
 */
export async function currentPatch(cacheFile = 'data/versions.json') {
  let cached = null;
  try { cached = JSON.parse(await readFile(cacheFile, 'utf8')); } catch {}
  try {
    const patches = await fetchPatchList();
    if (!patches.length) throw new Error('统计版本清单为空');
    if (JSON.stringify(cached?.patches) !== JSON.stringify(patches)) {
      await mkdir(path.dirname(cacheFile), { recursive: true });
      await writeFile(cacheFile, `${JSON.stringify({ source: CACHE_SOURCE, verified: true, updatedAt: new Date().toISOString(), patches }, null, 1)}\n`);
    }
    return { patch: patches[0], fromCache: false, stale: false, error: null };
  } catch (e) {
    return { patch: cached?.patches?.[0] ?? null, fromCache: true, stale: !!cached, error: String(e.message || e) };
  }
}
