/**
 * slug.ts — 实体名 → 稳定文件名 slug
 *
 * dedup（去重合并）的基础：同一实体名两次摄取必须产出同一 slug，
 * 这样第二次摄取能命中已存在的 `wiki/<type>/<slug>.md` 走合并而非新建。
 *
 * 规则（PRD FR-4 / INTERFACE §2，源中英混合）：
 *   - 英文/数字：转小写，空格与标点转连字符，去首尾/重复连字符。
 *   - 中文（CJK）：保留汉字本身，只去空格（不转拼音、不丢弃）。
 *   - 混合：分别按上面规则处理后拼接（`Redis 主从` → `redis-主从`）。
 */
/**
 * 把实体名/标题归一化为稳定 slug。
 *
 * 实现策略：逐字符扫描，分成「CJK 段」与「拉丁/数字段」交替的 token，
 * 段之间用连字符连接；拉丁段转小写；其余字符（空格、标点）都视作段边界。
 */
export declare function slugify(input: string): string;
/** 把 type 映射到目录名；未知但合法的 type 以自身作 generic 目录，非法值归 other。 */
export declare function dirForType(type: string): string;
/**
 * 计算某页的 wiki 相对路径（含 `wiki/` 前缀），用于落盘与 dedup 命中。
 * @param type 页面类型（source/entity/concept/...）
 * @param title 实体名/标题
 */
export declare function pageRelPath(type: string, title: string): string;
