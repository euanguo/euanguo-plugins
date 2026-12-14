type Sdk = typeof import('@colbymchenry/codegraph');
export interface CodeGraphBackend {
    source: 'bundled' | 'custom';
    version: string;
    packageRoot: string;
    entry: string;
}
export declare function codeGraphSdk(root?: string): Sdk;
export declare function codeGraphBackend(root?: string): CodeGraphBackend;
export {};
