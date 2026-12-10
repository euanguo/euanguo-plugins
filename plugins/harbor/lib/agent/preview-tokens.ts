/**
 * Bounded single-use preview token store for two-step destructive tools.
 *
 * Step 1 (acknowledged=false) runs a real survey and issues an expiring token;
 * Step 2 (acknowledged=true) consumes that token so confirmation acts on the
 * inspected state instead of re-surveying or executing blind.
 */

export const DEFAULT_PREVIEW_TOKEN_TTL_MS = 5 * 60_000;
const MAX_PREVIEW_TOKENS = 64;

interface PreviewTokenEntry<T> {
  readonly payload: T;
  readonly expiresAt: number;
}

export interface PreviewTokenStore<T> {
  issue(payload: T, ttlMs?: number, now?: number): { readonly token: string; readonly expiresAt: number };
  consume(token: string, now?: number): T | null;
  peek(token: string, now?: number): T | null;
}

export function createPreviewTokenStore<T>(
  defaultTtlMs: number = DEFAULT_PREVIEW_TOKEN_TTL_MS,
): PreviewTokenStore<T> {
  const entries = new Map<string, PreviewTokenEntry<T>>();

  const prune = (now: number): void => {
    for (const [token, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(token);
    }
    while (entries.size >= MAX_PREVIEW_TOKENS) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    issue(payload, ttlMs = defaultTtlMs, now = Date.now()) {
      prune(now);
      const token = `ptok_${globalThis.crypto.randomUUID()}`;
      const expiresAt = now + Math.max(1_000, ttlMs);
      entries.set(token, { payload, expiresAt });
      return { token, expiresAt };
    },

    consume(token, now = Date.now()) {
      const trimmed = token.trim();
      if (trimmed.length === 0) return null;
      const entry = entries.get(trimmed);
      if (entry === undefined) return null;
      entries.delete(trimmed);
      return entry.expiresAt > now ? entry.payload : null;
    },

    peek(token, now = Date.now()) {
      const trimmed = token.trim();
      if (trimmed.length === 0) return null;
      const entry = entries.get(trimmed);
      if (entry === undefined) return null;
      if (entry.expiresAt <= now) {
        entries.delete(trimmed);
        return null;
      }
      return entry.payload;
    },
  };
}
