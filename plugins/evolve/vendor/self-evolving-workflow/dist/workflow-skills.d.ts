import { type WikiCategory } from './wiki-entry.js';
export interface ArtifactType {
    kind: string;
    schema: string;
    role: string;
    alias?: string;
}
export interface OutputSlot extends ArtifactType {
    path: string;
    required?: boolean;
}
export interface InputSlot extends ArtifactType {
    required?: boolean;
    accepts_negative_evidence?: boolean;
}
export interface WorkflowSkill {
    skill_id: string;
    commit: string;
    tree: string;
    package_path: string;
    entry: string;
    required_links: string[];
    consumes: InputSlot[];
    produces: OutputSlot[];
    gates: {
        entry: string[];
        exit: string[];
    };
    wiki_categories?: WikiCategory[];
    search_profile?: {
        wiki?: string[];
        memory?: string[];
    };
}
interface TreeMember {
    type: 'blob' | 'tree';
    object: string;
}
export declare const commandNames: string[];
export declare const projectSkillRoots: readonly ["skills", ".evolve/skills", ".agents/skills", ".codex/skills", ".claude/skills", ".agents/plugins/self-evolving-workflow/skills", ".codex/plugins/self-evolving-workflow/skills", ".claude/plugins/self-evolving-workflow/skills"];
export declare function workflowHash(bytes: Buffer | string): string;
export declare function workflowHead(root: string): string;
export declare function workflowPath(value: string, extension?: string): string;
export declare function workflowBlob(root: string, commit: string, path: string): Buffer;
export declare function workflowHeader(text: string): Record<string, unknown>;
export declare function workflowRecord(value: unknown, label: string): Record<string, unknown>;
export declare function workflowStrings(value: unknown, label: string): string[];
export declare function workflowMeta(value: unknown): ArtifactType;
export declare function readWorkflowMarkdown(root: string, skill: WorkflowSkill, path: string): {
    path: string;
    markdown: string;
    sha256: string;
};
export declare function readWorkflowLink(root: string, skill: WorkflowSkill, from: string, destination: string): {
    path: string;
    markdown: string;
    sha256: string;
};
export declare function findWorkflowPackageTree(root: string, commit: string, packageName: string, isStep: boolean, legacy?: boolean): {
    packagePath: string;
    tree: TreeMember;
} | undefined;
export declare function bindWorkflowSkill(root: string, command: string, commit?: string): WorkflowSkill;
export declare function workflowSkillEntryPath(root: string, skill: WorkflowSkill): string;
export declare function discoverWorkflowCommands(root: string, commit?: string): string[];
/** 一次扫描所有工作区技能目录下的未提交/未追踪改动路径。 */
export declare function scanWorkingTreeSkillDrift(root: string, scopePaths?: readonly string[]): string[];
export interface ValidateSkillOptions {
    workingTree?: boolean;
    dirtyFiles?: readonly string[];
}
export declare function validateWorkflowSkill(root: string, command: string, commit?: string | undefined, options?: ValidateSkillOptions): {
    validated: boolean;
    dirty_files?: string[] | undefined;
    warnings?: string[] | undefined;
    working_tree_dirty: boolean;
    version?: string | undefined;
    description: string;
    session_mode: string;
    disable_model_invocation: boolean;
    skill_id: string;
    commit: string;
    tree: string;
    package_path: string;
    entry: string;
    required_links: string[];
    consumes: InputSlot[];
    produces: OutputSlot[];
    gates: {
        entry: string[];
        exit: string[];
    };
    wiki_categories?: WikiCategory[];
    search_profile?: {
        wiki?: string[];
        memory?: string[];
    };
};
export {};
