/**
 * prompts.ts — 摄取提示词（分析 / 系统 / 生成）。
 *
 * 描述角色（wiki 维护者）、页面类型与目录约定（OKF type）、FILE 块输出协议、
 * wikilink 约定、去重更新策略、输出语言策略。依据本仓库 PRD/INTERFACE。
 *
 * 支持两种摄取流程（PRD §4.2）：
 *   - 单阶段：源全文 + 模板 + 已有页清单 → 直接产出 FILE 块（buildGeneratePrompt）。
 *   - 两阶段（OQ-4）：先「分析」(buildAnalysisPrompt) 产出结构化抽取计划，
 *     再「生成」(buildGenerateFromAnalysisPrompt) 依据分析产出 FILE 块。
 *     好处：把"抽什么"与"落盘格式"解耦，质量更稳、格式更规整。
 */
import type { WikiTemplate } from "./template.js";
/** 已存在页的精简信息，用于让 LLM 感知"已有知识"并决定新建/更新。 */
export interface ExistingPageInfo {
    /** wiki 相对路径，如 wiki/entities/redis.md */
    relPath: string;
    title: string;
    type: string;
    description?: string;
}
/** 需要被更新的已存在页（命中 dedup 且未锁定），把原文给 LLM 做合并。 */
export interface PageForUpdate {
    relPath: string;
    content: string;
}
/** 分析阶段系统提示词：扮演"抽取规划者"，只产出结构化分析，不写页面。 */
export declare function buildAnalysisSystemPrompt(template: WikiTemplate): string;
/** 构造分析阶段用户提示词。 */
export declare function buildAnalysisPrompt(args: {
    sourceName: string;
    sourceText: string;
    existingPages: ExistingPageInfo[];
}): string;
/** 构造系统提示词：角色、格式契约、输出协议。 */
export declare function buildSystemPrompt(template: WikiTemplate): string;
/** 构造生成提示词（单阶段）：源全文 + 已有页清单 + 待更新页原文。 */
export declare function buildGeneratePrompt(args: {
    sourceName: string;
    sourceText: string;
    existingPages: ExistingPageInfo[];
    pagesToUpdate?: PageForUpdate[];
}): string;
/**
 * 构造"生成阶段"用户提示词（两阶段流程）：以分析结果为主输入，
 * 仍附源全文供查证细节。让 LLM 据此产出 FILE 块。
 */
export declare function buildGenerateFromAnalysisPrompt(args: {
    sourceName: string;
    sourceText: string;
    analysis: string;
    existingPages: ExistingPageInfo[];
}): string;
