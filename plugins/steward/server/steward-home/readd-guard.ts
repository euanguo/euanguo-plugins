import {
  extractCoreTerms,
  type ForgottenFactEntry,
  normalizeMemoryLine,
  stripReaddedMemoryLines,
} from "../../lib/domain/memory.ts";

const MAX_FORGOTTEN_PER_STEWARD = 200;

export interface MemoryReaddGuardPersistence {
  readonly load: (stewardId: string) => readonly ForgottenFactEntry[];
  readonly save: (stewardId: string, entries: readonly ForgottenFactEntry[]) => void;
}

/**
 * Tracks recently forgotten memory lines per steward so `thread.idle` strips
 * lines silently re-added by the model unless the owner explicitly re-stated
 * their core terms without negation intent. Optionally backed by SQLite.
 */
export class MemoryReaddGuard {
  private readonly entries = new Map<string, ForgottenFactEntry[]>();
  private readonly now: () => number;
  private readonly persistence?: MemoryReaddGuardPersistence;

  constructor(
    now: () => number = () => Date.now(),
    persistence?: MemoryReaddGuardPersistence,
  ) {
    this.now = now;
    this.persistence = persistence;
  }

  private ensureLoaded(stewardId: string): ForgottenFactEntry[] {
    const existing = this.entries.get(stewardId);
    if (existing) return existing;
    const loaded = this.persistence ? [...this.persistence.load(stewardId)] : [];
    this.entries.set(stewardId, loaded);
    return loaded;
  }

  hydrate(stewardId: string, entries: readonly ForgottenFactEntry[]): void {
    const copy = entries.slice(-MAX_FORGOTTEN_PER_STEWARD);
    this.entries.set(stewardId, copy);
  }

  recordForgotten(stewardId: string, lines: readonly string[]): number {
    if (lines.length === 0) return 0;
    const list = this.ensureLoaded(stewardId);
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
    if (added > 0) {
      this.persistence?.save(stewardId, list);
    }
    return added;
  }

  list(stewardId: string): readonly ForgottenFactEntry[] {
    return this.ensureLoaded(stewardId);
  }

  filterContent(
    stewardId: string,
    content: string,
    latestUserText?: string | null,
  ): { readonly content: string; readonly strippedLines: string[] } {
    const forgotten = this.ensureLoaded(stewardId);
    if (forgotten.length === 0) {
      return { content, strippedLines: [] };
    }
    return stripReaddedMemoryLines(content, forgotten, latestUserText);
  }

  clear(stewardId: string): void {
    this.entries.delete(stewardId);
  }
}
