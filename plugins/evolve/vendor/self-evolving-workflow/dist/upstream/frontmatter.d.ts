/**
 * frontmatter.ts — YAML frontmatter 的解析与构造。
 *
 * 产出页必须带合法 YAML frontmatter（被现有 manager scanWikiDir/BM25/graph 依赖）：
 *   type(必填) / title / sources(我方扩展) / description / tags / timestamp(OKF 推荐)
 *
 * 这里提供：
 *   - parseFrontmatter：从页内容拆出 frontmatter 对象 + 正文（用于合并/读 locked）。
 *   - buildPage：把 frontmatter 字段 + 正文拼成合规页内容（产出/重写时用）。
 *   - isLocked / readSources：合并逻辑用到的便捷读取。
 *
 * 用仓库已有的 `yaml` 依赖解析，宽容消费（坏 frontmatter 不抛错，按空处理）。
 */
export interface PageFrontmatter {
    type: string;
    title?: string;
    description?: string;
    sources?: string[];
    tags?: string[];
    timestamp?: string;
    locked?: boolean;
    /** 保留任何额外字段，round-trip 时不丢（OKF 宽容消费精神）。 */
    [key: string]: unknown;
}
export interface ParsedPage {
    frontmatter: PageFrontmatter;
    body: string;
    /** 是否成功解析到 frontmatter 块。 */
    hasFrontmatter: boolean;
}
/**
 * 拆分页内容为 frontmatter + 正文。无 frontmatter 时返回 `{type:"other"}` 占位。
 * 解析失败（坏 YAML）时宽容降级，不抛错。
 */
export declare function parseFrontmatter(content: string): ParsedPage;
/** 目标页是否被用户手工锁定（page/write 注入 locked:true）。锁定页 ingest 必须跳过。 */
export declare function isLocked(content: string): boolean;
/** 读取页声明的 sources 列表（raw/rm 级联依赖）。 */
export declare function readSources(content: string): string[];
/**
 * 把 frontmatter + 正文拼成合规页内容。
 *
 * - `type` 必填；缺失时填 "other"（OKF：consumer 容忍未知 type）。
 * - 永不写 `locked` 字段（仅 page/write 注入；自研产出页不带 locked）。
 * - 字段顺序固定（type→title→description→sources→tags→timestamp→其它），可读性更稳。
 */
export declare function buildPage(frontmatter: PageFrontmatter, body: string): string;
