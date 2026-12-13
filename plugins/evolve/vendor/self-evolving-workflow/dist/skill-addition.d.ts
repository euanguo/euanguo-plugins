export type SkillPriority = 'high' | 'normal' | 'low';
export type SkillLearningPlacement = 'inline' | 'linked' | 'indexed';
/** Skill 文件变更；`content: null` 表示删除该文件。 */
export interface SkillFileChange {
    path: string;
    content: string | null;
}
export interface SkillLearning {
    id: string;
    placement: SkillLearningPlacement;
    document?: string;
}
export declare const learningIndex = "references/learnings/index.md";
export declare function learningDocument(id: string): string;
/** 列出 Skill 入口与可选索引中现存的 learning。 */
export declare function listSkillLearnings(entryText: string, indexText?: string): SkillLearning[];
export declare function draftSkillAddition(input: {
    entry: string;
    priority: SkillPriority;
    instruction: string;
    sources: string[];
    when?: string;
    supersedes?: string[];
}): {
    baseline: {
        path: string;
        sha256: string;
    };
    changes: SkillFileChange[];
    supersedes?: string[] | undefined;
    when?: string | undefined;
    id: string;
    operation: "add" | "supersede";
    priority: SkillPriority;
    sources: string[];
    instruction: string;
};
/** 退役已有 learning：移除入口块、索引条目与对应文档，不新增内容。 */
export declare function draftSkillRetirement(input: {
    entry: string;
    retire: string[];
    sources: string[];
    reason?: string;
}): {
    baseline: {
        path: string;
        sha256: string;
    };
    changes: SkillFileChange[];
    reason?: string | undefined;
    id: string;
    operation: "retire";
    retire: string[];
    sources: string[];
};
export type SkillAddition = ReturnType<typeof draftSkillAddition>;
export type SkillRetirement = ReturnType<typeof draftSkillRetirement>;
