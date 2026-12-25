const MAX_ERROR_TRAVERSAL_DEPTH = 4;
const MAX_ERROR_TRAVERSAL_NODES = 32;

const TRANSIENT_LOOPBACK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ECONNABORTED",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

const NON_TRANSIENT_CODE_RE =
  /^(?:ENOTFOUND|EAI_AGAIN|EINVAL|ERR_TLS_.*|CERT_.*|ERR_CERT_.*)$/i;

const TRANSIENT_MESSAGE_RE =
  /\b(?:ECONNRESET|ECONNREFUSED|EPIPE|ECONNABORTED|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE)\b|socket hang up|other side closed|premature close/i;

const BENIGN_STRING_RE =
  /client connection prematurely closed|aborted|cancelled|canceled/i;

const BENIGN_ERROR_NAMES = new Set([
  "AbortError",
  "TimeoutError",
  "PluginContextStaleError",
]);

const BENIGN_ERROR_MESSAGE_RE =
  /client connection prematurely closed|host plugin call was cancelled|host is not connected|host plugin worker exited|this operation was aborted|premature close/i;

const DEFAULT_RETRY_DELAYS_MS = [50, 150] as const;

function readHttpStatus(node: unknown): number | null {
  if (!node || typeof node !== "object") return null;
  const record = node as { status?: unknown; statusCode?: unknown };
  if (typeof record.status === "number" && Number.isFinite(record.status)) {
    return record.status;
  }
  if (typeof record.statusCode === "number" && Number.isFinite(record.statusCode)) {
    return record.statusCode;
  }
  return null;
}

function isFetchFailedTypeError(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const record = node as { name?: unknown; message?: unknown };
  return (
    record.name === "TypeError" &&
    typeof record.message === "string" &&
    /^fetch failed$/i.test(record.message.trim())
  );
}

function collectErrorGraphNodes(root: unknown): readonly object[] {
  if (!root || typeof root !== "object") return [];
  const visited = new Set<object>();
  const nodes: object[] = [];
  const queue: Array<{ readonly node: object; readonly depth: number }> = [
    { node: root, depth: 0 },
  ];

  while (queue.length > 0 && nodes.length < MAX_ERROR_TRAVERSAL_NODES) {
    const current = queue.shift();
    if (!current || visited.has(current.node)) continue;
    visited.add(current.node);
    nodes.push(current.node);

    if (current.depth >= MAX_ERROR_TRAVERSAL_DEPTH) continue;
    const record = current.node as { cause?: unknown; errors?: unknown };
    if (record.cause && typeof record.cause === "object") {
      queue.push({ node: record.cause, depth: current.depth + 1 });
    }
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) {
        if (item && typeof item === "object") {
          queue.push({ node: item, depth: current.depth + 1 });
        }
      }
    }
  }
  return nodes;
}

/**
 * Detects transient local HTTP loopback/socket failures (including dual-stack
 * `AggregateError.errors[]` and nested `.cause` chains up to depth 4 / 32 nodes).
 * HTTP 4xx/5xx statuses, explicit non-transient DNS/TLS/argument codes, and genuine
 * programming exceptions always return `false`.
 */
export function isTransientLoopbackError(error: unknown): boolean {
  const nodes = collectErrorGraphNodes(error);
  if (nodes.length === 0) return false;

  let sawFetchFailed = false;
  let matchedTransient = false;
  let matchedNonTransient = false;

  for (const node of nodes) {
    const status = readHttpStatus(node);
    if (status !== null && status >= 400 && status <= 599) {
      return false;
    }
    if (isFetchFailedTypeError(node)) {
      sawFetchFailed = true;
    }
    const record = node as { code?: unknown; message?: unknown };
    if (typeof record.code === "string") {
      const upper = record.code.toUpperCase();
      if (TRANSIENT_LOOPBACK_CODES.has(upper)) {
        matchedTransient = true;
      } else if (NON_TRANSIENT_CODE_RE.test(upper)) {
        matchedNonTransient = true;
      }
    } else if (
      sawFetchFailed &&
      typeof record.message === "string" &&
      TRANSIENT_MESSAGE_RE.test(record.message)
    ) {
      matchedTransient = true;
    }
  }

  if (matchedTransient) return true;
  return sawFetchFailed && !matchedNonTransient;
}

/**
 * Strictly classifies expected HTTP client disconnects, request aborts, stale plugin
 * contexts, and host worker exits (excluding transient loopback retry exhaustion).
 */
export function isExpectedDisconnectOrAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted === true) return true;

  if (typeof error === "string") {
    return BENIGN_STRING_RE.test(error);
  }

  const nodes = collectErrorGraphNodes(error);
  for (const node of nodes) {
    const record = node as { name?: unknown; message?: unknown };
    if (typeof record.name === "string" && BENIGN_ERROR_NAMES.has(record.name)) {
      return true;
    }
    if (typeof record.message === "string" && BENIGN_ERROR_MESSAGE_RE.test(record.message)) {
      return true;
    }
  }

  return false;
}

/**
 * Classifies expected HTTP client disconnects, request aborts, stale plugin contexts,
 * host worker exits, and transient loopback resets. Does NOT match real application bugs.
 */
export function isBenignDisconnectOrAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  return isExpectedDisconnectOrAbortError(error, signal) || isTransientLoopbackError(error);
}

/**
 * Creates a FIFO-bounded per-key warning rate limiter (defaults: 60s window, 200 max keys).
 */
export function createRateLimitedWarn(windowMs = 60_000, maxKeys = 200) {
  const lastEmittedAt = new Map<string, number>();
  return (key: string, emit: () => void): boolean => {
    const now = Date.now();
    const prev = lastEmittedAt.get(key);
    if (prev !== undefined && now - prev < windowMs) return false;
    lastEmittedAt.delete(key);
    lastEmittedAt.set(key, now);
    while (lastEmittedAt.size > maxKeys) {
      const oldest = lastEmittedAt.keys().next().value;
      if (oldest === undefined) break;
      lastEmittedAt.delete(oldest);
    }
    emit();
    return true;
  };
}

export function createAbortError(signal?: AbortSignal): Error {
  if (signal?.aborted && signal.reason !== undefined) {
    return signal.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error(String(signal.reason)), { name: "AbortError" });
  }
  const err = new Error("This operation was aborted.");
  err.name = "AbortError";
  return err;
}

function waitWithSignals(
  delayMs: number,
  callerSignal?: AbortSignal,
  disposeSignal?: AbortSignal,
): Promise<void> {
  if (callerSignal?.aborted) return Promise.reject(createAbortError(callerSignal));
  if (disposeSignal?.aborted) return Promise.reject(createAbortError(disposeSignal));
  if (delayMs <= 0) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
      disposeSignal?.removeEventListener("abort", onDisposeAbort);
    };
    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError(callerSignal));
    };
    const onDisposeAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError(disposeSignal));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }, delayMs);
    timer.unref?.();
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    disposeSignal?.addEventListener("abort", onDisposeAbort, { once: true });
  });
}

export interface RetryIdempotentOptions {
  callerSignal?: AbortSignal;
  disposeSignal?: AbortSignal;
  delaysMs?: readonly number[];
  maxRetries?: number;
}

/**
 * Retries an idempotent SDK read only on transient loopback failures while neither
 * `callerSignal` nor `disposeSignal` is aborted. Defaults to 2 retries (`50ms -> 150ms`).
 */
export async function retryIdempotentSdkRead<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryIdempotentOptions = {},
): Promise<T> {
  if (opts.callerSignal?.aborted) {
    throw createAbortError(opts.callerSignal);
  }
  if (opts.disposeSignal?.aborted) {
    throw createAbortError(opts.disposeSignal);
  }

  const delays = opts.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxRetries = Math.min(opts.maxRetries ?? delays.length, delays.length);

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (
        attempt >= maxRetries ||
        !isTransientLoopbackError(error) ||
        opts.callerSignal?.aborted ||
        opts.disposeSignal?.aborted
      ) {
        throw error;
      }
      await waitWithSignals(delays[attempt] ?? 0, opts.callerSignal, opts.disposeSignal);
    }
  }
}

/**
 * Lets a single RPC caller detach immediately when its own `AbortSignal` fires without
 * cancelling the underlying shared single-flight promise for other concurrent callers.
 */
export function raceWithCallerSignal<T>(
  sharedPromise: Promise<T>,
  callerSignal?: AbortSignal,
): Promise<T> {
  if (!callerSignal) return sharedPromise;
  if (callerSignal.aborted) {
    return Promise.reject(createAbortError(callerSignal));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError(callerSignal));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    sharedPromise.then(
      (value) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
