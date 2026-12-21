import { canonicalJson } from "../domain/index.ts";

export type CircuitBreakerStatus = "CLOSED" | "HALF_OPEN" | "TRIPPED";

export type CircuitBreakerTripReason =
  "OSCILLATION_DETECTED" | "NO_PROGRESS_LIMIT" | "REPEATED_ERROR_LIMIT";

export interface CircuitBreakerLimits {
  readonly maxConsecutiveNoProgress: number;
  readonly maxConsecutiveSameError: number;
  /**
   * `loop` (default) keeps 100% Mode B batch-loop semantics.
   * `interactive` disables no-progress tripping and only trips on failure-state
   * oscillation or repeated identical errors at an unchanged tree digest.
   */
  readonly mode?: "loop" | "interactive";
}

export const DEFAULT_CIRCUIT_BREAKER_LIMITS: CircuitBreakerLimits = {
  maxConsecutiveNoProgress: 3,
  maxConsecutiveSameError: 3,
};

export interface CircuitBreakerState {
  readonly status: CircuitBreakerStatus;
  readonly lastProgressDigest: string | null;
  readonly seenProgressDigests: readonly string[];
  /** Interactive-mode failure-state keys `${digest}::${errorSignature}` (capped). */
  readonly seenFailedKeys?: readonly string[];
  readonly passedScenarioIds: readonly string[];
  readonly everPassedScenarioIds: readonly string[];
  readonly lastErrorSignature: string | null;
  readonly consecutiveNoProgressCount: number;
  readonly consecutiveSameErrorCount: number;
  readonly tripReason: CircuitBreakerTripReason | null;
  readonly tripDetail: string | null;
  readonly totalIterations: number;
  readonly updatedAt: number;
}

export interface CircuitBreakerProgressInput {
  readonly passedScenarioIds: readonly string[];
  readonly openBlockingKeys: readonly string[];
  readonly normalizedDiffAndUntrackedHash: string;
}

export interface CircuitBreakerObservation {
  readonly progressDigest: string;
  readonly passedScenarioIds: readonly string[];
  readonly errorSignature?: string | null;
  readonly nowMs: number;
}

function sortedUnique(items: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of items) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) seen.add(trimmed);
  }
  return [...seen].sort();
}

export const MAX_SEEN_PROGRESS_DIGESTS = 1000;
const MAX_ERROR_SIGNATURE_LEN = 300;
const ERROR_SIGNATURE_EDGE_LEN = 150;

export function createInitialCircuitBreakerState(nowMs = 0): CircuitBreakerState {
  return {
    status: "CLOSED",
    lastProgressDigest: null,
    seenProgressDigests: [],
    seenFailedKeys: [],
    passedScenarioIds: [],
    everPassedScenarioIds: [],
    lastErrorSignature: null,
    consecutiveNoProgressCount: 0,
    consecutiveSameErrorCount: 0,
    tripReason: null,
    tripDetail: null,
    totalIterations: 0,
    updatedAt: nowMs,
  };
}

/** Fills defaults for legacy JSON rows persisted before `seenFailedKeys` existed. */
export function normalizeCircuitBreakerState(
  state: Omit<CircuitBreakerState, "seenFailedKeys"> & {
    readonly seenFailedKeys?: readonly string[] | undefined;
  },
): CircuitBreakerState {
  return { ...state, seenFailedKeys: state.seenFailedKeys ?? [] };
}

/**
 * Clears a non-`TRIPPED` interactive failure streak (e.g. right after a guarded main-branch
 * commit or a successful slice merge proves forward motion).
 *
 * A `TRIPPED` breaker is returned UNCHANGED: clearing it always requires verified
 * `AuthorityPort` approval via `resetCircuitBreaker`.
 */
export function clearInteractiveFailureStreak(
  state: CircuitBreakerState,
  nowMs: number,
): CircuitBreakerState {
  if (state.status === "TRIPPED") return state;
  return {
    ...state,
    status: "CLOSED",
    lastProgressDigest: null,
    seenProgressDigests: [],
    seenFailedKeys: [],
    lastErrorSignature: null,
    consecutiveNoProgressCount: 0,
    consecutiveSameErrorCount: 0,
    tripReason: null,
    tripDetail: null,
    updatedAt: nowMs,
  };
}

/**
 * Pure deterministic progress digest over sorted scenarios, open blocking keys,
 * and normalized diff/untracked content hash. Accepts `sha256Hex` callback so
 * `src/kernel/` stays 100% pure (zero `node:crypto`).
 */
export function computeProgressDigest(
  input: CircuitBreakerProgressInput,
  sha256Hex: (value: string) => string,
): string {
  const payload = canonicalJson({
    passedScenarioIds: sortedUnique(input.passedScenarioIds),
    openBlockingKeys: sortedUnique(input.openBlockingKeys),
    normalizedDiffAndUntrackedHash: input.normalizedDiffAndUntrackedHash.trim().toLowerCase(),
  });
  return sha256Hex(payload).toLowerCase();
}

function stripAnsiEscapes(input: string): string {
  const esc = String.fromCharCode(0x1b);
  if (!input.includes(esc)) return input;
  let out = "";
  let i = 0;
  while (i < input.length) {
    if (input[i] === esc && input[i + 1] === "[") {
      let j = i + 2;
      while (j < input.length) {
        const ch = input[j];
        if (ch !== undefined && ((ch >= "0" && ch <= "9") || ch === ";")) {
          j += 1;
          continue;
        }
        break;
      }
      const end = input[j];
      if (end !== undefined && ((end >= "A" && end <= "Z") || (end >= "a" && end <= "z"))) {
        i = j + 1;
        continue;
      }
    }
    out += input[i] ?? "";
    i += 1;
  }
  return out;
}

const ISO_TIMESTAMP_RE =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/gu;
const SPACE_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/gu;
const EPOCH_MS_RE = /\b1[6-9]\d{11}\b/gu;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const WIN_TEMP_RE = /[A-Za-z]:\\[^\s:'"]*?\\Temp\\[^\\\s:'"]+/giu;
const UNIX_TMPDIR_RE = /\/(?:private\/)?var\/folders\/[^/\s:'"]+\/[^/\s:'"]+\/T\/[^/\s:'"]+/gu;
const UNIX_TMP_RE = /\/(?:private\/)?tmp\/[^/\s:'"]+/gu;
const PID_RE = /\bpid\s*[=:]\s*\d+\b/giu;
const PID_SPACE_RE = /\bpid\s+\d+\b/giu;
const PROCESS_PID_RE = /\bprocess\s+\d+\b/giu;
const PREFIXED_HEX_ID_RE = /\b([a-z]{2,8}_)[0-9a-f]{8,}\b/giu;
const HEX_PREFIXED_RE = /\b0x[0-9a-f]{4,}\b/giu;
const LONG_HEX_RE = /\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b|\b[0-9a-f]{16,}\b/giu;
const FILE_LINE_COL_RE = /(\.[A-Za-z0-9]{1,8}):(\d+):(\d+)\b/gu;
const FILE_LINE_RE = /(\.[A-Za-z0-9]{1,8}):(\d+)\b/gu;
const WORD_LINE_RE = /\bline\s+(\d+)\b/giu;
const DURATION_RE = /\b\d+(?:\.\d+)?\s*(?:ms|sec|secs|seconds)\b/giu;

function bucketLine(rawLine: string): string {
  const n = Number.parseInt(rawLine, 10);
  if (!Number.isFinite(n) || n < 0) return "b0";
  return `b${Math.floor(n / 10) * 10}`;
}

/**
 * Normalizes an error string for circuit-breaker equality:
 * keeps error codes, file paths, symbols, and 10-line buckets while stripping
 * timestamps, temp directory prefixes, PIDs, durations, UUIDs, and hex nonces.
 */
export function normalizeErrorSignature(rawError: string): string {
  const stripped = stripAnsiEscapes(rawError)
    .replace(ISO_TIMESTAMP_RE, "<ts>")
    .replace(SPACE_TIMESTAMP_RE, "<ts>")
    .replace(EPOCH_MS_RE, "<ts>")
    .replace(UUID_RE, "<uuid>")
    .replace(WIN_TEMP_RE, "<tmp>")
    .replace(UNIX_TMPDIR_RE, "<tmp>")
    .replace(UNIX_TMP_RE, "<tmp>")
    .replace(PID_RE, "pid=<pid>")
    .replace(PID_SPACE_RE, "pid=<pid>")
    .replace(PROCESS_PID_RE, "process <pid>")
    .replace(PREFIXED_HEX_ID_RE, "$1<id>")
    .replace(HEX_PREFIXED_RE, "<hex>")
    .replace(LONG_HEX_RE, "<hex>")
    .replace(FILE_LINE_COL_RE, (_m, ext: string, line: string) => `${ext}:${bucketLine(line)}`)
    .replace(FILE_LINE_RE, (_m, ext: string, line: string) => `${ext}:${bucketLine(line)}`)
    .replace(WORD_LINE_RE, (_m, line: string) => `line ${bucketLine(line)}`)
    .replace(DURATION_RE, "<dur>")
    .replace(/\s+/gu, " ")
    .trim();
  if (stripped.length <= MAX_ERROR_SIGNATURE_LEN) {
    return stripped;
  }
  return `${stripped.slice(0, ERROR_SIGNATURE_EDGE_LEN)}...${stripped.slice(-ERROR_SIGNATURE_EDGE_LEN)}`;
}

function capSeenDigests(items: readonly string[], next: string): string[] {
  const appended = items.includes(next) ? [...items] : [...items, next];
  return appended.length > MAX_SEEN_PROGRESS_DIGESTS
    ? appended.slice(-MAX_SEEN_PROGRESS_DIGESTS)
    : appended;
}

/**
 * Interactive-mode evaluation (long-horizon Server-side sessions).
 *
 * - A passing observation (`errorSignature === null`) NEVER accumulates and resets both
 *   streaks (host-guarded mutations are not loop iterations).
 * - A failing observation only trips on failure-state oscillation
 *   (`${digest}::${errorSignature}` already failed without net new passed scenarios) or on
 *   `maxConsecutiveSameError` identical errors at an unchanged tree digest.
 * - Cleanly reverting an experiment back to a known-good tree is a PASSING observation, so it
 *   never trips.
 */
function evaluateInteractiveBreaker(
  state: CircuitBreakerState,
  observation: CircuitBreakerObservation,
  limits: CircuitBreakerLimits,
): CircuitBreakerState {
  const maxSameError = Math.max(1, Math.trunc(limits.maxConsecutiveSameError));
  const digest = observation.progressDigest.trim().toLowerCase();
  const nextPassed = sortedUnique(observation.passedScenarioIds);
  const everPassedSet = new Set(state.everPassedScenarioIds);
  const hasNetNewPassed = nextPassed.some((id) => !everPassedSet.has(id));
  const nextEverPassed = sortedUnique([...state.everPassedScenarioIds, ...nextPassed]);
  const rawErr = observation.errorSignature?.trim() ?? "";
  const errSig = rawErr.length > 0 ? normalizeErrorSignature(rawErr) : null;
  const isFirst = state.lastProgressDigest === null;
  const digestChanged = !isFirst && digest !== state.lastProgressDigest;
  const totalIterations = state.totalIterations + 1;
  const seenProgressDigests = capSeenDigests(state.seenProgressDigests, digest);

  if (errSig === null) {
    return {
      status: "CLOSED",
      lastProgressDigest: digest,
      seenProgressDigests,
      seenFailedKeys: [...(state.seenFailedKeys ?? [])],
      passedScenarioIds: nextPassed,
      everPassedScenarioIds: nextEverPassed,
      lastErrorSignature: null,
      consecutiveNoProgressCount: 0,
      consecutiveSameErrorCount: 0,
      tripReason: null,
      tripDetail: null,
      totalIterations,
      updatedAt: observation.nowMs,
    };
  }

  const failKey = `${digest}::${errSig}`;
  const seenFailedKeys = state.seenFailedKeys ?? [];
  if (!isFirst && digestChanged && seenFailedKeys.includes(failKey) && !hasNetNewPassed) {
    return {
      status: "TRIPPED",
      lastProgressDigest: digest,
      seenProgressDigests,
      seenFailedKeys: capSeenDigests(seenFailedKeys, failKey),
      passedScenarioIds: nextPassed,
      everPassedScenarioIds: nextEverPassed,
      lastErrorSignature: errSig,
      consecutiveNoProgressCount: 0,
      consecutiveSameErrorCount: 0,
      tripReason: "OSCILLATION_DETECTED",
      tripDetail: `Returned to previously failed tree ${digest.slice(0, 12)} with the same error and no net new passed scenarios.`,
      totalIterations,
      updatedAt: observation.nowMs,
    };
  }

  // Counts consecutive identical failing observations INCLUDING the first failure at a digest,
  // so `maxConsecutiveSameError` identical failures (default 3) trip at exactly that threshold.
  const sameErrorAsLast = errSig === state.lastErrorSignature;
  const nextSameError = !digestChanged && sameErrorAsLast ? state.consecutiveSameErrorCount + 1 : 1;
  let status: CircuitBreakerStatus = "CLOSED";
  let tripReason: CircuitBreakerTripReason | null = null;
  let tripDetail: string | null = null;
  if (nextSameError >= maxSameError) {
    status = "TRIPPED";
    tripReason = "REPEATED_ERROR_LIMIT";
    tripDetail = `Reached ${nextSameError}/${maxSameError} consecutive identical errors at an unchanged tree digest.`;
  } else if (nextSameError > 0 && nextSameError === maxSameError - 1) {
    status = "HALF_OPEN";
  }

  return {
    status,
    lastProgressDigest: digest,
    seenProgressDigests,
    seenFailedKeys: capSeenDigests(seenFailedKeys, failKey),
    passedScenarioIds: nextPassed,
    everPassedScenarioIds: nextEverPassed,
    lastErrorSignature: errSig,
    consecutiveNoProgressCount: 0,
    consecutiveSameErrorCount: nextSameError,
    tripReason,
    tripDetail,
    totalIterations,
    updatedAt: observation.nowMs,
  };
}

/**
 * Evaluates one observation against the persisted circuit breaker state.
 *
 * `mode: "loop"` (default) keeps the Mode B batch-loop contract:
 * - Returning to a previously seen `progressDigest` after moving away without
 *   net new `passedScenarioIds` (relative to monotonic `everPassedScenarioIds`)
 *   trips immediately (`OSCILLATION_DETECTED`).
 * - `consecutiveSameErrorCount` increments ONLY when `progressDigest` is unchanged
 *   and resets to `0` whenever `progressDigest` changes.
 * - Transitions `CLOSED` -> `HALF_OPEN` (1 away from limit) -> `TRIPPED`.
 * - `seenProgressDigests` is capped at `MAX_SEEN_PROGRESS_DIGESTS` (newest retained).
 *
 * `mode: "interactive"` never trips on unchanged digests alone (see
 * `evaluateInteractiveBreaker`).
 */
export function evaluateCircuitBreaker(
  state: CircuitBreakerState,
  observation: CircuitBreakerObservation,
  limits: CircuitBreakerLimits = DEFAULT_CIRCUIT_BREAKER_LIMITS,
): CircuitBreakerState {
  if (state.status === "TRIPPED") {
    return state;
  }

  if ((limits.mode ?? "loop") === "interactive") {
    return evaluateInteractiveBreaker(state, observation, limits);
  }

  const maxNoProgress = Math.max(1, Math.trunc(limits.maxConsecutiveNoProgress));
  const maxSameError = Math.max(1, Math.trunc(limits.maxConsecutiveSameError));
  const digest = observation.progressDigest.trim().toLowerCase();
  const nextPassed = sortedUnique(observation.passedScenarioIds);
  const everPassedSet = new Set(state.everPassedScenarioIds);
  const hasNetNewPassed = nextPassed.some((id) => !everPassedSet.has(id));
  const nextEverPassed = sortedUnique([...state.everPassedScenarioIds, ...nextPassed]);
  const rawErr = observation.errorSignature?.trim() ?? "";
  const errSig = rawErr.length > 0 ? normalizeErrorSignature(rawErr) : null;

  const isFirst = state.lastProgressDigest === null;
  const digestChanged = !isFirst && digest !== state.lastProgressDigest;
  const totalIterations = state.totalIterations + 1;

  if (!isFirst && digestChanged && state.seenProgressDigests.includes(digest) && !hasNetNewPassed) {
    return {
      status: "TRIPPED",
      lastProgressDigest: digest,
      seenProgressDigests: state.seenProgressDigests,
      passedScenarioIds: nextPassed,
      everPassedScenarioIds: nextEverPassed,
      lastErrorSignature: errSig,
      consecutiveNoProgressCount: state.consecutiveNoProgressCount + 1,
      consecutiveSameErrorCount: state.consecutiveSameErrorCount,
      tripReason: "OSCILLATION_DETECTED",
      tripDetail: `Returned to previously seen progress digest ${digest.slice(0, 12)} without net new passed scenarios.`,
      totalIterations,
      updatedAt: observation.nowMs,
    };
  }

  const appendedDigests = state.seenProgressDigests.includes(digest)
    ? state.seenProgressDigests
    : [...state.seenProgressDigests, digest];
  const seenProgressDigests =
    appendedDigests.length > MAX_SEEN_PROGRESS_DIGESTS
      ? appendedDigests.slice(-MAX_SEEN_PROGRESS_DIGESTS)
      : appendedDigests;

  let nextNoProgress = 0;
  let nextSameError = 0;
  if (!isFirst && !digestChanged) {
    nextNoProgress = state.consecutiveNoProgressCount + 1;
    if (errSig !== null && state.lastErrorSignature === errSig) {
      nextSameError = state.consecutiveSameErrorCount + 1;
    } else {
      nextSameError = 0;
    }
  }

  let status: CircuitBreakerStatus = "CLOSED";
  let tripReason: CircuitBreakerTripReason | null = null;
  let tripDetail: string | null = null;

  if (nextNoProgress >= maxNoProgress) {
    status = "TRIPPED";
    tripReason = "NO_PROGRESS_LIMIT";
    tripDetail = `Reached ${nextNoProgress}/${maxNoProgress} consecutive iterations without progress digest change.`;
  } else if (nextSameError >= maxSameError) {
    status = "TRIPPED";
    tripReason = "REPEATED_ERROR_LIMIT";
    tripDetail = `Reached ${nextSameError}/${maxSameError} consecutive identical errors at unchanged progress digest.`;
  } else if (
    (nextNoProgress > 0 && nextNoProgress === maxNoProgress - 1) ||
    (nextSameError > 0 && nextSameError === maxSameError - 1)
  ) {
    status = "HALF_OPEN";
  }

  return {
    status,
    lastProgressDigest: digest,
    seenProgressDigests,
    passedScenarioIds: nextPassed,
    everPassedScenarioIds: nextEverPassed,
    lastErrorSignature: errSig,
    consecutiveNoProgressCount: nextNoProgress,
    consecutiveSameErrorCount: nextSameError,
    tripReason,
    tripDetail,
    totalIterations,
    updatedAt: observation.nowMs,
  };
}

/** Resets a `TRIPPED` breaker to `CLOSED` strictly when `authorityGranted === true`. */
export function resetCircuitBreaker(
  state: CircuitBreakerState,
  input: { readonly authorityGranted: boolean; readonly nowMs: number },
): CircuitBreakerState {
  if (state.status === "TRIPPED" && input.authorityGranted !== true) {
    throw new Error(
      "AUTHORITY_REQUIRED: resetting a TRIPPED circuit breaker requires verified AuthorityPort approval",
    );
  }
  const currentPassed = sortedUnique(state.passedScenarioIds);
  return {
    status: "CLOSED",
    lastProgressDigest: null,
    seenProgressDigests: [],
    seenFailedKeys: [],
    passedScenarioIds: currentPassed,
    everPassedScenarioIds: currentPassed,
    lastErrorSignature: null,
    consecutiveNoProgressCount: 0,
    consecutiveSameErrorCount: 0,
    tripReason: null,
    tripDetail: null,
    totalIterations: state.totalIterations,
    updatedAt: input.nowMs,
  };
}
