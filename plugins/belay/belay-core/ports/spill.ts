export interface SpillWriteResult {
  readonly path: string;
  readonly bytes: number;
  readonly preview: string;
}

/**
 * Overflow spill handle for concise LLM-facing ACI outputs.
 * Implementations write atomically to `<commonGitDir>/belay/spills/` (or equivalent).
 */
export interface SpillPort {
  writeSpill(name: string, content: string): Promise<SpillWriteResult>;
  pruneOldSpills?(maxFiles: number): Promise<number>;
}
