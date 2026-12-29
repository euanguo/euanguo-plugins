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

export function normalizeComparePath(raw: string): string {
  return raw.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

export const MAX_DIFF_PATCH_CHARS = 200_000;

/**
 * Formats structured commit summaries into `commit <sha>` blocks compatible
 * with `parseCommitSummariesFromPatch`, capping safely on block boundaries.
 */
export function formatCommitsAsPatch(
  commits: readonly {
    readonly sha: string;
    readonly subject: string;
    readonly authorDateIso: string;
  }[],
  maxChars: number = MAX_DIFF_PATCH_CHARS,
): { readonly patch: string | null; readonly truncated: boolean } {
  if (commits.length === 0) return { patch: null, truncated: false };
  const blocks: string[] = [];
  let totalLen = 0;
  let truncated = false;
  for (const commit of commits) {
    const block = `commit ${commit.sha}\nDate: ${commit.authorDateIso}\n\n    ${commit.subject}`;
    const sepLen = blocks.length > 0 ? 2 : 0;
    if (totalLen + sepLen + block.length > maxChars) {
      truncated = true;
      break;
    }
    blocks.push(block);
    totalLen += sepLen + block.length;
  }
  return {
    patch: blocks.length > 0 ? blocks.join("\n\n") : null,
    truncated,
  };
}
