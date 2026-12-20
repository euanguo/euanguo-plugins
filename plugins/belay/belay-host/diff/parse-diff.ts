import parseDiff from "parse-diff";
export interface LineWindow {
  readonly start: number;
  readonly end: number;
}
import { normalizeRepoRelPath } from "../support/scope.ts";

interface NormalizedDiffChange {
  readonly type: "normal" | "add" | "del";
  readonly ln?: number;
  readonly ln1?: number;
  readonly ln2?: number;
  readonly content: string;
}

interface NormalizedDiffChunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly changes: readonly NormalizedDiffChange[];
}

export interface NormalizedDiffFile {
  readonly from: string | null;
  readonly to: string | null;
  readonly renamed: boolean;
  readonly isNew: boolean;
  readonly isDeleted: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly chunks: readonly NormalizedDiffChunk[];
}

const NO_NEWLINE_MARKER_RE = /^\\ No newline at end of file$/u;
const RENAME_FROM_RE = /^rename from (.+)$/u;
const RENAME_TO_RE = /^rename to (.+)$/u;
const DIFF_HEADER_RE = /^diff --git /u;

function stripDiffPathQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function normalizeDiffPath(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = stripDiffPathQuotes(raw);
  if (cleaned === "/dev/null" || cleaned.length === 0) return null;
  const normalized = normalizeRepoRelPath(cleaned);
  return normalized.length > 0 ? normalized : null;
}

function splitIntoDiffSections(lfDiff: string): string[] {
  const lines = lfDiff.split("\n");
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (DIFF_HEADER_RE.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) {
    sections.push(current.join("\n"));
  }
  return sections;
}

function extractRenameHeaders(section: string): { from: string | null; to: string | null } {
  let from: string | null = null;
  let to: string | null = null;
  for (const line of section.split("\n")) {
    if (line.startsWith("@@ ")) break;
    const fromMatch = RENAME_FROM_RE.exec(line);
    if (fromMatch?.[1] !== undefined) {
      from = normalizeDiffPath(fromMatch[1]);
      continue;
    }
    const toMatch = RENAME_TO_RE.exec(line);
    if (toMatch?.[1] !== undefined) {
      to = normalizeDiffPath(toMatch[1]);
    }
  }
  return { from, to };
}

function mapParsedFile(
  file: parseDiff.File,
  rename: { from: string | null; to: string | null },
): NormalizedDiffFile {
  const from = rename.from ?? normalizeDiffPath(file.from);
  const to = rename.to ?? normalizeDiffPath(file.to);
  const renamed = rename.from !== null && rename.to !== null;
  const isNew = file.new === true || (file.from === "/dev/null" && to !== null);
  const isDeleted = file.deleted === true || (file.to === "/dev/null" && from !== null);
  const chunks: NormalizedDiffChunk[] = file.chunks.map((chunk) => ({
    oldStart: chunk.oldStart,
    oldLines: chunk.oldLines,
    newStart: chunk.newStart,
    newLines: chunk.newLines,
    changes: chunk.changes.map((ch) => {
      if (ch.type === "normal") {
        return { type: "normal", ln1: ch.ln1, ln2: ch.ln2, content: ch.content };
      }
      if (ch.type === "add") {
        return { type: "add", ln: ch.ln, content: ch.content };
      }
      return { type: "del", ln: ch.ln, content: ch.content };
    }),
  }));
  return {
    from,
    to,
    renamed,
    isNew,
    isDeleted,
    additions: file.additions,
    deletions: file.deletions,
    chunks,
  };
}

/**
 * Wraps `parse-diff` with CRLF normalization, `\ No newline at end of file`
 * stripping (prevents duplicate/shifted change entries), and explicit
 * `rename from` / `rename to` header parsing.
 */
export function parseDiffNormalized(rawDiff: string): NormalizedDiffFile[] {
  if (rawDiff.trim().length === 0) {
    return [];
  }
  const lfDiff = rawDiff
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .filter((line) => !NO_NEWLINE_MARKER_RE.test(line))
    .join("\n");

  const hasGitHeaders = /^diff --git /mu.test(lfDiff);
  if (!hasGitHeaders) {
    return parseDiff(lfDiff).map((file) => mapParsedFile(file, { from: null, to: null }));
  }

  const out: NormalizedDiffFile[] = [];
  for (const section of splitIntoDiffSections(lfDiff)) {
    if (!DIFF_HEADER_RE.test(section)) continue;
    const rename = extractRenameHeaders(section);
    const parsed = parseDiff(section);
    if (parsed.length === 0) continue;
    for (const file of parsed) {
      out.push(mapParsedFile(file, rename));
    }
  }
  return out;
}

function mergeWindows(windows: LineWindow[]): LineWindow[] {
  if (windows.length <= 1) return windows;
  const sorted = [...windows].sort((a, b) => a.start - b.start || a.end - b.end);
  const first = sorted[0];
  if (first === undefined) return [];
  const merged: LineWindow[] = [first];
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    const prev = merged[merged.length - 1];
    if (next === undefined || prev === undefined) continue;
    if (next.start <= prev.end + 1) {
      merged[merged.length - 1] = { start: prev.start, end: Math.max(prev.end, next.end) };
    } else {
      merged.push(next);
    }
  }
  return merged;
}

/**
 * Builds 1-based changed hunk windows expanded ±1 line covering BOTH added lines
 * and deleted-line anchor positions in the new file (so deleting a log statement
 * inside `catch (e) { log(e); }` -> `catch (e) {}` overlaps the catch span).
 */
export function buildChangedWindows(file: NormalizedDiffFile): LineWindow[] {
  const raw: LineWindow[] = [];
  for (const chunk of file.chunks) {
    let newLine = Math.max(1, chunk.newStart);
    for (const change of chunk.changes) {
      if (change.type === "normal") {
        newLine = (change.ln2 ?? newLine) + 1;
        continue;
      }
      if (change.type === "add") {
        const ln = change.ln ?? newLine;
        raw.push({ start: Math.max(1, ln - 1), end: ln + 1 });
        newLine = ln + 1;
        continue;
      }
      const anchor = Math.max(1, newLine);
      raw.push({ start: Math.max(1, anchor - 1), end: anchor + 1 });
    }
  }
  return mergeWindows(raw);
}
