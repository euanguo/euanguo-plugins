import type { DatabaseSync as SqliteDatabaseSync } from 'node:sqlite';
export declare const EVOLVE_DIR = ".evolve";
export declare const LEGACY_AGENT_MEMORY_DIR = ".agent-memory";
export declare const WIN32_TRANSIENT_RENAME_CODES: Set<string>;
export declare const RENAME_RETRY_DELAYS_MS: readonly [25, 50, 100, 200, 400];
export declare const RM_RETRY_OPTIONS: {
    readonly maxRetries: 5;
    readonly retryDelay: 50;
};
export interface RenameRetryOptions {
    platform?: NodeJS.Platform;
    delaysMs?: readonly number[];
    rename?: (from: string, to: string) => void;
    sleep?: (ms: number) => void;
}
/**
 * Windows 下刚写入的目录或文件可能被 Defender 或宿主文件监听器短暂占用，
 * 导致 MoveFileExW 瞬时返回 EPERM / EBUSY / EACCES；仅在 win32 对瞬态锁码做短退避重试。
 */
export declare function renameWithRetry(from: string, to: string, options?: RenameRetryOptions): void;
export declare function stripBom(text: string): string;
export declare function sha256Hex(value: Buffer | string): string;
export declare function sha256Prefixed(value: Buffer | string): string;
export declare function assertObject(value: unknown, label: string): Record<string, unknown>;
/**
 * 以临时独占写入 + win32 重试重命名原子落盘文本/二进制内容，避免半截文件或瞬态锁冲突。
 */
export declare function writeTextAtomic(path: string, content: Buffer | string, options?: {
    mode?: number;
}): void;
export declare function writeJsonAtomic(path: string, value: unknown, options?: {
    mode?: number;
    compact?: boolean;
}): void;
/**
 * 解析项目的 `.evolve` 包裹目录。若目标目录本身已名为 `.evolve`（如全局 `~/.evolve`），则直接返回以避免双重嵌套。
 */
export declare function evolveDir(root: string): string;
/**
 * 拼接项目 `.evolve/` 目录下的子路径。
 */
export declare function evolvePath(root: string, ...segments: string[]): string;
/**
 * 优先使用 `.evolve/` 下的新路径；若新路径尚不存在而旧路径已存在，则兼容回退到旧路径。
 */
export declare function resolveEvolveStorage(root: string, segments: string[], legacyPath?: string): string;
export declare const DatabaseSync: typeof SqliteDatabaseSync;
export declare class InputError extends Error {
}
export declare class NotFoundError extends Error {
}
export declare function requireText(value: unknown, label: string): string;
export declare function searchLimit(limit?: number): number;
export declare function pageOffset(page: number, limit: number): number;
export declare function pagination(page: number, limit: number, hasNext: boolean): {
    page: number;
    limit: number;
    previousPage: number | null;
    nextPage: number | null;
};
export declare function openDb(path: string, readOnly?: boolean): SqliteDatabaseSync;
export declare function transaction<T>(db: SqliteDatabaseSync, run: () => T): T;
