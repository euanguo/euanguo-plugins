import {
  extractCoreTerms,
  type ForgottenFactEntry,
  normalizeMemoryLine,
  stripReaddedMemoryLines,
} from "../../lib/domain/memory.ts";

const MAX_FORGOTTEN_PER_STEWARD = 200;

/**
 * Tracks recently forgotten memory lines per steward so `thread.idle` strips
 * lines silently re-added by the model unless the owner explicitly re-stated
 * their core terms in the latest message.
 */
export class MemoryReaddGuard {
  private readonly entries = new Map<string, ForgottenFactEntry[]>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  recordForgotten(stewardId: string, lines: readonly string[]): number {
    if (lines.length === 0) return 0;
    const list = this.entries.get(stewardId) ?? [];
    const seen = new Set(list.map((entry) => entry.normalized));
    let added = 0;

    for (const rawLine of lines) {
      const normalized = normalizeMemoryLine(rawLine);
      if (!normalized || seen.has(normalized)) continue;
      const coreTerms = extractCoreTerms(rawLine);
      list.push({
        normalized,
        coreTerms,
        forgottenAt: this.now(),
      });
      seen.add(normalized);
      added += 1;
    }

    while (list.length > MAX_FORGOTTEN_PER_STEWARD) {
      list.shift();
    }
    this.entries.set(stewardId, list);
    return added;
  }

  list(stewardId: string): readonly ForgottenFactEntry[] {
    return this.entries.get(stewardId) ?? [];
  }

  filterContent(
    stewardId: string,
    content: string,
    latestUserText?: string | null,
  ): { readonly content: string; readonly strippedLines: string[] } {
    const forgotten = this.entries.get(stewardId);
    if (!forgotten || forgotten.length === 0) {
      return { content, strippedLines: [] };
    }
    return stripReaddedMemoryLines(content, forgotten, latestUserText);
  }

  clear(stewardId: string): void {
    this.entries.delete(stewardId);
  }
}
