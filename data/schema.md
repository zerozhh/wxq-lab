# 数据结构说明

> 注：下文英雄/棋手/装备三节的示例是 2026-09-14 的初版草稿，与现有文件已有出入。现文件由 `scripts/split-database.mjs` 从官网卡牌库生成，**字段以实际文件为准**（如英雄含 `rawId/price/quality/faction/properties/skill/awakening`，详情在各对应的 `*-details.json`）。

所有 JSON 为数组或对象，条目通用字段：

- `id`：游戏内 ID（英雄/装备为数字 ID，与 datawxq 静态资源路径一致）
- `name`：名称
- `source`：数据来源（URL 或 "user-screenshot" / "community"）
- `verified`：true=官方或实测确认；false=社区资料待验证
- `updatedAt`：录入日期

## heroes.json（英雄牌）
```json
{
  "id": 5141, "name": "亚连", "faction": "日落海", "tier": 2,
  "skill": {},            // 技能描述：{base, lv10, lv40, lv100, awakened}
  "stats": null,          // 基础面板 {hp, attack, attackSpeed...}——wiki 不展示，需游戏截图转录
  "source": "datawxq.com", "verified": false, "updatedAt": "2026-09-14"
}
```

## commanders.json（棋手）
```json
{
  "id": "r8", "name": "白歌",
  "skill": {},            // 专属技能
  "secretQuest": {},      // 秘技任务 → 秘技牌
  "coreTalent": {},       // 6 级专属天赋
  "source": "wxq.qq.com", "verified": true, "updatedAt": "2026-09-14"
}
```

## equipment.json（装备牌）
```json
{
  "id": 643602, "name": "极寒风暴", "kind": "completed",  // component=小件 | completed=成品
  "effects": {}, "source": "datawxq.com", "verified": false, "updatedAt": "2026-09-14"
}
```

## talents.json（天赋牌）
升级 3 选 1：1 阶铜 / 2 阶银 / 3 阶金；白银段位起每局 1 次刷新；同级玩家品阶相同。

## effects.json / effect-details.json（效果牌）
2026-09 之后万象棋新增的牌类，对局里最常见（2026-12 抽样 12 局：效果牌 355 张 vs 天赋 40 张）。结构与天赋相同（`id` / `name` / `quality` / `description` / `group` / `image` / `icon`）；对局检索聚合里 `cardType: "effect"` 的行按 id 到这里查名字。

## meta/&lt;日期&gt;/（每日统计快照）
- `api/*.json`：数据站公开接口的原始响应——`heroes` / `commanders` / `equipment`（近 7 天榜单）、`trend-hero`（6 小时粒度趋势，`endExclusive` 是数据截止时间）、`equipment-fit`、`lineups`
- `source.json`（2026-12-02 起）：`source` / `fetchedAt` / `dataAsOf`（数据截止时间）/ `patch`（所属补丁）/ `rankingSignature` / `identicalDays`——判断一份快照是否过期的依据
- `summary.md`：教练简报口径的当日摘要
- `explore-sample.json` / `comp-stats.json`：对局采样与阵容条件查询（Actions 采集时生成）
- `raw/*.json` / `capture-report.md`：浏览器全量抓取模式（`WXQ_FULL=1`，`scripts/capture.mjs`）的产物，仅 2026-09-14 有

**2026-09-20 → 11-28 的 69 份快照是冻结数据**（请求写死 `version=v1`，榜单/趋势/对局采样停在首发版），不可当作当天的版本环境引用；审计命令 `node scripts/snapshot-guard.mjs`。

## matches/（复盘记录）
```json
{
  "date": "2026-09-14", "rank": 2, "commander": "白歌",
  "finalLineup": [{"hero": "曹操", "level": 100, "equip": ["名刀·司命"]}],
  "keyTalents": [], "keyMoments": [], "opponents": [],
  "conclusions": [], "actions": []
}
```
