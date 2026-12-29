import type { z } from "zod";
import type { gangwayHostContract } from "../../shared/contract.ts";
import { BASE64_WIRE_OVERHEAD } from "../../shared/policy-rules.ts";
import { delayWithAbort, sha256Hex } from "../../shared/runtime-utils.ts";
import type { HostCapabilities } from "../../shared/types.ts";
import type { GangwayStore, SyncJobChunkRecord } from "../storage.ts";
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
}

export interface TransferTransport {
  readonly kind: "bb-host-rpc" | "http-binary-relay";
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
      const probeBytes = Math.max(256, Buffer.byteLength(JSON.stringify(caps), "utf8"));
      return {
        rttMs,
        throughputBps: Math.max(1, Math.round((probeBytes / rttMs) * 1000)),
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
    const probeBytes =
      Math.max(256, Buffer.byteLength(JSON.stringify(sourceCaps), "utf8")) +
      Math.max(256, Buffer.byteLength(JSON.stringify(targetCaps), "utf8"));
    return {
      rttMs,
      throughputBps: Math.max(1, Math.round((probeBytes / rttMs) * 1000)),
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
    let lastChunkSize = initialPlan.chunkSizeBytes;

    for (let i = 0; i < planChunks.length; i += 1) {
      const chunkMeta = planChunks[i]!;
      assertNotAborted(req.signal);

      if (chunkMeta.completed) {
        skippedChunks += 1;
        continue;
      }

      const plan = req.congestion.getPlan(req.totalBytes);
      lastChunkSize = chunkMeta.lengthBytes;
      const chunkStartMs = this.now();

      let readRes: HostRpcOutput<"readChunk">;
      try {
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
      } catch (err) {
        req.congestion.recordChunkSample({
          rawBytes: chunkMeta.lengthBytes,
          wireBytes: 0,
          rttMs: Math.max(1, this.now() - chunkStartMs),
          durationMs: Math.max(1, this.now() - chunkStartMs),
          failed: true,
        });
        throw err;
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
        req.congestion.recordChunkSample({
          rawBytes: readRes.byteLength,
          wireBytes: 0,
          rttMs: Math.max(1, this.now() - chunkStartMs),
          durationMs: Math.max(1, this.now() - chunkStartMs),
          failed: true,
        });
        throw err;
      }

      if (!writeRes.accepted) {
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

      req.congestion.recordChunkSample({
        rawBytes: readRes.byteLength,
        wireBytes: writeRes.alreadyPresent ? 0 : totalWireForChunk,
        rttMs: chunkDurationMs,
        durationMs: chunkDurationMs,
      });

      // Dynamically re-slice unstarted tail if congestion control changed chunk size.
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
        chunkSizeBytes: lastChunkSize,
        alreadyPresentChunks,
      });

      // Apply inter-chunk pacing on bulk throttled links (skipped on Fast Lane & last chunk).
      if (i < planChunks.length - 1 && !writeRes.alreadyPresent) {
        const delayMs = req.congestion.computeInterChunkDelayMs(
          totalWireForChunk,
          req.totalBytes,
        );
        if (delayMs > 0) {
          await this.sleep(delayMs, req.signal);
        }
      }
    }

    return {
      totalChunks: planChunks.length,
      completedChunks,
      skippedChunks,
      alreadyPresentChunks,
      rawBytesTransferred,
      wireBytesTransferred,
      chunkSizeBytes: lastChunkSize,
      durationMs: Math.max(0, this.now() - startMs),
    };
  }
}

/**
 * Optional future direct binary relay transport over
 * `bb.http.route("GET", "/transfers/chunk", ..., { auth: "token" })` or
 * `bb.http.experimental_websocket` (`Uint8Array`) when `experimental_appUrl` is
 * peer-reachable. Eliminates Base64 +33% framing overhead with zero extra ports.
 */
export class HttpBinaryRelayTransport implements TransferTransport {
  readonly kind = "http-binary-relay" as const;
  readonly relayBaseUrl: string;

  constructor(relayBaseUrl: string) {
    this.relayBaseUrl = relayBaseUrl;
  }

  probe(): Promise<TransportProbeResult> {
    return Promise.reject(
      new Error("NOT_IMPLEMENTED_YET: HttpBinaryRelayTransport is an optional future transport (bb.http.route) and is not enabled yet."),
    );
  }

  readChunk(): Promise<HostRpcOutput<"readChunk">> {
    return Promise.reject(
      new Error("NOT_IMPLEMENTED_YET: HttpBinaryRelayTransport is an optional future transport (bb.http.route) and is not enabled yet."),
    );
  }

  writeChunk(): Promise<HostRpcOutput<"writeChunk">> {
    return Promise.reject(
      new Error("NOT_IMPLEMENTED_YET: HttpBinaryRelayTransport is an optional future transport (bb.http.route) and is not enabled yet."),
    );
  }

  transferArtifact(): Promise<TransferArtifactResult> {
    return Promise.reject(
      new Error("NOT_IMPLEMENTED_YET: HttpBinaryRelayTransport is an optional future transport (bb.http.route) and is not enabled yet."),
    );
  }
}

export interface TransportSelectionResult {
  readonly transport: TransferTransport;
  readonly fallbackReason: string | null;
}

/**
 * Select the best available transport. Until the optional binary HTTP relay
 * transport is enabled, requests automatically fall back to `BbHostRpcTransport`.
 */
export function selectTransport(options: {
  readonly rpcClient: HostRpcClient;
  readonly relayBaseUrl?: string | null;
  readonly preferBinaryRelay?: boolean;
  readonly binaryRelayReady?: boolean;
  readonly budgetLimiter?: ActiveInputBudgetLimiter;
}): TransportSelectionResult {
  if (
    options.preferBinaryRelay &&
    options.binaryRelayReady &&
    options.relayBaseUrl &&
    options.relayBaseUrl.trim().length > 0
  ) {
    return {
      transport: new HttpBinaryRelayTransport(options.relayBaseUrl.trim()),
      fallbackReason: null,
    };
  }
  const fallbackReason =
    options.preferBinaryRelay && !options.binaryRelayReady
      ? "Binary HTTP relay is not enabled yet; falling back to BbHostRpcTransport."
      : null;
  return {
    transport: new BbHostRpcTransport({
      rpcClient: options.rpcClient,
      budgetLimiter: options.budgetLimiter,
    }),
    fallbackReason,
  };
}
