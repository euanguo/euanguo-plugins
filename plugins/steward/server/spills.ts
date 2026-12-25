import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { utf8Bytes } from "./toon.ts";

export const DEFAULT_SPILL_THRESHOLD_BYTES = 4_096;
export const DEFAULT_MAX_SPILL_FILES = 40;

export interface SpillStoreOptions {
  readonly resolveDir: () => string;
  readonly thresholdBytes?: number;
  readonly maxFiles?: number;
  readonly now?: () => number;
}

export interface SpillWriteResult {
  readonly spilled: boolean;
  readonly text: string;
  readonly path?: string;
  readonly bytes: number;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function safeSegment(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "output";
}

export function createSpillStore(options: SpillStoreOptions) {
  const thresholdBytes = options.thresholdBytes ?? DEFAULT_SPILL_THRESHOLD_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_SPILL_FILES;
  const now = options.now ?? (() => Date.now());
  let seq = 0;

  const pruneSpills = (dir: string): number => {
    let entries: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
    try {
      entries = readdirSync(dir)
        .filter((name) => name.endsWith(".txt") && !name.includes(".tmp-"))
        .map((name) => {
          const fullPath = path.join(dir, name);
          return { name, fullPath, mtimeMs: statSync(fullPath).mtimeMs };
        })
        .sort((a, b) => {
          if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
          return a.name.localeCompare(b.name);
        });
    } catch {
      return 0;
    }

    let removed = 0;
    while (entries.length > maxFiles) {
      const oldest = entries.shift();
      if (!oldest) break;
      try {
        unlinkSync(oldest.fullPath);
        removed += 1;
      } catch {
        // Ignore race when another call already pruned the file.
      }
    }
    return removed;
  };

  const writeSpill = (toolName: string, fullText: string): { path: string; bytes: number } => {
    const dir = options.resolveDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    seq += 1;
    const ts = String(now()).padStart(15, "0");
    const seqTag = String(seq).padStart(4, "0");
    const nonce = randomBytes(4).toString("hex");
    const fileName = `${ts}-${seqTag}-${safeSegment(toolName)}-${nonce}.txt`;
    const finalPath = path.join(dir, fileName);
    const tmpPath = `${finalPath}.tmp-${process.pid}-${nonce}`;
    const bytes = utf8Bytes(fullText);

    writeFileSync(tmpPath, fullText, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, finalPath);
    pruneSpills(dir);
    return { path: finalPath, bytes };
  };

  const maybeSpill = (
    toolName: string,
    fullText: string,
    summaryLines: readonly string[],
  ): SpillWriteResult => {
    const bytes = utf8Bytes(fullText);
    if (bytes <= thresholdBytes) {
      return { spilled: false, text: fullText, bytes };
    }
    const written = writeSpill(toolName, fullText);
    const summary = summaryLines.filter((line) => line.trim().length > 0).slice(0, 3);
    const text = [
      ...summary,
      `full_payload: ${written.path} (${formatByteSize(written.bytes)}) — inspect selectively with read_file(StartLine, EndLine)`,
    ].join("\n");
    return { spilled: true, text, path: written.path, bytes: written.bytes };
  };

  return {
    thresholdBytes,
    maxFiles,
    writeSpill,
    maybeSpill,
    pruneSpills,
  };
}

export type SpillStore = ReturnType<typeof createSpillStore>;
