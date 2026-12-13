export type SkillRetentionRoute = 'wiki' | 'skill-addition' | 'skill-design';
export interface SkillRouteContext {
    content: string;
    sources: string[];
    matchedEntry?: string | null;
    relatedEntries?: string[];
    skillId?: string;
    skillVersion?: string;
    signalKinds?: string[];
    repeatCount?: number;
    stepCount?: number;
    crossSkill?: boolean;
    requiresNewContract?: boolean;
    requiresNewArtifacts?: boolean;
    requiresRouting?: boolean;
    explicitSkillIntent?: boolean;
    /** 目标 Skill 当前 learning 清单统计；超过阈值时转为整合设计。 */
    learnings?: {
        inline: number;
        total: number;
        consolidate_recommended: boolean;
        reasons: string[];
    };
}
export interface SkillRouteDecision {
    route: SkillRetentionRoute;
    confidence: 'high' | 'medium' | 'low';
    reasons: string[];
    invoke_meta_skill: boolean;
    meta_skill?: {
        id: 'ew-skill-design';
        mode: 'design';
        instruction: string;
    };
    priority?: 'high' | 'normal' | 'low';
}
export declare function decideSkillRoute(input: SkillRouteContext): SkillRouteDecision;
