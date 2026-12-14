export declare function readCliPackageVersion(): string;
export declare function knowledgeHelp(invocation?: 'evolve'): string;
export declare function searchHelp(invocation?: 'evolve'): string;
export declare function kbHelp(invocation?: 'evolve', showAll?: boolean): string;
export declare const knowledgeOptions: {
    readonly root: {
        readonly type: "string";
    };
    readonly 'wiki-root': {
        readonly type: "string";
    };
    readonly db: {
        readonly type: "string";
    };
    readonly namespace: {
        readonly type: "string";
    };
    readonly scope: {
        readonly type: "string";
    };
    readonly from: {
        readonly type: "string";
    };
    readonly kind: {
        readonly type: "string";
    };
    readonly title: {
        readonly type: "string";
    };
    readonly content: {
        readonly type: "string";
    };
    readonly 'entry-scope': {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly direction: {
        readonly type: "string";
    };
    readonly global: {
        readonly type: "boolean";
    };
    readonly limit: {
        readonly type: "string";
    };
    readonly page: {
        readonly type: "string";
    };
    readonly depth: {
        readonly type: "string";
    };
    readonly hop: {
        readonly type: "string";
    };
    readonly type: {
        readonly type: "string";
    };
    readonly scene: {
        readonly type: "string";
    };
    readonly session: {
        readonly type: "string";
    };
    readonly 'memory-session': {
        readonly type: "string";
    };
    readonly 'context-file': {
        readonly type: "string";
    };
    readonly id: {
        readonly type: "string";
    };
    readonly priority: {
        readonly type: "string";
    };
    readonly mode: {
        readonly type: "string";
    };
    readonly host: {
        readonly type: "string";
    };
    readonly 'base-url': {
        readonly type: "string";
    };
    readonly model: {
        readonly type: "string";
    };
    readonly 'reasoning-effort': {
        readonly type: "string";
    };
    readonly temperature: {
        readonly type: "string";
    };
    readonly 'max-tokens': {
        readonly type: "string";
    };
    readonly 'top-p': {
        readonly type: "string";
    };
    readonly 'clear-model': {
        readonly type: "boolean";
    };
    readonly yes: {
        readonly type: "boolean";
    };
    readonly skill: {
        readonly type: "string";
    };
    readonly task: {
        readonly type: "string";
    };
    readonly category: {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly keyword: {
        readonly type: "string";
    };
    readonly repository: {
        readonly type: "string";
    };
    readonly 'include-path-scoped': {
        readonly type: "boolean";
    };
    readonly trace: {
        readonly type: "boolean";
    };
    readonly 'trace-file': {
        readonly type: "string";
    };
    readonly reads: {
        readonly type: "string";
    };
    readonly 'from-search': {
        readonly type: "string";
    };
    readonly resolved: {
        readonly type: "boolean";
    };
    readonly path: {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly history: {
        readonly type: "boolean";
    };
    readonly project: {
        readonly type: "string";
    };
    readonly uid: {
        readonly type: "string";
    };
    readonly 'knowhow-only': {
        readonly type: "boolean";
    };
    readonly apply: {
        readonly type: "boolean";
    };
    readonly transcript: {
        readonly type: "string";
    };
    readonly 'knowledge-receipt': {
        readonly type: "string";
    };
    readonly receipt: {
        readonly type: "string";
    };
    readonly 'skill-version': {
        readonly type: "string";
    };
    readonly 'repeat-count': {
        readonly type: "string";
    };
    readonly 'step-count': {
        readonly type: "string";
    };
    readonly 'signal-kind': {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly 'cross-skill': {
        readonly type: "boolean";
    };
    readonly 'new-contract': {
        readonly type: "boolean";
    };
    readonly 'new-artifacts': {
        readonly type: "boolean";
    };
    readonly 'requires-routing': {
        readonly type: "boolean";
    };
    readonly 'skill-intent': {
        readonly type: "boolean";
    };
    readonly status: {
        readonly type: "string";
    };
    readonly state: {
        readonly type: "string";
    };
    readonly 'record-only': {
        readonly type: "boolean";
    };
    readonly evidence: {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly entry: {
        readonly type: "string";
    };
    readonly closeout: {
        readonly type: "string";
    };
    readonly candidate: {
        readonly type: "string";
    };
    readonly when: {
        readonly type: "string";
    };
    readonly supersedes: {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly reason: {
        readonly type: "string";
    };
    readonly runner: {
        readonly type: "string";
    };
    readonly scenarios: {
        readonly type: "string";
    };
    readonly help: {
        readonly type: "boolean";
        readonly short: "h";
    };
    readonly json: {
        readonly type: "boolean";
    };
    readonly format: {
        readonly type: "string";
    };
    readonly verbose: {
        readonly type: "boolean";
    };
    readonly pick: {
        readonly type: "string";
    };
    readonly 'root-b64': {
        readonly type: "string";
    };
    readonly 'timeout-ms': {
        readonly type: "string";
    };
    readonly 'batch-compare': {
        readonly type: "boolean";
    };
    readonly 'no-batch-compare': {
        readonly type: "boolean";
    };
    readonly 'no-global': {
        readonly type: "boolean";
    };
    readonly background: {
        readonly type: "boolean";
    };
    readonly purpose: {
        readonly type: "string";
    };
    readonly schema: {
        readonly type: "string";
    };
    readonly force: {
        readonly type: "boolean";
    };
    readonly propose: {
        readonly type: "boolean";
    };
    readonly since: {
        readonly type: "string";
    };
    readonly 'signals-only': {
        readonly type: "boolean";
    };
    readonly regex: {
        readonly type: "boolean";
    };
    readonly role: {
        readonly type: "string";
    };
    readonly source: {
        readonly type: "string";
    };
    readonly llm: {
        readonly type: "boolean";
    };
    readonly all: {
        readonly type: "boolean";
    };
    readonly 'all-projects': {
        readonly type: "boolean";
    };
    readonly anchor: {
        readonly type: "string";
    };
    readonly context: {
        readonly type: "string";
    };
    readonly 'include-tools': {
        readonly type: "boolean";
    };
    readonly 'no-llm': {
        readonly type: "boolean";
    };
    readonly outcome: {
        readonly type: "string";
    };
    readonly 'content-hash': {
        readonly type: "string";
    };
    readonly 'superseded-by': {
        readonly type: "string";
    };
    readonly 'promoted-from': {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly 'merged-from': {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly target: {
        readonly type: "string";
    };
    readonly 'target-profile': {
        readonly type: "string";
    };
    readonly out: {
        readonly type: "string";
    };
    readonly exporter: {
        readonly type: "string";
    };
    readonly 'database-id': {
        readonly type: "string";
    };
    readonly 'parent-page-id': {
        readonly type: "string";
    };
    readonly 'dry-run': {
        readonly type: "boolean";
    };
    readonly 'include-deprecated': {
        readonly type: "boolean";
    };
    readonly 'list-targets': {
        readonly type: "boolean";
    };
    readonly port: {
        readonly type: "string";
    };
    readonly open: {
        readonly type: "boolean";
    };
    readonly tier: {
        readonly type: "string";
    };
    readonly 'record-kind': {
        readonly type: "string";
    };
    readonly topic: {
        readonly type: "string";
    };
    readonly tag: {
        readonly type: "string";
        readonly multiple: true;
    };
    readonly within: {
        readonly type: "string";
    };
    readonly members: {
        readonly type: "boolean";
    };
    readonly 'expand-fuzzy': {
        readonly type: "boolean";
    };
    readonly 'min-cluster': {
        readonly type: "string";
    };
    readonly 'min-proof': {
        readonly type: "string";
    };
    readonly 'max-fuzzy-parents': {
        readonly type: "string";
    };
    readonly 'force-fold': {
        readonly type: "boolean";
    };
    readonly 'occurred-at': {
        readonly type: "string";
    };
    readonly 'valid-until': {
        readonly type: "string";
    };
    readonly 'occurred-after': {
        readonly type: "string";
    };
    readonly 'occurred-before': {
        readonly type: "string";
    };
    readonly 'budget-chars': {
        readonly type: "string";
    };
    readonly 'budget-tokens': {
        readonly type: "string";
    };
    readonly 'sync-conflicts': {
        readonly type: "boolean";
    };
    readonly sources: {
        readonly type: "boolean";
    };
    readonly lineage: {
        readonly type: "boolean";
    };
    readonly relationship: {
        readonly type: "string";
    };
};
