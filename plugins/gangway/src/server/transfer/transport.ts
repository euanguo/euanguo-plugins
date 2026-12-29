import type { z } from "zod";
import type { gangwayHostContract } from "../../shared/contract.ts";
import { BASE64_WIRE_OVERHEAD } from "../../shared/policy-rules.ts";
import { delayWithAbort, sha256Hex } from "../../shared/runtime-utils.ts";
import type { HostCapabilities } from "../../shared/types.ts";
import type { GangwayStore, SyncJobChunkRecord } from "../storage.ts";
import {
  type BinaryRelayHub,
  buildGangwayRelayUrl,
  DEFAULT_HTTP_BINARY_CHUNK_BYTES,
  RELAY_CHUNK_PATH,
  RELAY_PROBE_PATH,
} from "./binary-relay.ts";
import {
  AdaptiveCongestionController,
  computeCallTimeoutMs,
  MIN_AIMD_RATE_BPS,
} from "./congestion.ts";

export type HostRpcMethodName = keyof typeof gangwayHostContract;
export type HostRpcInput<M extends HostRpcMethodName> = z.input<(typeof gangwayHostContract)[M]["input"]>;
export type HostRpcOutput<M extends HostRpcMethodName> = z.infer<(typeof gangwayHostContract)[M]["output"]>;

export interface HostRpcCallOptions {
  readonly hostId: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface HostRpcClient {
  call<M extends HostRpcMethodName>(
    method: M,
    input: HostRpcInput<M>,
    options: HostRpcCallOptions,
  ): Promise<HostRpcOutput<M>>;
}

export interface TransportProbeResult {
  readonly rttMs: number;
  readonly throughputBps: number | null;
  readonly sourceCaps: HostCapabilities;
  readonly targetCaps: HostCapabilities;
}

export interface TransferArtifactRequest {
  readonly jobId: string;
  readonly artifactKind: "bundle" | "delta";
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly totalBytes: number;
  readonly doubleHop: boolean;
  readonly store: GangwayStore;
  readonly congestion: AdaptiveCongestionController;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: {
    readonly completedChunks: number;
    readonly totalChunks: number;
    readonly rawBytesTransferred: number;
    readonly wireBytesTransferred: number;
    readonly chunkSizeBytes: number;
    readonly alreadyPresentChunks: number;
  }) => void;
}

export interface TransferArtifactResult {
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly skippedChunks: number;
  readonly alreadyPresentChunks: number;
  readonly rawBytesTransferred: number;
  readonly wireBytesTransferred: number;
  readonly chunkSizeBytes: number;
  readonly durationMs: number;
  readonly transportKind?: "bb-host-rpc" | "http-binary-relay";
}

export interface TransferTransport {
  readonly kind: "bb-host-rpc" | "http-binary-relay";
  isBinaryLikelyActive?(sourceHostId: string, targetHostId: string): boolean;
  probe(input: {
    readonly sourceHostId: string;
    readonly targetHostId: string;
    readonly signal?: AbortSignal;
  }): Promise<TransportProbeResult>;
  readChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly offsetBytes: number;
    readonly lengthBytes: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"readChunk">>;
  writeChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly chunkSha256: string;
    readonly payloadBase64: string;
    readonly timeoutMs: number;
    readonly allowTailResize?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"writeChunk">>;
  transferArtifact(req: TransferArtifactRequest): Promise<TransferArtifactResult>;
}

/** BB enforces 32 MiB max active host RPC input per plugin. Keep headroom for framing. */
export const DEFAULT_ACTIVE_INPUT_BUDGET_BYTES = 24 * 1024 * 1024;

/**
 * FIFO byte-budget semaphore enforcing BB's 32 MiB active call input redline
 * across concurrent chunk/RPC transfers.
 */
export class ActiveInputBudgetLimiter {
  private readonly maxBytes: number;
  private inUseBytes = 0;
  private readonly waiters: Array<{
    readonly bytes: number;
    readonly grant: () => void;
  }> = [];

  constructor(maxBytes = DEFAULT_ACTIVE_INPUT_BUDGET_BYTES) {
    if (maxBytes <= 0 || maxBytes > 32 * 1024 * 1024) {
      throw new Error("ActiveInputBudgetLimiter maxBytes must be within (0, 32 MiB].");
    }
    this.maxBytes = maxBytes;
  }

  getInUseBytes(): number {
    return this.inUseBytes;
  }

  async acquire(bytes: number, signal?: AbortSignal): Promise<() => void> {
    const needed = Math.min(this.maxBytes, Math.max(1, Math.floor(bytes)));
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Operation aborted while waiting for RPC budget.");
    }

    if (this.inUseBytes + needed <= this.maxBytes && this.waiters.length === 0) {
      this.inUseBytes += needed;
      return this.createRelease(needed);
    }

    await new Promise<void>((resolve, reject) => {
      const entry = {
        bytes: needed,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(entry);
        if (idx >= 0) {
          this.waiters.splice(idx, 1);
          this.drain();
        }
        reject(signal?.reason ?? new Error("Operation aborted while waiting for RPC budget."));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(entry);
    });

    return this.createRelease(needed);
  }

  private createRelease(bytes: number): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inUseBytes = Math.max(0, this.inUseBytes - bytes);
      this.drain();
    };
  }

  private drain(): void {
    while (this.waiters.length > 0) {
      const head = this.waiters[0]!;
      if (this.inUseBytes + head.bytes > this.maxBytes) break;
      this.waiters.shift();
      this.inUseBytes += head.bytes;
      head.grant();
    }
  }
}

function buildRemainingChunkLayout(
  startIndex: number,
  startOffset: number,
  totalBytes: number,
  chunkSizeBytes: number,
): Array<{ chunkIndex: number; offsetBytes: number; lengthBytes: number }> {
  const safeChunk = Math.max(1, Math.floor(chunkSizeBytes));
  const out: Array<{ chunkIndex: number; offsetBytes: number; lengthBytes: number }> = [];
  let offset = startOffset;
  let index = startIndex;
  while (offset < totalBytes) {
    const lengthBytes = Math.min(safeChunk, totalBytes - offset);
    out.push({ chunkIndex: index, offsetBytes: offset, lengthBytes });
    offset += lengthBytes;
    index += 1;
  }
  return out;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error("Transfer cancelled by abort signal.");
    err.name = "AbortError";
    throw err;
  }
}

export interface BbHostRpcTransportOptions {
  readonly rpcClient: HostRpcClient;
  readonly budgetLimiter?: ActiveInputBudgetLimiter;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Default MVP transport over BB's authenticated Host Entry RPC channel.
 * Verifies every chunk SHA-256, skips persisted & `alreadyPresent` chunks for
 * exact resume, applies adaptive pacing, and enforces the 32 MiB active input redline.
 */
export class BbHostRpcTransport implements TransferTransport {
  readonly kind = "bb-host-rpc" as const;
  private readonly rpcClient: HostRpcClient;
  private readonly budgetLimiter: ActiveInputBudgetLimiter;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: BbHostRpcTransportOptions) {
    this.rpcClient = options.rpcClient;
    this.budgetLimiter = options.budgetLimiter ?? new ActiveInputBudgetLimiter();
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? delayWithAbort;
  }

  async probe(input: {
    readonly sourceHostId: string;
    readonly targetHostId: string;
    readonly signal?: AbortSignal;
  }): Promise<TransportProbeResult> {
    const startMs = this.now();
    const timeoutMs = computeCallTimeoutMs(16 * 1024, MIN_AIMD_RATE_BPS);

    if (input.sourceHostId === input.targetHostId) {
      const caps = await this.rpcClient.call(
        "probeCapabilities",
        {},
        { hostId: input.sourceHostId, signal: input.signal, timeoutMs },
      );
      const rttMs = Math.max(0.5, this.now() - startMs);
      return {
        rttMs,
        throughputBps: null,
        sourceCaps: caps,
        targetCaps: caps,
      };
    }

    const [sourceCaps, targetCaps] = await Promise.all([
      this.rpcClient.call(
        "probeCapabilities",
        {},
        { hostId: input.sourceHostId, signal: input.signal, timeoutMs },
      ),
      this.rpcClient.call(
        "probeCapabilities",
        {},
        { hostId: input.targetHostId, signal: input.signal, timeoutMs },
      ),
    ]);

    const rttMs = Math.max(0.5, this.now() - startMs);
    return {
      rttMs,
      throughputBps: null,
      sourceCaps,
      targetCaps,
    };
  }

  async readChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly offsetBytes: number;
    readonly lengthBytes: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"readChunk">> {
    assertNotAborted(input.signal);
    const release = await this.budgetLimiter.acquire(1024, input.signal);
    try {
      const chunk = await this.rpcClient.call(
        "readChunk",
        {
          jobId: input.jobId,
          artifactKind: input.artifactKind,
          chunkIndex: input.chunkIndex,
          offsetBytes: input.offsetBytes,
          lengthBytes: input.lengthBytes,
        },
        {
          hostId: input.hostId,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        },
      );
      const decoded = Buffer.from(chunk.payloadBase64, "base64");
      const actualSha = sha256Hex(decoded);
      if (actualSha !== chunk.chunkSha256.toLowerCase()) {
        throw new Error(
          `Chunk SHA256 mismatch on read for job ${input.jobId} chunk #${input.chunkIndex}.`,
        );
      }
      if (decoded.byteLength !== chunk.byteLength) {
        throw new Error(
          `Chunk byteLength mismatch on read for job ${input.jobId} chunk #${input.chunkIndex}.`,
        );
      }
      return chunk;
    } finally {
      release();
    }
  }

  async writeChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly chunkSha256: string;
    readonly payloadBase64: string;
    readonly timeoutMs: number;
    readonly allowTailResize?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"writeChunk">> {
    assertNotAborted(input.signal);
    // Reserve encoded payload size plus envelope headroom against BB's 32 MiB cap.
    const estimatedInputBytes = Buffer.byteLength(input.payloadBase64, "utf8") + 1024;
    const release = await this.budgetLimiter.acquire(estimatedInputBytes, input.signal);
    try {
      return await this.rpcClient.call(
        "writeChunk",
        {
          jobId: input.jobId,
          artifactKind: input.artifactKind,
          chunkIndex: input.chunkIndex,
          totalChunks: input.totalChunks,
          chunkSha256: input.chunkSha256,
          payloadBase64: input.payloadBase64,
          ...(input.allowTailResize ? { allowTailResize: true } : {}),
        },
        {
          hostId: input.hostId,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        },
      );
    } finally {
      release();
    }
  }

  async transferArtifact(req: TransferArtifactRequest): Promise<TransferArtifactResult> {
    const startMs = this.now();
    if (req.totalBytes <= 0) {
      return {
        totalChunks: 0,
        completedChunks: 0,
        skippedChunks: 0,
        alreadyPresentChunks: 0,
        rawBytesTransferred: 0,
        wireBytesTransferred: 0,
        chunkSizeBytes: req.congestion.getPlan(0).chunkSizeBytes,
        durationMs: 0,
      };
    }

    // Load persisted chunk plan if resuming; otherwise materialize initial plan.
    let planChunks: SyncJobChunkRecord[] = req.store.getJobChunks(req.jobId, req.artifactKind);
    const initialPlan = req.congestion.getPlan(req.totalBytes);
    const isResume = planChunks.length > 0;
    let tailResized = false;

    const replanTailIfNeeded = (fromIndex: number, fromOffset: number, desiredChunkSize: number) => {
      if (fromOffset >= req.totalBytes) return;
      const upcoming = planChunks[fromIndex];
      const expectedNextLen = Math.min(desiredChunkSize, req.totalBytes - fromOffset);
      // Only shrink uncompleted tail chunks (never up-size already-planned chunks)
      // so resume preserves `alreadyPresent` idempotency after lost ACKs.
      if (upcoming && expectedNextLen >= upcoming.lengthBytes) {
        return;
      }
      const newTail = buildRemainingChunkLayout(
        fromIndex,
        fromOffset,
        req.totalBytes,
        desiredChunkSize,
      );
      req.store.replaceUncompletedJobChunks(
        req.jobId,
        req.artifactKind,
        fromIndex,
        newTail.map((c) => ({
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: c.chunkIndex,
          offsetBytes: c.offsetBytes,
          lengthBytes: c.lengthBytes,
          chunkSha256: null,
          completed: false,
        })),
      );
      planChunks = req.store.getJobChunks(req.jobId, req.artifactKind);
      tailResized = true;
    };

    if (!isResume) {
      const generated = buildRemainingChunkLayout(
        0,
        0,
        req.totalBytes,
        initialPlan.chunkSizeBytes,
      );
      req.store.upsertJobChunks(
        generated.map((c) => ({
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: c.chunkIndex,
          offsetBytes: c.offsetBytes,
          lengthBytes: c.lengthBytes,
          chunkSha256: null,
          completed: false,
        })),
      );
      planChunks = req.store.getJobChunks(req.jobId, req.artifactKind);
    } else {
      // On resume (e.g. switching to `relay-safe`), re-slice any uncompleted tail
      // immediately after the contiguous completed prefix using current chunk plan.
      let prefixEnd = 0;
      let prefixOffset = 0;
      while (prefixEnd < planChunks.length && planChunks[prefixEnd]!.completed) {
        prefixOffset = planChunks[prefixEnd]!.offsetBytes + planChunks[prefixEnd]!.lengthBytes;
        prefixEnd += 1;
      }
      const restAllPending = planChunks.slice(prefixEnd).every((c) => !c.completed);
      if (restAllPending && prefixOffset < req.totalBytes) {
        replanTailIfNeeded(prefixEnd, prefixOffset, initialPlan.chunkSizeBytes);
      }
    }

    let completedChunks = planChunks.filter((c) => c.completed).length;
    let skippedChunks = 0;
    let alreadyPresentChunks = 0;
    let rawBytesTransferred = 0;
    let wireBytesTransferred = 0;
    const nominalChunkSize = planChunks[0]?.lengthBytes ?? initialPlan.chunkSizeBytes;

    // Single-slot read-ahead prefetch overlapping readChunk(i+1) with writeChunk(i)
    // whenever `plan.inFlight >= 2` and unthrottled, preserving strict ordered commits.
    let prefetched: {
      readonly chunkIndex: number;
      readonly offsetBytes: number;
      readonly lengthBytes: number;
      readonly promise: Promise<HostRpcOutput<"readChunk">>;
    } | null = null;

    const consumeOrClearPrefetch = () => {
      if (prefetched) {
        prefetched.promise.catch(() => undefined);
        prefetched = null;
      }
    };

    try {
      for (let i = 0; i < planChunks.length; i += 1) {
        const chunkMeta = planChunks[i]!;
        assertNotAborted(req.signal);

        if (chunkMeta.completed) {
          skippedChunks += 1;
          continue;
        }

        const plan = req.congestion.getPlan(req.totalBytes);
        const chunkStartMs = this.now();

        let readRes: HostRpcOutput<"readChunk">;
        try {
          if (
            prefetched &&
            prefetched.chunkIndex === chunkMeta.chunkIndex &&
            prefetched.offsetBytes === chunkMeta.offsetBytes &&
            prefetched.lengthBytes === chunkMeta.lengthBytes
          ) {
            const p = prefetched.promise;
            prefetched = null;
            readRes = await p;
          } else {
            consumeOrClearPrefetch();
            readRes = await this.readChunk({
              hostId: req.sourceHostId,
              jobId: req.jobId,
              artifactKind: req.artifactKind,
              chunkIndex: chunkMeta.chunkIndex,
              offsetBytes: chunkMeta.offsetBytes,
              lengthBytes: chunkMeta.lengthBytes,
              timeoutMs: plan.timeoutMs,
              signal: req.signal,
            });
          }
        } catch (err) {
          consumeOrClearPrefetch();
          req.congestion.recordChunkSample({
            rawBytes: chunkMeta.lengthBytes,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw err;
        }

        // Kick off read-ahead of the next uncompleted chunk while writing this chunk
        // when pipelining is enabled (`inFlight >= 2`) and unthrottled.
        if (plan.inFlight >= 2 && plan.unthrottled) {
          let nextIdx = i + 1;
          while (nextIdx < planChunks.length && planChunks[nextIdx]!.completed) {
            nextIdx += 1;
          }
          if (nextIdx < planChunks.length) {
            const nextMeta = planChunks[nextIdx]!;
            const nextPromise = this.readChunk({
              hostId: req.sourceHostId,
              jobId: req.jobId,
              artifactKind: req.artifactKind,
              chunkIndex: nextMeta.chunkIndex,
              offsetBytes: nextMeta.offsetBytes,
              lengthBytes: nextMeta.lengthBytes,
              timeoutMs: plan.timeoutMs,
              signal: req.signal,
            });
            // Prevent unhandled rejection if current write fails before prefetch is awaited.
            nextPromise.catch(() => undefined);
            prefetched = {
              chunkIndex: nextMeta.chunkIndex,
              offsetBytes: nextMeta.offsetBytes,
              lengthBytes: nextMeta.lengthBytes,
              promise: nextPromise,
            };
          }
        }

        const singleLegWire = Math.max(
          Buffer.byteLength(readRes.payloadBase64, "utf8"),
          Math.ceil(readRes.byteLength * BASE64_WIRE_OVERHEAD),
        );
        const totalWireForChunk = req.doubleHop ? singleLegWire * 2 : singleLegWire;

        let writeRes: HostRpcOutput<"writeChunk">;
        try {
          writeRes = await this.writeChunk({
            hostId: req.targetHostId,
            jobId: req.jobId,
            artifactKind: req.artifactKind,
            chunkIndex: chunkMeta.chunkIndex,
            totalChunks: planChunks.length,
            chunkSha256: readRes.chunkSha256,
            payloadBase64: readRes.payloadBase64,
            timeoutMs: plan.timeoutMs,
            allowTailResize: tailResized,
            signal: req.signal,
          });
        } catch (err) {
          consumeOrClearPrefetch();
          req.congestion.recordChunkSample({
            rawBytes: readRes.byteLength,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw err;
        }

        if (!writeRes.accepted) {
          consumeOrClearPrefetch();
          throw new Error(
            `Target host rejected chunk #${chunkMeta.chunkIndex} for job ${req.jobId}.`,
          );
        }

        const chunkDurationMs = Math.max(1, this.now() - chunkStartMs);
        req.store.markJobChunkCompleted(
          req.jobId,
          req.artifactKind,
          chunkMeta.chunkIndex,
          readRes.chunkSha256.toLowerCase(),
        );
        completedChunks += 1;

        if (writeRes.alreadyPresent) {
          alreadyPresentChunks += 1;
          skippedChunks += 1;
        } else {
          rawBytesTransferred += readRes.byteLength;
          wireBytesTransferred += totalWireForChunk;
        }

        // Pass bulk chunk duration only (never pass full chunk wall-clock as link RTT).
        req.congestion.recordChunkSample({
          rawBytes: readRes.byteLength,
          wireBytes: writeRes.alreadyPresent ? 0 : totalWireForChunk,
          durationMs: chunkDurationMs,
        });

        // Dynamically re-slice unstarted tail if congestion control shrank chunk size.
        const nextOffset = chunkMeta.offsetBytes + readRes.byteLength;
        if (nextOffset < req.totalBytes && completedChunks === i + 1) {
          const nextPlan = req.congestion.getPlan(req.totalBytes);
          replanTailIfNeeded(i + 1, nextOffset, nextPlan.chunkSizeBytes);
        }

        req.onProgress?.({
          completedChunks,
          totalChunks: planChunks.length,
          rawBytesTransferred,
          wireBytesTransferred,
          chunkSizeBytes: nominalChunkSize,
          alreadyPresentChunks,
        });

        // Apply inter-chunk pacing on bulk throttled links (subtracting elapsed transfer time).
        if (i < planChunks.length - 1 && !writeRes.alreadyPresent) {
          const delayMs = req.congestion.computeInterChunkDelayMs(
            totalWireForChunk,
            req.totalBytes,
            chunkDurationMs,
          );
          if (delayMs > 0) {
            await this.sleep(delayMs, req.signal);
          }
        }
      }
    } finally {
      consumeOrClearPrefetch();
    }

    return {
      totalChunks: planChunks.length,
      completedChunks,
      skippedChunks,
      alreadyPresentChunks,
      rawBytesTransferred,
      wireBytesTransferred,
      chunkSizeBytes: nominalChunkSize,
      durationMs: Math.max(0, this.now() - startMs),
      transportKind: "bb-host-rpc",
    };
  }
}

const RELAY_PROBE_POSITIVE_TTL_MS = 5 * 60_000;
const RELAY_PROBE_NEGATIVE_TTL_MS = 5 * 60_000;
const RELAY_PROBE_TIMEOUT_MS = 2_500;
const MIN_HTTP_BINARY_CHUNK_BYTES = 64 * 1024;
const MAX_RELAY_CANDIDATE_URLS = 4;

interface HostRelayProbeCacheEntry {
  readonly reachable: boolean;
  readonly baseUrl: string | null;
  readonly maxChunkBytes: number;
  readonly expiresAtMs: number;
}

export type HostBaseUrlResolver = (
  hostId: string,
  signal?: AbortSignal,
) => Promise<string | readonly string[] | null>;

export interface HttpBinaryRelayTransportOptions {
  readonly rpcClient: HostRpcClient;
  readonly relayHub: BinaryRelayHub;
  readonly pluginId: string;
  readonly resolveHostBaseUrl: HostBaseUrlResolver;
  readonly budgetLimiter?: ActiveInputBudgetLimiter;
  readonly fallbackTransport?: BbHostRpcTransport;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function normalizeCandidateUrls(
  raw: string | readonly string[] | null | undefined,
): string[] {
  if (!raw) return [];
  const list = typeof raw === "string" ? [raw] : raw;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const trimmed = item.trim().replace(/\/+$/, "");
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_RELAY_CANDIDATE_URLS) break;
  }
  return out;
}

/**
 * Zero-Base64 binary HTTP relay transport over Gangway's authenticated
 * `bb.http.route` endpoints (`/transfers/probe`, `/transfers/chunk`).
 *
 * - Eliminates Base64 +33% wire overhead and BB's 8 MiB/32 MiB Host RPC payload
 *   limits while reusing BB's existing server address (no extra ports).
 * - Automatically falls back to `BbHostRpcTransport` whenever either host cannot
 *   reach the plugin HTTP endpoint (e.g., proxy auth wall, unreachable NAT, or
 *   chunk-0 protocol rejection) and caches reachability per host for 5 minutes.
 * - Auto-halves chunk size on HTTP 413 (e.g., nginx `client_max_body_size`) down
 *   to 64 KiB and pipelines `pushChunkHttp(i+1)` with `pullChunkHttp(i)` when
 *   unthrottled (`inFlight >= 2`).
 */
export class HttpBinaryRelayTransport implements TransferTransport {
  readonly kind = "http-binary-relay" as const;
  private readonly rpcClient: HostRpcClient;
  private readonly relayHub: BinaryRelayHub;
  private readonly pluginId: string;
  private readonly resolveHostBaseUrl: HostBaseUrlResolver;
  private readonly fallback: BbHostRpcTransport;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly probeCache = new Map<string, HostRelayProbeCacheEntry>();

  constructor(options: HttpBinaryRelayTransportOptions) {
    this.rpcClient = options.rpcClient;
    this.relayHub = options.relayHub;
    this.pluginId = options.pluginId;
    this.resolveHostBaseUrl = options.resolveHostBaseUrl;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? delayWithAbort;
    this.fallback =
      options.fallbackTransport ??
      new BbHostRpcTransport({
        rpcClient: options.rpcClient,
        budgetLimiter: options.budgetLimiter,
        now: this.now,
        sleep: this.sleep,
      });
  }

  private markHostUnreachable(hostId: string): void {
    this.probeCache.set(hostId, {
      reachable: false,
      baseUrl: null,
      maxChunkBytes: DEFAULT_HTTP_BINARY_CHUNK_BYTES,
      expiresAtMs: this.now() + RELAY_PROBE_NEGATIVE_TTL_MS,
    });
  }

  isBinaryLikelyActive(sourceHostId: string, targetHostId: string): boolean {
    const nowMs = this.now();
    const src = this.probeCache.get(sourceHostId);
    if (src && src.expiresAtMs > nowMs && !src.reachable) {
      return false;
    }
    const dst = this.probeCache.get(targetHostId);
    if (dst && dst.expiresAtMs > nowMs && !dst.reachable) {
      return false;
    }
    return true;
  }

  private async probeHostRelayEndpoint(
    hostId: string,
    signal?: AbortSignal,
  ): Promise<HostRelayProbeCacheEntry> {
    const nowMs = this.now();
    const cached = this.probeCache.get(hostId);
    if (cached && cached.expiresAtMs > nowMs) {
      return cached;
    }

    let candidates: string[];
    try {
      candidates = normalizeCandidateUrls(await this.resolveHostBaseUrl(hostId, signal));
    } catch {
      candidates = [];
    }

    if (candidates.length === 0) {
      const entry: HostRelayProbeCacheEntry = {
        reachable: false,
        baseUrl: null,
        maxChunkBytes: this.relayHub.getMaxChunkBytes(),
        expiresAtMs: this.now() + RELAY_PROBE_NEGATIVE_TTL_MS,
      };
      this.probeCache.set(hostId, entry);
      return entry;
    }

    for (const baseUrl of candidates) {
      if (signal?.aborted) {
        assertNotAborted(signal);
      }
      const probeUrl = buildGangwayRelayUrl(baseUrl, this.pluginId, RELAY_PROBE_PATH);
      const minted = this.relayHub.mintProbeTicket(hostId);
      try {
        const res = await this.rpcClient.call(
          "probeHttpRelay",
          {
            url: probeUrl,
            ticket: minted.ticket,
            timeoutMs: RELAY_PROBE_TIMEOUT_MS,
          },
          {
            hostId,
            signal,
            timeoutMs: RELAY_PROBE_TIMEOUT_MS + 5_000,
          },
        );
        if (res.reachable) {
          const entry: HostRelayProbeCacheEntry = {
            reachable: true,
            baseUrl,
            maxChunkBytes: Math.min(
              this.relayHub.getMaxChunkBytes(),
              res.maxChunkBytes ?? this.relayHub.getMaxChunkBytes(),
            ),
            expiresAtMs: this.now() + RELAY_PROBE_POSITIVE_TTL_MS,
          };
          this.probeCache.set(hostId, entry);
          return entry;
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        // Try next candidate URL before caching unreachable.
      }
    }

    const entry: HostRelayProbeCacheEntry = {
      reachable: false,
      baseUrl: null,
      maxChunkBytes: this.relayHub.getMaxChunkBytes(),
      expiresAtMs: this.now() + RELAY_PROBE_NEGATIVE_TTL_MS,
    };
    this.probeCache.set(hostId, entry);
    return entry;
  }

  async probe(input: {
    readonly sourceHostId: string;
    readonly targetHostId: string;
    readonly signal?: AbortSignal;
  }): Promise<TransportProbeResult> {
    // Run capability probe and best-effort relay reachability probe in parallel
    // so dry-run estimates reflect the true active transport without extra latency.
    const relayProbePromise =
      input.sourceHostId === input.targetHostId
        ? this.probeHostRelayEndpoint(input.sourceHostId, input.signal).catch(() => undefined)
        : Promise.all([
            this.probeHostRelayEndpoint(input.sourceHostId, input.signal).catch(() => undefined),
            this.probeHostRelayEndpoint(input.targetHostId, input.signal).catch(() => undefined),
          ]);
    const [capProbe] = await Promise.all([this.fallback.probe(input), relayProbePromise]);
    return capProbe;
  }

  readChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly offsetBytes: number;
    readonly lengthBytes: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"readChunk">> {
    return this.fallback.readChunk(input);
  }

  writeChunk(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: "bundle" | "delta";
    readonly chunkIndex: number;
    readonly totalChunks: number;
    readonly chunkSha256: string;
    readonly payloadBase64: string;
    readonly timeoutMs: number;
    readonly allowTailResize?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<HostRpcOutput<"writeChunk">> {
    return this.fallback.writeChunk(input);
  }

  async transferArtifact(req: TransferArtifactRequest): Promise<TransferArtifactResult> {
    const startMs = this.now();
    if (req.totalBytes <= 0) {
      const binaryActive = this.isBinaryLikelyActive(req.sourceHostId, req.targetHostId);
      return {
        totalChunks: 0,
        completedChunks: 0,
        skippedChunks: 0,
        alreadyPresentChunks: 0,
        rawBytesTransferred: 0,
        wireBytesTransferred: 0,
        chunkSizeBytes: req.congestion.getPlan(0).chunkSizeBytes,
        durationMs: 0,
        transportKind: binaryActive ? "http-binary-relay" : "bb-host-rpc",
      };
    }

    const [srcEndpoint, dstEndpoint] =
      req.sourceHostId === req.targetHostId
        ? await this.probeHostRelayEndpoint(req.sourceHostId, req.signal).then(
            (e) => [e, e] as const,
          )
        : await Promise.all([
            this.probeHostRelayEndpoint(req.sourceHostId, req.signal),
            this.probeHostRelayEndpoint(req.targetHostId, req.signal),
          ]);

    if (!srcEndpoint.reachable || !dstEndpoint.reachable || !srcEndpoint.baseUrl || !dstEndpoint.baseUrl) {
      return this.fallback.transferArtifact(req);
    }

    const srcChunkUrl = buildGangwayRelayUrl(srcEndpoint.baseUrl, this.pluginId, RELAY_CHUNK_PATH);
    const dstChunkUrl = buildGangwayRelayUrl(dstEndpoint.baseUrl, this.pluginId, RELAY_CHUNK_PATH);
    let relayMaxChunkBytes = Math.max(
      MIN_HTTP_BINARY_CHUNK_BYTES,
      Math.min(this.relayHub.getMaxChunkBytes(), srcEndpoint.maxChunkBytes, dstEndpoint.maxChunkBytes),
    );

    let planChunks: SyncJobChunkRecord[] = req.store.getJobChunks(req.jobId, req.artifactKind);
    const initialPlan = req.congestion.getPlan(req.totalBytes);
    const initialChunkBytes = Math.max(
      1,
      Math.min(initialPlan.chunkSizeBytes, relayMaxChunkBytes),
    );
    const isResume = planChunks.length > 0;
    let tailResized = false;

    const replanTailIfNeeded = (fromIndex: number, fromOffset: number, desiredChunkSize: number) => {
      if (fromOffset >= req.totalBytes) return;
      const cappedSize = Math.max(1, Math.min(desiredChunkSize, relayMaxChunkBytes));
      const upcoming = planChunks[fromIndex];
      const expectedNextLen = Math.min(cappedSize, req.totalBytes - fromOffset);
      if (upcoming && expectedNextLen >= upcoming.lengthBytes) {
        return;
      }
      const newTail = buildRemainingChunkLayout(fromIndex, fromOffset, req.totalBytes, cappedSize);
      req.store.replaceUncompletedJobChunks(
        req.jobId,
        req.artifactKind,
        fromIndex,
        newTail.map((c) => ({
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: c.chunkIndex,
          offsetBytes: c.offsetBytes,
          lengthBytes: c.lengthBytes,
          chunkSha256: null,
          completed: false,
        })),
      );
      planChunks = req.store.getJobChunks(req.jobId, req.artifactKind);
      tailResized = true;
    };

    if (!isResume) {
      const generated = buildRemainingChunkLayout(0, 0, req.totalBytes, initialChunkBytes);
      req.store.upsertJobChunks(
        generated.map((c) => ({
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: c.chunkIndex,
          offsetBytes: c.offsetBytes,
          lengthBytes: c.lengthBytes,
          chunkSha256: null,
          completed: false,
        })),
      );
      planChunks = req.store.getJobChunks(req.jobId, req.artifactKind);
    } else {
      let prefixEnd = 0;
      let prefixOffset = 0;
      while (prefixEnd < planChunks.length && planChunks[prefixEnd]!.completed) {
        prefixOffset = planChunks[prefixEnd]!.offsetBytes + planChunks[prefixEnd]!.lengthBytes;
        prefixEnd += 1;
      }
      const restAllPending = planChunks.slice(prefixEnd).every((c) => !c.completed);
      if (restAllPending && prefixOffset < req.totalBytes) {
        replanTailIfNeeded(prefixEnd, prefixOffset, initialChunkBytes);
      }
    }

    let completedChunks = planChunks.filter((c) => c.completed).length;
    let skippedChunks = 0;
    let alreadyPresentChunks = 0;
    let rawBytesTransferred = 0;
    let wireBytesTransferred = 0;
    let chunksTransferredByHttp = 0;
    let nominalChunkSize = planChunks[0]?.lengthBytes ?? initialChunkBytes;

    let prefetched: {
      readonly chunkIndex: number;
      readonly offsetBytes: number;
      readonly lengthBytes: number;
      readonly promise: Promise<HostRpcOutput<"pushChunkHttp">>;
    } | null = null;

    const discardPrefetch = async (awaitSettlement: boolean): Promise<void> => {
      if (!prefetched) return;
      const pending = prefetched;
      prefetched = null;
      if (awaitSettlement) {
        await pending.promise.catch(() => undefined);
      } else {
        pending.promise.catch(() => undefined);
      }
      this.relayHub.releaseSlot(req.jobId, req.artifactKind, pending.chunkIndex);
    };

    const startUpload = (
      chunkMeta: SyncJobChunkRecord,
      timeoutMs: number,
    ): Promise<HostRpcOutput<"pushChunkHttp">> => {
      const uploadTicket = this.relayHub.mintUploadTicket({
        hostId: req.sourceHostId,
        jobId: req.jobId,
        artifactKind: req.artifactKind,
        chunkIndex: chunkMeta.chunkIndex,
        maxBytes: Math.min(relayMaxChunkBytes, chunkMeta.lengthBytes),
      });
      return this.rpcClient.call(
        "pushChunkHttp",
        {
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: chunkMeta.chunkIndex,
          offsetBytes: chunkMeta.offsetBytes,
          lengthBytes: chunkMeta.lengthBytes,
          url: srcChunkUrl,
          ticket: uploadTicket.ticket,
          timeoutMs,
        },
        {
          hostId: req.sourceHostId,
          signal: req.signal,
          timeoutMs,
        },
      );
    };

    let shouldFallbackToRpc = false;

    try {
      for (let i = 0; i < planChunks.length; i += 1) {
        const chunkMeta = planChunks[i]!;
        assertNotAborted(req.signal);

        if (chunkMeta.completed) {
          skippedChunks += 1;
          continue;
        }

        const plan = req.congestion.getPlan(req.totalBytes);
        const chunkStartMs = this.now();

        let pushRes: HostRpcOutput<"pushChunkHttp">;
        try {
          if (
            prefetched &&
            prefetched.chunkIndex === chunkMeta.chunkIndex &&
            prefetched.offsetBytes === chunkMeta.offsetBytes &&
            prefetched.lengthBytes === chunkMeta.lengthBytes
          ) {
            const p = prefetched.promise;
            prefetched = null;
            pushRes = await p;
          } else {
            await discardPrefetch(true);
            pushRes = await startUpload(chunkMeta, plan.timeoutMs);
          }
        } catch (err) {
          await discardPrefetch(false);
          if (isAbortError(err)) throw err;
          if (chunksTransferredByHttp === 0) {
            this.markHostUnreachable(req.sourceHostId);
            shouldFallbackToRpc = true;
            break;
          }
          req.congestion.recordChunkSample({
            rawBytes: chunkMeta.lengthBytes,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw err;
        }

        // Auto-halve chunk size on HTTP 413 (reverse-proxy body limit) down to 64 KiB.
        if (
          !pushRes.accepted &&
          pushRes.statusCode === 413 &&
          chunkMeta.lengthBytes > MIN_HTTP_BINARY_CHUNK_BYTES
        ) {
          await discardPrefetch(true);
          this.relayHub.releaseSlot(req.jobId, req.artifactKind, chunkMeta.chunkIndex);
          relayMaxChunkBytes = Math.max(
            MIN_HTTP_BINARY_CHUNK_BYTES,
            Math.floor(chunkMeta.lengthBytes / 2),
          );
          replanTailIfNeeded(i, chunkMeta.offsetBytes, relayMaxChunkBytes);
          nominalChunkSize = planChunks[i]?.lengthBytes ?? relayMaxChunkBytes;
          i -= 1;
          continue;
        }

        if (!pushRes.accepted) {
          await discardPrefetch(false);
          this.relayHub.releaseSlot(req.jobId, req.artifactKind, chunkMeta.chunkIndex);
          if (chunksTransferredByHttp === 0) {
            this.markHostUnreachable(req.sourceHostId);
            shouldFallbackToRpc = true;
            break;
          }
          req.congestion.recordChunkSample({
            rawBytes: chunkMeta.lengthBytes,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw new Error(
            `HTTP binary relay upload rejected chunk #${chunkMeta.chunkIndex} (HTTP ${pushRes.statusCode}).`,
          );
        }

        // Pipeline next upload while target downloads current chunk when unthrottled.
        if (plan.inFlight >= 2 && plan.unthrottled) {
          let nextIdx = i + 1;
          while (nextIdx < planChunks.length && planChunks[nextIdx]!.completed) {
            nextIdx += 1;
          }
          if (nextIdx < planChunks.length) {
            const nextMeta = planChunks[nextIdx]!;
            if (nextMeta.lengthBytes <= relayMaxChunkBytes) {
              const nextPromise = startUpload(nextMeta, plan.timeoutMs);
              nextPromise.catch(() => undefined);
              prefetched = {
                chunkIndex: nextMeta.chunkIndex,
                offsetBytes: nextMeta.offsetBytes,
                lengthBytes: nextMeta.lengthBytes,
                promise: nextPromise,
              };
            }
          }
        }

        const downloadTicket = this.relayHub.mintDownloadTicket({
          hostId: req.targetHostId,
          jobId: req.jobId,
          artifactKind: req.artifactKind,
          chunkIndex: chunkMeta.chunkIndex,
          expectedSha256: pushRes.chunkSha256,
        });

        let pullRes: HostRpcOutput<"pullChunkHttp">;
        try {
          pullRes = await this.rpcClient.call(
            "pullChunkHttp",
            {
              jobId: req.jobId,
              artifactKind: req.artifactKind,
              chunkIndex: chunkMeta.chunkIndex,
              totalChunks: planChunks.length,
              chunkSha256: pushRes.chunkSha256,
              url: dstChunkUrl,
              ticket: downloadTicket.ticket,
              timeoutMs: plan.timeoutMs,
              ...(tailResized ? { allowTailResize: true } : {}),
            },
            {
              hostId: req.targetHostId,
              signal: req.signal,
              timeoutMs: plan.timeoutMs,
            },
          );
        } catch (err) {
          await discardPrefetch(false);
          this.relayHub.releaseSlot(req.jobId, req.artifactKind, chunkMeta.chunkIndex);
          if (isAbortError(err)) throw err;
          if (chunksTransferredByHttp === 0) {
            this.markHostUnreachable(req.targetHostId);
            shouldFallbackToRpc = true;
            break;
          }
          req.congestion.recordChunkSample({
            rawBytes: pushRes.byteLength,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw err;
        } finally {
          this.relayHub.releaseSlot(req.jobId, req.artifactKind, chunkMeta.chunkIndex);
        }

        if (!pullRes.accepted) {
          await discardPrefetch(false);
          if (chunksTransferredByHttp === 0) {
            this.markHostUnreachable(req.targetHostId);
            shouldFallbackToRpc = true;
            break;
          }
          req.congestion.recordChunkSample({
            rawBytes: pushRes.byteLength,
            wireBytes: 0,
            durationMs: Math.max(1, this.now() - chunkStartMs),
            failed: true,
          });
          throw new Error(
            `HTTP binary relay download rejected chunk #${chunkMeta.chunkIndex} (HTTP ${pullRes.statusCode}).`,
          );
        }

        const chunkDurationMs = Math.max(1, this.now() - chunkStartMs);
        req.store.markJobChunkCompleted(
          req.jobId,
          req.artifactKind,
          chunkMeta.chunkIndex,
          pushRes.chunkSha256.toLowerCase(),
        );
        completedChunks += 1;
        chunksTransferredByHttp += 1;

        // Zero Base64 overhead: wire payload equals exact raw binary chunk length.
        const singleLegWire = pushRes.byteLength;
        const totalWireForChunk = req.doubleHop ? singleLegWire * 2 : singleLegWire;

        if (pullRes.alreadyPresent) {
          alreadyPresentChunks += 1;
          skippedChunks += 1;
        } else {
          rawBytesTransferred += pushRes.byteLength;
          wireBytesTransferred += totalWireForChunk;
        }

        req.congestion.recordChunkSample({
          rawBytes: pushRes.byteLength,
          wireBytes: pullRes.alreadyPresent ? 0 : totalWireForChunk,
          durationMs: chunkDurationMs,
        });

        const nextOffset = chunkMeta.offsetBytes + pushRes.byteLength;
        if (nextOffset < req.totalBytes && completedChunks === i + 1) {
          const nextPlan = req.congestion.getPlan(req.totalBytes);
          replanTailIfNeeded(i + 1, nextOffset, Math.min(nextPlan.chunkSizeBytes, relayMaxChunkBytes));
        }

        req.onProgress?.({
          completedChunks,
          totalChunks: planChunks.length,
          rawBytesTransferred,
          wireBytesTransferred,
          chunkSizeBytes: nominalChunkSize,
          alreadyPresentChunks,
        });

        if (i < planChunks.length - 1 && !pullRes.alreadyPresent) {
          const delayMs = req.congestion.computeInterChunkDelayMs(
            totalWireForChunk,
            req.totalBytes,
            chunkDurationMs,
          );
          if (delayMs > 0) {
            await this.sleep(delayMs, req.signal);
          }
        }
      }
    } finally {
      await discardPrefetch(false);
      this.relayHub.releaseJob(req.jobId);
    }

    if (shouldFallbackToRpc) {
      return this.fallback.transferArtifact(req);
    }

    return {
      totalChunks: planChunks.length,
      completedChunks,
      skippedChunks,
      alreadyPresentChunks,
      rawBytesTransferred,
      wireBytesTransferred,
      chunkSizeBytes: nominalChunkSize,
      durationMs: Math.max(0, this.now() - startMs),
      transportKind: "http-binary-relay",
    };
  }
}

export interface TransportSelectionResult {
  readonly transport: TransferTransport;
  readonly fallbackReason: string | null;
}

/**
 * Select the best available transport. When `relayHub`, `pluginId`, and
 * `resolveHostBaseUrl` are supplied and enabled, returns `HttpBinaryRelayTransport`
 * (which automatically falls back per-host to `BbHostRpcTransport` when unreachable).
 */
export function selectTransport(options: {
  readonly rpcClient: HostRpcClient;
  readonly relayHub?: BinaryRelayHub | null;
  readonly pluginId?: string | null;
  readonly resolveHostBaseUrl?: HostBaseUrlResolver | null;
  readonly relayBaseUrl?: string | null;
  readonly preferBinaryRelay?: boolean;
  readonly binaryRelayReady?: boolean;
  readonly budgetLimiter?: ActiveInputBudgetLimiter;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): TransportSelectionResult {
  const staticBaseUrl = options.relayBaseUrl?.trim() ?? "";
  const resolver: HostBaseUrlResolver | null =
    options.resolveHostBaseUrl ??
    (staticBaseUrl.length > 0 ? async () => staticBaseUrl : null);

  if (
    options.preferBinaryRelay &&
    options.binaryRelayReady &&
    options.relayHub &&
    options.pluginId &&
    options.pluginId.trim().length > 0 &&
    resolver
  ) {
    return {
      transport: new HttpBinaryRelayTransport({
        rpcClient: options.rpcClient,
        relayHub: options.relayHub,
        pluginId: options.pluginId.trim(),
        resolveHostBaseUrl: resolver,
        budgetLimiter: options.budgetLimiter,
        now: options.now,
        sleep: options.sleep,
      }),
      fallbackReason: null,
    };
  }
  const fallbackReason =
    options.preferBinaryRelay
      ? "Binary HTTP relay is not configured; falling back to BbHostRpcTransport."
      : null;
  return {
    transport: new BbHostRpcTransport({
      rpcClient: options.rpcClient,
      budgetLimiter: options.budgetLimiter,
      now: options.now,
      sleep: options.sleep,
    }),
    fallbackReason,
  };
}
