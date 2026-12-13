import { type SkillLearning } from './skill-addition.js';
/** learning 数量超过阈值时，应把它们整合进 Skill 正文而不是继续追加。 */
export declare const LEARNING_LIMITS: {
    readonly inline: 3;
    readonly total: 8;
};
export interface LearningUsage extends SkillLearning {
    eligible_runs: number;
    exposures: number;
    clean: number;
    non_clean: number;
    last_exposed_at?: string;
    recommendation: 'keep' | 'retire_candidate' | 'unused';
}
/** 判断 learning 数量是否需要走 ew-skill-design 整合。 */
export declare function learningBloat(learnings: SkillLearning[]): {
    inline: number;
    total: number;
    consolidate_recommended: boolean;
    reasons: string[];
};
/** 读取当前 Skill 包中的 learning 清单。 */
export declare function readSkillLearnings(entry: string): SkillLearning[];
/**
 * 基于已封存 Run 的 Skill 读取记录统计每条 learning 的暴露次数与结局。
 * 统计是相关性而非因果：仅用于提示 retire / consolidate 候选，不自动修改 Skill。
 */
export declare function skillLearningUsage(root: string, entry: string): {
    learnings: LearningUsage[];
    inline: number;
    total: number;
    consolidate_recommended: boolean;
    reasons: string[];
    schema_version: string;
    entry: string;
    package_path: string;
    observed_runs: number;
};
