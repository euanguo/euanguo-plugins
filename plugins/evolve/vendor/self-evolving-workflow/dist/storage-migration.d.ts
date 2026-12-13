declare const names: readonly ["workflow.db", "memory.db", "closeout.db", "orchestrator.db"];
type DatabaseName = typeof names[number];
/** Preview by default. Never merge incompatible memory keys or closeout ledgers blindly. */
export declare function migrateKnowledgeStorage(root: string, apply?: boolean): {
    applied: boolean;
    entries: ({
        state: string;
        name: DatabaseName;
        legacy: string;
        target: string;
    } | {
        state: string;
        tables: {
            table: string;
            missing: number;
            conflicts: number;
        }[];
        name: DatabaseName;
        legacy: string;
        target: string;
    } | {
        state: string;
        reason: string;
        name: DatabaseName;
        legacy: string;
        target: string;
    })[];
};
export {};
