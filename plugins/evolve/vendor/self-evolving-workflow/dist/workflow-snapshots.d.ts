export declare const snapshotRevision: RegExp;
export declare function skillBindingMode(root: string): 'auto' | 'local' | 'git';
export declare function localSkillRoots(root: string, projectRoots: readonly string[]): string[];
export declare function snapshotSkill(root: string, source: string): {
    packagePath: string;
    revision: string;
    digest: string;
};
export declare function readSnapshotFile(root: string, revision: string, path: string): Buffer;
