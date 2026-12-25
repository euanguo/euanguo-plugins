import type { BbPluginApi } from "@get-bb/plugin-sdk";

export const WARN_WINDOW_MS = 60_000;

export const TRANSIENT_LOOPBACK_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ECONNABORTED",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

const NON_TRANSIENT_NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EINVAL",
]);

const RAW_STRING_DISCONNECT_PATTERN =
  /client connection prematurely closed|aborted|cancelled|canceled/i;
const ERROR_MESSAGE_DISCONNECT_PATTERN =
  /client connection prematurely closed|this operation was aborted|the operation was aborted|request aborted|host plugin call was cancelled|premature close/i;
const DISCONNECT_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AbortError",
  "TimeoutError",
  "PluginContextStaleError",
]);
const MAX_CAUSE_DEPTH = 4;
const MAX_CHAIN_NODES = 32;
const MAX_WARN_KEYS = 200;
export const DEFAULT_CATALOG_CONCURRENCY = 4;

export function makeAbortError(message = "Operation aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isNonTransientNetworkCode(code: string): boolean {
  return (
    NON_TRANSIENT_NETWORK_CODES.has(code) ||
    code.startsWith("ERR_TLS_") ||
    code.startsWith("CERT_") ||
    code.startsWith("UNABLE_TO_VERIFY_")
  );
}

function walkErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<object>();
  const queue: Array<{ value: unknown; depth: number }> = [
    { value: error, depth: 0 },
  ];
  while (queue.length > 0 && chain.length < MAX_CHAIN_NODES) {
    const item = queue.shift();
    if (!item || item.value === undefined || item.value === null) continue;
    const { value, depth } = item;
    if (typeof value === "object") {
      if (seen.has(value)) continue;
      seen.add(value);
    }
    chain.push(value);
    if (typeof value !== "object" || depth >= MAX_CAUSE_DEPTH) continue;
    const obj = value as { cause?: unknown; errors?: unknown };
    if (obj.cause !== undefined && obj.cause !== null) {
      queue.push({ value: obj.cause, depth: depth + 1 });
    }
    if (Array.isArray(obj.errors)) {
      for (const nested of obj.errors) {
        if (queue.length + chain.length >= MAX_CHAIN_NODES) break;
        if (nested !== undefined && nested !== null) {
          queue.push({ value: nested, depth: depth + 1 });
        }
      }
    }
  }
  return chain;
}

function hasHttpBusinessStatusInChain(chain: readonly unknown[]): boolean {
  for (const entry of chain) {
    if (typeof entry !== "object" || entry === null) continue;
    if (readHttpStatus(entry as Record<string, unknown>) !== null) {
      return true;
    }
  }
  return false;
}

function readHttpStatus(obj: Record<string, unknown>): number | null {
  for (const key of ["status", "statusCode"] as const) {
    const value = obj[key];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 400 &&
      value < 600
    ) {
      return value;
    }
  }
  return null;
}

export function isCallerDisconnectOrAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted === true) return true;
  const chain = walkErrorChain(error);
  if (hasHttpBusinessStatusInChain(chain)) return false;
  for (const entry of chain) {
    if (typeof entry === "string") {
      if (RAW_STRING_DISCONNECT_PATTERN.test(entry)) return true;
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const code = typeof obj.code === "string" ? obj.code : null;
    if (code === "ABORT_ERR") return true;
    const name = typeof obj.name === "string" ? obj.name : null;
    if (name !== null && DISCONNECT_ERROR_NAMES.has(name)) {
      return true;
    }
    const message = typeof obj.message === "string" ? obj.message : null;
    if (
      message !== null &&
      code !== "ECONNABORTED" &&
      ERROR_MESSAGE_DISCONNECT_PATTERN.test(message)
    ) {
      return true;
    }
  }
  return false;
}

export function isTransientLoopbackError(error: unknown): boolean {
  const chain = walkErrorChain(error);
  if (hasHttpBusinessStatusInChain(chain)) return false;

  let hasFetchFailedTypeError = false;
  let hasNonTransientNetworkCode = false;
  for (const entry of chain) {
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const code = typeof obj.code === "string" ? obj.code : null;
    if (code !== null) {
      if (TRANSIENT_LOOPBACK_CODES.has(code)) return true;
      if (isNonTransientNetworkCode(code)) hasNonTransientNetworkCode = true;
    }
    const name =
      entry instanceof TypeError
        ? "TypeError"
        : typeof obj.name === "string"
          ? obj.name
          : null;
    const message = typeof obj.message === "string" ? obj.message : "";
    if (name === "TypeError" && /^fetch failed$/i.test(message.trim())) {
      hasFetchFailedTypeError = true;
    }
  }
  if (!hasFetchFailedTypeError) return false;
  return !hasNonTransientNetworkCode;
}

export function errorSignature(error: unknown): string {
  for (const entry of walkErrorChain(error)) {
    if (typeof entry === "object" && entry !== null) {
      const code = (entry as { code?: unknown }).code;
      if (typeof code === "string" && code.length > 0) return code;
    }
  }
  if (error instanceof Error) {
    return `${error.name}:${error.message}`.slice(0, 120);
  }
  return String(error).slice(0, 120);
}

export interface RateLimitedLogger {
  warn(signature: string, message: string): void;
}

export function createRateLimitedWarn(
  log: Partial<Pick<BbPluginApi["log"], "warn" | "debug">>,
  windowMs = WARN_WINDOW_MS,
  now: () => number = () => Date.now(),
): RateLimitedLogger {
  const lastWarnAt = new Map<string, number>();
  return {
    warn(signature: string, message: string): void {
      const current = now();
      const previous = lastWarnAt.get(signature);
      if (previous !== undefined && current - previous < windowMs) {
        log.debug?.(message);
        return;
      }
      if (lastWarnAt.size > 100) {
        for (const [key, at] of lastWarnAt) {
          if (current - at >= windowMs) lastWarnAt.delete(key);
        }
      }
      while (lastWarnAt.size >= MAX_WARN_KEYS) {
        const oldestKey = lastWarnAt.keys().next().value;
        if (oldestKey === undefined) break;
        lastWarnAt.delete(oldestKey);
      }
      lastWarnAt.delete(signature);
      lastWarnAt.set(signature, current);
      log.warn?.(message);
    },
  };
}

function abortReasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return makeAbortError(
    typeof reason === "string" && reason.length > 0
      ? reason
      : "Operation aborted",
  );
}

function sleepWithSignals(
  delayMs: number,
  callerSignal?: AbortSignal,
  disposeSignal?: AbortSignal,
): Promise<void> {
  if (callerSignal?.aborted) return Promise.reject(abortReasonOf(callerSignal));
  if (disposeSignal?.aborted) {
    return Promise.reject(abortReasonOf(disposeSignal));
  }
  if (delayMs <= 0) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const signals: AbortSignal[] = [];
    if (callerSignal) signals.push(callerSignal);
    if (disposeSignal && disposeSignal !== callerSignal) {
      signals.push(disposeSignal);
    }

    const cleanup = () => {
      clearTimeout(timer);
      for (const sig of signals) {
        sig.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      cleanup();
      const active = callerSignal?.aborted
        ? callerSignal
        : disposeSignal?.aborted
          ? disposeSignal
          : undefined;
      reject(active ? abortReasonOf(active) : makeAbortError());
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();

    for (const sig of signals) {
      sig.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReasonOf(signal));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortReasonOf(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export interface RetryOptions {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly jitterRatio?: number;
  readonly callerSignal?: AbortSignal;
  readonly disposeSignal?: AbortSignal;
}

export async function allSettledWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) return [];
  const results = new Array<PromiseSettledResult<R>>(items.length);
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;

  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      try {
        results[idx] = {
          status: "fulfilled",
          value: await worker(items[idx]!, idx),
        };
      } catch (reason) {
        results[idx] = {
          status: "rejected",
          reason,
        };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

export async function retryIdempotentSdkRead<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 50);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 150);
  const jitterRatio = Math.max(0, Math.min(0.5, options.jitterRatio ?? 0.15));
  const { callerSignal, disposeSignal } = options;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (callerSignal?.aborted) throw abortReasonOf(callerSignal);
    if (disposeSignal?.aborted) throw abortReasonOf(disposeSignal);
    try {
      return await fn();
    } catch (error) {
      if (
        isCallerDisconnectOrAbortError(error, callerSignal) ||
        disposeSignal?.aborted === true
      ) {
        throw error;
      }
      if (attempt >= maxRetries || !isTransientLoopbackError(error)) {
        throw error;
      }
      const rawDelay = Math.min(maxDelayMs, baseDelayMs * 3 ** attempt);
      const jitter =
        jitterRatio > 0 ? 1 + (Math.random() * 2 - 1) * jitterRatio : 1;
      const delayMs = Math.max(0, Math.round(rawDelay * jitter));
      await sleepWithSignals(delayMs, callerSignal, disposeSignal);
    }
  }
  throw new Error("retryIdempotentSdkRead exhausted unexpectedly");
}
