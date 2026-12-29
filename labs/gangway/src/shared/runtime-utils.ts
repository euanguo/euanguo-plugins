import { createHash } from "node:crypto";

/** Compute lowercase SHA-256 hex digest for a Buffer, Uint8Array, or UTF-8 string. */
export function sha256Hex(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Delay for `ms` milliseconds while rejecting immediately if `signal` aborts.
 * Callers may supply `createAbortError` to throw a domain-specific error type.
 */
export function delayWithAbort(
  ms: number,
  signal?: AbortSignal,
  createAbortError?: () => Error,
): Promise<void> {
  const makeAbortError = () => {
    if (createAbortError) return createAbortError();
    const err = new Error("Operation aborted.");
    err.name = "AbortError";
    return err;
  };
  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
