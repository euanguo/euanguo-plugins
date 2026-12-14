import type { Readable } from 'node:stream';
import type { MemoryHost } from './memory-config.js';
export interface MemoryHookJob {
    schema_version: 'memory-hook-job/1.0';
    id: string;
    root: string;
    host: MemoryHost;
    session: string;
    transcript_path: string;
    event: unknown;
    fingerprint: string;
    generation: number;
    state: 'pending' | 'running' | 'done' | 'failed' | 'dismissed';
    attempts: number;
    created_at: string;
    updated_at: string;
    dismissed_at?: string;
    last_error?: string;
    db?: string;
    namespace?: string;
}
interface HookTarget {
    session: string;
    path: string;
}
interface HookStorage {
    db?: string;
    namespace?: string;
}
/** 单个完整 JSON 对象足够确认输入边界，不等待宿主关闭管道。 */
export declare function readMemoryHookInput(input?: Readable, options?: {
    timeoutMs?: number;
    maxBytes?: number;
}): Promise<unknown>;
export declare function memoryHookJobsPath(root: string): string;
export declare function readMemoryHookJobs(root: string): MemoryHookJob[];
export declare function hasPendingMemoryHookJobs(root: string): boolean;
export declare function enqueueMemoryHook(root: string, host: MemoryHost, event: unknown, target: HookTarget, storage?: HookStorage): Promise<{
    job: MemoryHookJob;
    queued: boolean;
}>;
export declare function retryMemoryHookJobs(root: string, id?: string): Promise<number>;
export declare function dismissMemoryHookJobs(root: string, id?: string): Promise<number>;
export declare function restoreMemoryHookJobs(root: string, id?: string): Promise<number>;
export declare function startMemoryHookWorker(root: string, hasCloseouts?: boolean): Promise<{
    started: boolean;
    pid?: number;
}>;
export declare function drainMemoryHookJobs(root: string, processJob: (job: MemoryHookJob) => Promise<unknown>): Promise<{
    processed: number;
    failed: number;
    already_running: boolean;
}>;
export {};
