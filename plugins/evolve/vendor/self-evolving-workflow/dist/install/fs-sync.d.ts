import { type InstallManifest, type InstalledSkillRecord, type SkillRecordSource } from './targets.js';
export declare function directorySha256(rootDir: string): string;
/** 检测目录树内是否包含任意符号链接。 */
export declare function hasNestedSymlink(rootDir: string): boolean;
/** 递归校验源目录树不含符号链接，避免将未校验软链复制进宿主安装目录。 */
export declare function assertTreeHasNoSymlinks(rootDir: string): void;
/** 对比两个目录树的相对文件哈希，列出新增、删除或变更的相对路径。 */
export declare function listChangedFiles(bundleDir: string, diskDir: string): string[];
export declare function explicitSkillVersion(skillDir: string, warnings?: string[]): string | undefined;
export declare function skillVersion(skillDir: string, warnings?: string[]): string;
export declare function readManifestWithError(path: string): {
    manifest: InstallManifest;
    manifestError?: string;
};
export declare function readManifest(path: string): InstallManifest;
export declare function writeManifest(path: string, manifest: InstallManifest): void;
/** 无条件校验安装父目录链和真实解析路径均不包含软链越界。 */
export declare function validateInstallDirectory(base: string, targetDir: string, label?: string): void;
/** 将备份放在独立同级路径而非会被 `finally` 清理的 `stage` 目录内，确保回滚失败时原目录仍可恢复。 */
export declare function replacePathAtomic(staged: string, dest: string, backup?: boolean): void;
export declare function stageAndSyncDirectory(options: {
    parentDir: string;
    stagePrefix: string;
    itemName: string;
    dest: string;
    exists: boolean;
    prepareStaged: (stagedPath: string) => void;
}): void;
export declare function updateSkillRecord(records: Record<string, InstalledSkillRecord>, name: string, version: string, sha256: string, now: string, source?: SkillRecordSource): void;
export declare function isSha256Hex(value: string | undefined): boolean;
/** 比较标准三段语义化版本；非标准格式视为相等以免误判。 */
export declare function compareSemver(a: string, b: string): number;
/** 递归检测 Skill 目录树内是否包含本地 Evolve learning 标记或 `references/learnings/` 文档。 */
export declare function hasLocalLearnings(skillDir: string): boolean;
/** 收集当前 HEAD 上已应用且未回滚的 Skill replay 涉及的相对文件路径。 */
export declare function loadAppliedReplayFiles(projectRoot: string): Set<string>;
export declare function skillHasAppliedReplay(dest: string, projectRoot: string, appliedReplayFiles: ReadonlySet<string>): boolean;
/**
 * 识别已安装内置 Skill 是否存在本地自进化或三方分歧，防止 `evolve update` 无警告覆盖：
 * 1) 来自 `evolve skill sync` 的项目覆盖（`source === 'project_sync'`）
 * 2) 包含本地 `<!-- evolve:learning:... -->` 块或 `references/learnings/`
 * 3) 已应用且未回滚的 `evolve skill apply` Git replay 变更
 * 4) 本地 frontmatter 语义版本高于当前内置包版本
 * 5) 跨 CLI 升级的三方哈希分歧（上次基线与当前内置包不同，且磁盘也已偏离上次基线）
 */
export declare function detectLocalSkillEvolution(input: {
    dest: string;
    sourceDir: string;
    bundleHash: string;
    diskHash: string;
    tracked?: InstalledSkillRecord;
    hasAppliedReplay?: boolean;
}): string | undefined;
export declare function copyDirectoryAtomicContent(sourceDir: string, staged: string): void;
