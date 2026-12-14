import { type InstallScope, type InstallTarget } from './targets.js';
/** 仅当目标宿主不存在任何非链接的真实 Evolve Skill 或 Agent 文件且存在受管链接时，才判定为纯链接目标。 */
export declare function isManagedTargetLinkedOnly(target: InstallTarget, root: string): boolean;
export declare function buildManagedInstructions(skillsLabels: string[], newline: string): string;
export declare function buildPluginRulesMarkdown(): string;
export declare function provisionInstructions(path: string, skillsLabels: string[], installBase?: string): void;
export declare function activeInstructionLabels(root: string, scope: InstallScope, instructionsPath: string, explicitLabels: string[]): string[];
export declare function managedInstructionStatus(path: string, skillsLabels: string[]): "custom" | "missing" | "up_to_date" | "outdated" | "invalid" | "unmanaged";
