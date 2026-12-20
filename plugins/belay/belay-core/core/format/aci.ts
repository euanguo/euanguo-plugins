import type { SpillPort } from "../../ports/index.ts";

export type AciFormat = "concise" | "detailed";

export const DEFAULT_CONCISE_LIMIT = 1500;
export const DEFAULT_DETAILED_SPILL_LIMIT = 4000;
const MAX_ERROR_HINT_CHARS = 320;

const PEM_PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu;
const PEM_PRIVATE_KEY_UNCLOSED_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/gu;
const SEAT_TOKEN_ASSIGN_RE =
  /\b(BELAY_SEAT_TOKEN(?:_FILE)?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;"']+)/giu;
const BEARER_TOKEN_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu;
const SK_API_KEY_RE = /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/gu;
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu;

/** Masks common secrets (PEM private keys, Bearer tokens, API keys, seat token env vars). */
export function redactSecrets(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_BLOCK_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(PEM_PRIVATE_KEY_UNCLOSED_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(SEAT_TOKEN_ASSIGN_RE, "$1[REDACTED]")
    .replace(BEARER_TOKEN_RE, "$1[REDACTED]")
    .replace(SK_API_KEY_RE, "[REDACTED_API_KEY]")
    .replace(GITHUB_TOKEN_RE, "[REDACTED_TOKEN]");
}

export type AciScalar = string | number | boolean | null | undefined;

export interface FormatAciOutputInput {
  readonly text: string;
  readonly format?: AciFormat;
  readonly spillName: string;
  readonly spillPort?: SpillPort;
  readonly conciseLimit?: number;
  readonly detailedSpillLimit?: number;
}

function escapeToonCell(value: AciScalar): string {
  if (value === null || value === undefined) {
    return "-";
  }
  const singleLine = String(value).replace(/\r?\n/gu, " ").trim();
  if (singleLine.includes(",") || singleLine.includes('"')) {
    return `"${singleLine.replaceAll('"', '""')}"`;
  }
  return singleLine;
}

/** Formats key-value pairs as compact `key: value` lines (skipping `undefined`). */
export function formatKv(entries: ReadonlyArray<readonly [string, AciScalar]>): string {
  const lines: string[] = [];
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    const rendered = value === null ? "none" : String(value).replace(/\r?\n/gu, " ").trim();
    lines.push(`${key}: ${rendered}`);
  }
  return lines.join("\n");
}

/** Formats tabular rows using compact TOON syntax: `<name>[N]{col1,col2}:`. */
export function formatToonTable(
  name: string,
  columns: readonly string[],
  rows: readonly (readonly AciScalar[])[],
): string {
  const header = `${name}[${rows.length}]{${columns.join(",")}}:`;
  if (rows.length === 0) {
    return header;
  }
  const body = rows.map((row) => `  ${row.map(escapeToonCell).join(",")}`);
  return [header, ...body].join("\n");
}

function extractSummaryLines(text: string, maxLines: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    out.push(trimmed);
    if (out.length >= maxLines) break;
  }
  return out;
}

function fitWithLimit(
  headerLines: readonly string[],
  tailLines: readonly string[],
  limit: number,
): string {
  const tail = tailLines.join("\n");
  if (headerLines.length === 0) {
    return tail.length <= limit ? tail : tail.slice(0, Math.max(0, limit));
  }
  const combined = [...headerLines, ...tailLines].join("\n");
  if (combined.length <= limit) {
    return combined;
  }
  const firstHeader = headerLines[0] ?? "";
  const budget = limit - tail.length - 1;
  if (budget <= 4) {
    return tail.length <= limit ? tail : tail.slice(0, Math.max(0, limit));
  }
  const clippedHeader =
    firstHeader.length <= budget
      ? firstHeader
      : `${firstHeader.slice(0, Math.max(0, budget - 3))}...`;
  return `${clippedHeader}\n${tail}`;
}

/**
 * Enforces compact LLM-facing output budgets.
 * - `concise`: keeps text <= `conciseLimit` (default 1,500 chars); overflows spill via `SpillPort`.
 * - `detailed`: keeps text inline up to `detailedSpillLimit` (default 4,000 chars); overflows spill via `SpillPort`.
 */
export async function formatAciOutput(input: FormatAciOutputInput): Promise<string> {
  const format: AciFormat = input.format ?? "concise";
  const conciseLimit = input.conciseLimit ?? DEFAULT_CONCISE_LIMIT;
  const detailedSpillLimit = input.detailedSpillLimit ?? DEFAULT_DETAILED_SPILL_LIMIT;
  const limit = format === "concise" ? conciseLimit : detailedSpillLimit;

  if (input.text.length <= limit) {
    return input.text;
  }

  const headerLines = extractSummaryLines(redactSecrets(input.text), 2);
  if (input.spillPort !== undefined) {
    const spilled = await input.spillPort.writeSpill(input.spillName, input.text);
    const tailLines = [
      `truncated: true (chars=${input.text.length}, bytes=${spilled.bytes})`,
      `spill: ${spilled.path}`,
      "hint: read spill file to inspect full output",
    ];
    return fitWithLimit(
      headerLines,
      tailLines,
      format === "concise" ? conciseLimit : Math.max(detailedSpillLimit, 512),
    );
  }

  const tailLines = [
    `truncated: true (chars=${input.text.length}, spill=unavailable)`,
    "hint: narrow filter or supply a SpillPort",
  ];
  return fitWithLimit(headerLines, tailLines, limit);
}

function toSingleLineHint(raw: string): string {
  const single = redactSecrets(raw).replace(/\s+/gu, " ").trim();
  if (single.length <= MAX_ERROR_HINT_CHARS) {
    return single;
  }
  return `${single.slice(0, MAX_ERROR_HINT_CHARS - 3)}...`;
}

/** Formats any thrown value as a concise 2-line ACI error (`error: <CODE>\nhint: <message>`). */
export function formatAciError(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const maybeIssues = (err as { issues?: unknown }).issues;
    if (Array.isArray(maybeIssues) && maybeIssues.length > 0) {
      const summary = maybeIssues
        .map((issue) => {
          if (typeof issue !== "object" || issue === null) return String(issue);
          const item = issue as { path?: unknown; message?: unknown };
          const p =
            Array.isArray(item.path) && item.path.length > 0 ? item.path.join(".") : "(root)";
          const msg = typeof item.message === "string" ? item.message : "invalid";
          return `${p}: ${msg}`;
        })
        .join("; ");
      return `error: INVALID_INPUT\nhint: ${toSingleLineHint(summary)}`;
    }
    const maybeCode = (err as { code?: unknown }).code;
    const maybeMsg = (err as { message?: unknown }).message;
    if (
      typeof maybeCode === "string" &&
      maybeCode.trim().length > 0 &&
      typeof maybeMsg === "string"
    ) {
      return `error: ${maybeCode.trim()}\nhint: ${toSingleLineHint(maybeMsg)}`;
    }
  }
  if (err instanceof Error) {
    const prefixed = /^([A-Z][A-Z0-9_]+):\s*(.+)$/su.exec(err.message);
    if (prefixed?.[1] !== undefined && prefixed[2] !== undefined) {
      return `error: ${prefixed[1]}\nhint: ${toSingleLineHint(prefixed[2])}`;
    }
    return `error: INTERNAL_ERROR\nhint: ${toSingleLineHint(err.message)}`;
  }
  return `error: INTERNAL_ERROR\nhint: ${toSingleLineHint(String(err))}`;
}
