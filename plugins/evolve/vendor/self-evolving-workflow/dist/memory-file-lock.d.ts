export interface MemoryFileLock {
    path: string;
    contents: string;
}
/** 仅保护短同步文件操作；action 不得返回 Promise，也不能跨越模型或网络等待。 */
export declare function withMemoryFileTransaction<T>(path: string, action: () => T): T;
export declare function tryMemoryFileLock(path: string): MemoryFileLock | undefined;
export declare function releaseMemoryFileLock(lock: MemoryFileLock): void;
