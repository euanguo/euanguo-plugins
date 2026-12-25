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

const NON_TRANSIENT_CODE_RE =
  /^(?:ENOTFOUND|EAI_AGAIN|EINVAL|ERR_TLS_.*|CERT_.*|ERR_CERT_.*|UNABLE_TO_VERIFY_.*)$/i;

const TRANSIENT_MESSAGE_RE =
  /\b(?:ECONNRESET|ECONNREFUSED|EPIPE|ECONNABORTED|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE)\b|socket hang up|other side closed|premature close/i;

const RAW_STRING_DISCONNECT_RE =
  /client connection prematurely closed|aborted|cancelled|canceled/i;

const DISCONNECT_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AbortError",
  "TimeoutError",
  "PluginContextStaleError",
]);

const DISCONNECT_MESSAGE_RE =
  /client connection prematurely closed|this operation was aborted|the operation was aborted|request aborted|host plugin call was cancelled|host is not connected|host plugin worker exited/i;

const DEFAULT_RETRY_DELAYS_MS = [80, 200, 450] as const;
const MAX_CHAIN_DEPTH = 4;
const MAX_CHAIN_NODES = 32;

function createAbortError(signal?: AbortSignal, fallbackMessage = "Operation aborted"): Error {
  if (signal?.aborted && signal.reason !== undefined) {
    if (signal.reason instanceof Error) return signal.reason;
    const err = new Error(String(signal.reason));
    err.name = "AbortError";
    return err;
  }
  const err = new Error(fallbackMessage);
  err.name = "AbortError";
  return err;
}

function collectErrorNodes(root: unknown): readonly unknown[] {
  const nodes: unknown[] = [];
  const seen = new Set<object>();
  const queue: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: root, depth: 0 },
  ];

  while (queue.length > 0 && nodes.length < MAX_CHAIN_NODES) {
    const current = queue.shift();
    if (!current || current.value === undefined || current.value === null) continue;
    if (typeof current.value === "object") {
      if (seen.has(current.value)) continue;
      seen.add(current.value);
    }
    nodes.push(current.value);
    if (typeof current.value !== "object" || current.depth >= MAX_CHAIN_DEPTH) continue;
    const record = current.value as { cause?: unknown; errors?: unknown };
    if (record.cause !== undefined && record.cause !== null) {
      queue.push({ value: record.cause, depth: current.depth + 1 });
    }
    if (Array.isArray(record.errors)) {
      for (const nested of record.errors) {
        if (queue.length + nodes.length >= MAX_CHAIN_NODES) break;
        if (nested !== undefined && nested !== null) {
          queue.push({ value: nested, depth: current.depth + 1 });
        }
      }
    }
  }
  return nodes;
}

function readHttpStatus(value: object): number | null {
  const record = value as { status?: unknown; statusCode?: unknown };
  for (const candidate of [record.status, record.statusCode]) {
    if (
      typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate >= 400 &&
      candidate < 600
    ) {
      return candidate;
    }
  }
  return null;
}

function hasHttpBusinessStatus(nodes: readonly unknown[]): boolean {
  return nodes.some((node) => typeof node === "object" && node !== null && readHttpStatus(node) !== null);
}

export function isCallerDisconnectOrAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted === true) return true;
  const nodes = collectErrorNodes(error);
  if (hasHttpBusinessStatus(nodes)) return false;

  for (const node of nodes) {
    if (typeof node === "string") {
      if (RAW_STRING_DISCONNECT_RE.test(node)) return true;
      continue;
    }
    if (typeof node !== "object" || node === null) continue;
    const record = node as { code?: unknown; name?: unknown; message?: unknown };
    if (record.code === "ABORT_ERR") return true;
    if (typeof record.name === "string" && DISCONNECT_ERROR_NAMES.has(record.name)) {
      return true;
    }
    if (
      typeof record.message === "string" &&
      record.code !== "ECONNABORTED" &&
      record.code !== "ERR_STREAM_PREMATURE_CLOSE" &&
      DISCONNECT_MESSAGE_RE.test(record.message)
    ) {
      return true;
    }
  }
  return false;
}

export function isTransientLoopbackError(error: unknown): boolean {
  const nodes = collectErrorNodes(error);
  if (nodes.length === 0 || hasHttpBusinessStatus(nodes)) return false;

  let sawFetchFailed = false;
  let sawTransientCode = false;
  let sawNonTransientCode = false;

  for (const node of nodes) {
    if (typeof node !== "object" || node === null) continue;
    const record = node as { code?: unknown; name?: unknown; message?: unknown };
    const code = typeof record.code === "string" ? record.code.toUpperCase() : null;
    if (code) {
      if (TRANSIENT_LOOPBACK_CODES.has(code)) {
        sawTransientCode = true;
      } else if (NON_TRANSIENT_CODE_RE.test(code)) {
        sawNonTransientCode = true;
      }
    }
    const isTypeError =
      node instanceof TypeError || record.name === "TypeError";
    const message = typeof record.message === "string" ? record.message.trim() : "";
    if (isTypeError && /^fetch failed$/i.test(message)) {
      sawFetchFailed = true;
    } else if (sawFetchFailed && !code && message && TRANSIENT_MESSAGE_RE.test(message)) {
      sawTransientCode = true;
    }
  }

  if (sawTransientCode) return true;
  return sawFetchFailed && !sawNonTransientCode;
}

function sleepWithSignals(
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

export interface RetryReadOptions {
  readonly delaysMs?: readonly number[];
  readonly maxRetries?: number;
  readonly jitterRatio?: number;
  readonly callerSignal?: AbortSignal;
  readonly disposeSignal?: AbortSignal;
}

/**
 * Retries strictly idempotent SDK reads on transient loopback failures
 * (default 3 retries: 80ms -> 200ms -> 450ms with small jitter).
 * Never wraps mutations or retries 4xx/5xx `experimental_BbHttpError`s.
 */
export async function retryIdempotentSdkRead<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryReadOptions = {},
): Promise<T> {
  const { callerSignal, disposeSignal } = options;
  if (callerSignal?.aborted) throw createAbortError(callerSignal);
  if (disposeSignal?.aborted) throw createAbortError(disposeSignal);

  const delays = options.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxRetries = Math.min(options.maxRetries ?? delays.length, delays.length);
  const jitterRatio = Math.max(0, Math.min(0.3, options.jitterRatio ?? 0.15));

  for (let attempt = 0; ; attempt += 1) {
    if (callerSignal?.aborted) throw createAbortError(callerSignal);
    if (disposeSignal?.aborted) throw createAbortError(disposeSignal);
    try {
      return await fn(attempt);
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
      const base = delays[attempt] ?? 0;
      const jitter = jitterRatio > 0 ? 1 + (Math.random() * 2 - 1) * jitterRatio : 1;
      const delayMs = Math.max(0, Math.round(base * jitter));
      await sleepWithSignals(delayMs, callerSignal, disposeSignal);
    }
  }
}
