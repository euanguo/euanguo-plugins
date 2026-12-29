import {
  DEFAULT_LAN_CHUNK_BYTES,
  DEFAULT_WAN_CHUNK_BYTES,
  FAST_LANE_BYTES,
  LAN_RTT_THRESHOLD_MS,
  MAX_LAN_CHUNK_BYTES,
  MAX_WAN_CHUNK_BYTES,
  METERED_WIRE_GUARD_MB,
  MIB,
  RTT_SPIKE_MULTIPLIER,
} from "../../shared/policy-rules.ts";
import type {
  HostCapabilities,
  SupportedEncoding,
  ThrottleProfile,
} from "../../shared/types.ts";

export const MIN_CALL_TIMEOUT_MS = 120_000;
export const MAX_CALL_TIMEOUT_MS = 300_000;
export const MIN_AIMD_RATE_BPS = 128 * 1024;
export const RELAY_SAFE_INITIAL_RATE_BPS = 256 * 1024;
export const LAN_FAST_THROUGHPUT_BPS = 2 * 1024 * 1024;
const AIMD_ADDITIVE_STEP_BPS = 64 * 1024;
const MAX_INTER_CHUNK_DELAY_MS = 10_000;
const WAN_HIGH_RTT_THRESHOLD_MS = 250;
const DURATION_SPIKE_MULTIPLIER = 2.5;
const DURATION_SPIKE_FLOOR_MS = 1500;
const CLEAN_RECOVERY_STREAK = 3;
const ENCODING_PRIORITY: readonly SupportedEncoding[] = ["zstd", "gzip", "identity"];

/**
 * Negotiate best mutually supported transfer compression encoding.
 * Order: `zstd` -> `gzip` -> `identity`.
 */
export function negotiateEncoding(
  sourceCaps: HostCapabilities | null | undefined,
  targetCaps: HostCapabilities | null | undefined,
): SupportedEncoding {
  const defaultSet: readonly SupportedEncoding[] = ["gzip", "identity"];
  const srcList =
    sourceCaps && sourceCaps.supportedEncodings.length > 0
      ? sourceCaps.supportedEncodings
      : defaultSet;
  const dstList =
    targetCaps && targetCaps.supportedEncodings.length > 0
      ? targetCaps.supportedEncodings
      : defaultSet;

  const srcSet = new Set<SupportedEncoding>(srcList);
  const dstSet = new Set<SupportedEncoding>(dstList);
  for (const candidate of ENCODING_PRIORITY) {
    if (srcSet.has(candidate) && dstSet.has(candidate)) {
      return candidate;
    }
  }
  return "identity";
}

/**
 * Compute dynamic host RPC `timeoutMs` clamped strictly to `[120_000, 300_000]`
 * so chunk transfers never hit BB's 30s default timeout.
 */
export function computeCallTimeoutMs(
  chunkBytes: number,
  bandwidthBytesPerSec: number,
): number {
  const safeBytes = Math.max(0, chunkBytes);
  const safeBps = Math.max(1, bandwidthBytesPerSec);
  const estimatedChunkSec = safeBytes / safeBps;
  const rawMs = Math.ceil(estimatedChunkSec * 4 * 1000);
  return Math.max(MIN_CALL_TIMEOUT_MS, Math.min(MAX_CALL_TIMEOUT_MS, rawMs));
}

export interface CongestionControllerOptions {
  readonly profile: ThrottleProfile;
  readonly doubleHop?: boolean;
  readonly sourceMaxChunkBytes?: number;
  readonly targetMaxChunkBytes?: number;
  readonly meteredSoftConfirmMb?: number;
}

export interface ProbeSample {
  readonly rttMs: number;
  readonly throughputBps?: number | null;
}

export interface ChunkSample {
  readonly rawBytes: number;
  readonly wireBytes: number;
  /** Optional explicit link-RTT sample (do NOT pass full bulk chunk transfer wall-clock time). */
  readonly rttMs?: number;
  readonly durationMs: number;
  readonly failed?: boolean;
}

export interface CongestionPlan {
  readonly lane: "fast" | "bulk";
  readonly chunkSizeBytes: number;
  readonly inFlight: number;
  readonly unthrottled: boolean;
  readonly congested: boolean;
  readonly pipeBudgetBps: number | null;
  readonly effectiveRateBps: number | null;
  readonly interChunkDelayMs: number;
  readonly timeoutMs: number;
  readonly meteredSoftConfirmBytes: number | null;
}

/**
 * Dual-lane + adaptive AIMD congestion controller for Gangway chunk transfers.
 *
 * - Fast Lane (`< 128 KiB`): never throttled.
 * - `auto` (default): unthrottled `512 KiB–1 MiB` on low-RTT fast LAN
 *   (`RTT < 15 ms && throughput > 2 MB/s`); drops to `128–256 KiB`, `inFlight = 1`,
 *   smooth inter-chunk pacing (`pipeBudget / 2` on double-hop relays), and AIMD
 *   backoff (floor `128 KB/s`) on `RTT >= 15 ms` or `> 1.8x` baseline spike.
 * - Explicit overrides: `lan-fast`, `relay-safe`, `metered-cellular`.
 */
export class AdaptiveCongestionController {
  private readonly profile: ThrottleProfile;
  private readonly doubleHop: boolean;
  private readonly maxAllowedChunkBytes: number;
  private readonly meteredSoftConfirmBytes: number | null;

  private baselineRttMs: number | null = null;
  private baselineChunkDurationMs: number | null = null;
  private cleanStreak = 0;
  private latestThroughputBps: number | null = null;
  private pipeBudgetBps: number | null = null;
  private chunkSizeBytes: number;
  private inFlight: number;
  private congested = false;

  constructor(options: CongestionControllerOptions) {
    this.profile = options.profile;
    this.doubleHop = Boolean(options.doubleHop);
    this.maxAllowedChunkBytes = Math.max(
      1,
      Math.min(
        MAX_LAN_CHUNK_BYTES,
        options.sourceMaxChunkBytes ?? MAX_LAN_CHUNK_BYTES,
        options.targetMaxChunkBytes ?? MAX_LAN_CHUNK_BYTES,
      ),
    );
    this.meteredSoftConfirmBytes =
      this.profile === "metered-cellular"
        ? Math.floor(Math.max(1, options.meteredSoftConfirmMb ?? METERED_WIRE_GUARD_MB) * MIB)
        : null;

    if (this.profile === "lan-fast") {
      this.chunkSizeBytes = this.clampChunk(DEFAULT_LAN_CHUNK_BYTES);
      this.inFlight = 2;
      this.pipeBudgetBps = null;
    } else if (this.profile === "relay-safe") {
      this.chunkSizeBytes = this.clampChunk(MAX_WAN_CHUNK_BYTES);
      this.inFlight = 1;
      this.pipeBudgetBps = RELAY_SAFE_INITIAL_RATE_BPS;
      this.congested = true;
    } else if (this.profile === "metered-cellular") {
      this.chunkSizeBytes = this.clampChunk(MAX_WAN_CHUNK_BYTES);
      this.inFlight = 1;
      this.pipeBudgetBps = RELAY_SAFE_INITIAL_RATE_BPS;
    } else {
      // `auto` starts conservative-fast until the first probe calibrates the link.
      this.chunkSizeBytes = this.clampChunk(DEFAULT_LAN_CHUNK_BYTES);
      this.inFlight = 1;
      this.pipeBudgetBps = null;
    }
  }

  private clampChunk(bytes: number): number {
    return Math.max(1, Math.min(this.maxAllowedChunkBytes, Math.floor(bytes)));
  }

  getBaselineRttMs(): number | null {
    return this.baselineRttMs;
  }

  recordProbe(sample: ProbeSample): void {
    const rttMs = Math.max(0, sample.rttMs);
    if (sample.throughputBps !== undefined && sample.throughputBps !== null) {
      this.latestThroughputBps = Math.max(1, sample.throughputBps);
    }

    if (this.baselineRttMs === null) {
      this.baselineRttMs = Math.max(0.5, rttMs);
    } else if (rttMs < this.baselineRttMs) {
      this.baselineRttMs = Math.max(0.5, rttMs);
    }

    if (this.profile === "lan-fast") {
      this.congested = false;
      this.pipeBudgetBps = null;
      this.inFlight = 2;
      this.chunkSizeBytes = this.clampChunk(
        (this.latestThroughputBps ?? 0) > LAN_FAST_THROUGHPUT_BPS * 4
          ? MAX_LAN_CHUNK_BYTES
          : DEFAULT_LAN_CHUNK_BYTES,
      );
      return;
    }

    if (this.profile === "relay-safe") {
      this.inFlight = 1;
      this.congested = true;
      this.pipeBudgetBps = Math.max(
        MIN_AIMD_RATE_BPS,
        this.pipeBudgetBps ?? RELAY_SAFE_INITIAL_RATE_BPS,
      );
      const isHighRtt = rttMs >= LAN_RTT_THRESHOLD_MS;
      this.chunkSizeBytes = this.clampChunk(
        isHighRtt ? DEFAULT_WAN_CHUNK_BYTES : MAX_WAN_CHUNK_BYTES,
      );
      return;
    }

    if (this.profile === "metered-cellular") {
      this.inFlight = 1;
      const isSpike =
        this.baselineRttMs !== null &&
        rttMs >= 5 &&
        rttMs > this.baselineRttMs * RTT_SPIKE_MULTIPLIER;
      if (rttMs >= LAN_RTT_THRESHOLD_MS || isSpike) {
        this.congested = true;
        this.chunkSizeBytes = this.clampChunk(DEFAULT_WAN_CHUNK_BYTES);
        this.pipeBudgetBps = Math.max(
          MIN_AIMD_RATE_BPS,
          Math.floor((this.pipeBudgetBps ?? RELAY_SAFE_INITIAL_RATE_BPS) / 2),
        );
      } else {
        this.congested = false;
        this.chunkSizeBytes = this.clampChunk(MAX_WAN_CHUNK_BYTES);
      }
      return;
    }

    // `auto` mode: calibrate initial chunk sizing from link RTT without locking
    // steady WAN links into artificial sleep throttling. Backoff only engages on
    // real RTT spikes relative to baseline, duration collapse, or transfer errors.
    const spike =
      this.baselineRttMs !== null &&
      rttMs >= LAN_RTT_THRESHOLD_MS &&
      rttMs > this.baselineRttMs * RTT_SPIKE_MULTIPLIER;
    const throughput = this.latestThroughputBps;
    const fastLan =
      rttMs < LAN_RTT_THRESHOLD_MS &&
      !spike &&
      (throughput === null || throughput > LAN_FAST_THROUGHPUT_BPS);

    if (fastLan) {
      this.congested = false;
      this.pipeBudgetBps = null;
      this.inFlight = 2;
      this.chunkSizeBytes = this.clampChunk(
        (throughput ?? 0) > LAN_FAST_THROUGHPUT_BPS * 4
          ? MAX_LAN_CHUNK_BYTES
          : DEFAULT_LAN_CHUNK_BYTES,
      );
      return;
    }

    if (spike) {
      this.congested = true;
      this.inFlight = 1;
      this.chunkSizeBytes = this.clampChunk(DEFAULT_WAN_CHUNK_BYTES);
      const seedRate =
        this.pipeBudgetBps ??
        (throughput !== null
          ? Math.max(MIN_AIMD_RATE_BPS, throughput)
          : RELAY_SAFE_INITIAL_RATE_BPS);
      this.pipeBudgetBps = Math.max(MIN_AIMD_RATE_BPS, Math.floor(seedRate));
      return;
    }

    // Steady WAN / relayed link: stay unthrottled (no artificial inter-chunk sleep)
    // with balanced 256 KiB chunks (or 128 KiB on very high RTT >= 250ms) and
    // read-ahead pipelining (`inFlight = 2`) when RTT is moderate.
    this.congested = false;
    this.pipeBudgetBps = null;
    this.inFlight = rttMs < WAN_HIGH_RTT_THRESHOLD_MS ? 2 : 1;
    this.chunkSizeBytes = this.clampChunk(
      rttMs >= WAN_HIGH_RTT_THRESHOLD_MS ? DEFAULT_WAN_CHUNK_BYTES : MAX_WAN_CHUNK_BYTES,
    );
  }

  recordChunkSample(sample: ChunkSample): void {
    const durationMs = Math.max(1, sample.durationMs);
    const durationSec = Math.max(durationMs / 1000, 0.001);
    const throughputBps =
      sample.wireBytes > 0 ? sample.wireBytes / durationSec : this.latestThroughputBps;

    if (throughputBps !== null && throughputBps > 0) {
      this.latestThroughputBps = throughputBps;
    }

    const explicitRttMs =
      sample.rttMs !== undefined && Number.isFinite(sample.rttMs)
        ? Math.max(0, sample.rttMs)
        : null;

    if (explicitRttMs !== null) {
      if (this.baselineRttMs === null) {
        this.baselineRttMs = Math.max(0.5, explicitRttMs);
      } else if (!sample.failed && explicitRttMs < this.baselineRttMs) {
        this.baselineRttMs = Math.max(0.5, explicitRttMs);
      }
    }

    if (this.profile === "lan-fast") {
      this.pipeBudgetBps = null;
      this.congested = false;
      this.inFlight = 2;
      this.chunkSizeBytes = this.clampChunk(
        (throughputBps ?? 0) > LAN_FAST_THROUGHPUT_BPS * 4
          ? MAX_LAN_CHUNK_BYTES
          : DEFAULT_LAN_CHUNK_BYTES,
      );
      return;
    }

    const rttSpike =
      explicitRttMs !== null &&
      this.baselineRttMs !== null &&
      explicitRttMs >= LAN_RTT_THRESHOLD_MS &&
      explicitRttMs > this.baselineRttMs * RTT_SPIKE_MULTIPLIER;

    const durationSpike =
      !sample.failed &&
      this.baselineChunkDurationMs !== null &&
      durationMs > Math.max(DURATION_SPIKE_FLOOR_MS, this.baselineChunkDurationMs * DURATION_SPIKE_MULTIPLIER);

    if (!sample.failed && sample.wireBytes > 0) {
      if (this.baselineChunkDurationMs === null) {
        this.baselineChunkDurationMs = durationMs;
      } else if (durationMs < this.baselineChunkDurationMs) {
        this.baselineChunkDurationMs = durationMs;
      } else if (!durationSpike) {
        // Gentle EWMA upward drift so larger chunks do not false-trigger spikes.
        this.baselineChunkDurationMs = Math.round(
          this.baselineChunkDurationMs * 0.85 + durationMs * 0.15,
        );
      }
    }

    const isCongestedEvent = Boolean(sample.failed) || rttSpike || durationSpike;

    if (isCongestedEvent) {
      this.cleanStreak = 0;
      this.congested = true;
      this.inFlight = 1;
      const baseRate =
        this.pipeBudgetBps ??
        (throughputBps !== null
          ? Math.max(MIN_AIMD_RATE_BPS * 2, Math.floor(throughputBps))
          : RELAY_SAFE_INITIAL_RATE_BPS * 2);
      // AIMD multiplicative decrease (halve), floored at 128 KB/s.
      this.pipeBudgetBps = Math.max(MIN_AIMD_RATE_BPS, Math.floor(baseRate / 2));
      this.chunkSizeBytes = this.clampChunk(
        sample.failed || rttSpike ? DEFAULT_WAN_CHUNK_BYTES : MAX_WAN_CHUNK_BYTES,
      );
      return;
    }

    // Clean sample — linear AIMD additive increase or unthrottled recovery.
    this.cleanStreak += 1;
    if (this.profile === "relay-safe" || this.profile === "metered-cellular") {
      this.inFlight = 1;
      const current = this.pipeBudgetBps ?? RELAY_SAFE_INITIAL_RATE_BPS;
      this.pipeBudgetBps = current + AIMD_ADDITIVE_STEP_BPS;
      this.chunkSizeBytes = this.clampChunk(MAX_WAN_CHUNK_BYTES);
      this.congested = this.profile === "relay-safe";
      return;
    }

    // `auto` clean progression & recovery
    if (this.pipeBudgetBps !== null) {
      const step = Math.max(
        AIMD_ADDITIVE_STEP_BPS,
        Math.floor((throughputBps ?? 0) * 0.25),
      );
      this.pipeBudgetBps += step;
      if (
        this.cleanStreak >= CLEAN_RECOVERY_STREAK &&
        ((throughputBps ?? 0) > LAN_FAST_THROUGHPUT_BPS ||
          this.pipeBudgetBps >= Math.max(512 * 1024, (throughputBps ?? 0) * 1.2))
      ) {
        this.congested = false;
        this.pipeBudgetBps = null;
        this.inFlight = 2;
        this.chunkSizeBytes = this.clampChunk(
          (throughputBps ?? 0) > LAN_FAST_THROUGHPUT_BPS
            ? DEFAULT_LAN_CHUNK_BYTES
            : MAX_WAN_CHUNK_BYTES,
        );
      } else {
        this.chunkSizeBytes = this.clampChunk(
          this.pipeBudgetBps >= 512 * 1024 ? MAX_WAN_CHUNK_BYTES : DEFAULT_WAN_CHUNK_BYTES,
        );
      }
      return;
    }

    // Unthrottled healthy `auto` link: step chunk size up to 512 KiB–1 MiB as throughput proves out.
    this.congested = false;
    this.inFlight = 2;
    if ((throughputBps ?? 0) > LAN_FAST_THROUGHPUT_BPS * 4) {
      this.chunkSizeBytes = this.clampChunk(MAX_LAN_CHUNK_BYTES);
    } else if ((throughputBps ?? 0) > 512 * 1024) {
      this.chunkSizeBytes = this.clampChunk(DEFAULT_LAN_CHUNK_BYTES);
    }
  }

  getEffectiveRateBps(): number | null {
    if (this.pipeBudgetBps === null) return null;
    return this.doubleHop
      ? Math.max(1, Math.floor(this.pipeBudgetBps / 2))
      : this.pipeBudgetBps;
  }

  computeInterChunkDelayMs(
    wireBytes: number,
    totalRawBytes?: number,
    elapsedMs = 0,
  ): number {
    if (totalRawBytes !== undefined && totalRawBytes < FAST_LANE_BYTES) {
      return 0;
    }
    const rate = this.getEffectiveRateBps();
    if (rate === null || wireBytes <= 0) return 0;
    const targetMs = Math.ceil((wireBytes / rate) * 1000);
    const remainingMs = targetMs - Math.max(0, Math.floor(elapsedMs));
    return Math.max(0, Math.min(MAX_INTER_CHUNK_DELAY_MS, remainingMs));
  }

  getPlan(totalRawBytes: number): CongestionPlan {
    const isFastLane = totalRawBytes < FAST_LANE_BYTES;
    if (isFastLane) {
      const chunkSizeBytes = this.clampChunk(Math.max(1, Math.min(FAST_LANE_BYTES, totalRawBytes || FAST_LANE_BYTES)));
      const estRate = this.latestThroughputBps ?? LAN_FAST_THROUGHPUT_BPS;
      return {
        lane: "fast",
        chunkSizeBytes,
        inFlight: 1,
        unthrottled: true,
        congested: false,
        pipeBudgetBps: null,
        effectiveRateBps: null,
        interChunkDelayMs: 0,
        timeoutMs: computeCallTimeoutMs(chunkSizeBytes, estRate),
        meteredSoftConfirmBytes: this.meteredSoftConfirmBytes,
      };
    }

    const effectiveRate = this.getEffectiveRateBps();
    const unthrottled = effectiveRate === null;
    const bandwidthForTimeout =
      effectiveRate ?? this.latestThroughputBps ?? MIN_AIMD_RATE_BPS;

    return {
      lane: "bulk",
      chunkSizeBytes: this.chunkSizeBytes,
      inFlight: this.inFlight,
      unthrottled,
      congested: this.congested,
      pipeBudgetBps: this.pipeBudgetBps,
      effectiveRateBps: effectiveRate,
      interChunkDelayMs: effectiveRate
        ? this.computeInterChunkDelayMs(this.chunkSizeBytes, totalRawBytes)
        : 0,
      timeoutMs: computeCallTimeoutMs(this.chunkSizeBytes, bandwidthForTimeout),
      meteredSoftConfirmBytes: this.meteredSoftConfirmBytes,
    };
  }
}
