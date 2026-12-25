export const TOON_CONCISE_BUDGET_BYTES = 1_536;

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export function sanitizeToonCell(value: unknown, maxLen = 64): string {
  if (value === null || value === undefined) return "-";
  const raw = String(value).replace(/[\r\n]+/g, " ").replace(/\|/g, "/").trim();
  if (!raw) return "-";
  if (raw.length <= maxLen) return raw;
  return `${raw.slice(0, Math.max(1, maxLen - 3))}...`;
}

export function formatKvHeader(
  entries: ReadonlyArray<readonly [string, string | number | boolean | null | undefined]>,
): string[] {
  const lines: string[] = [];
  for (const [key, value] of entries) {
    if (value === null || value === undefined || value === "") continue;
    lines.push(`${key}: ${String(value).replace(/[\r\n]+/g, " ")}`);
  }
  return lines;
}

export function formatToonTable(
  label: string,
  columns: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  options?: { readonly maxCellLen?: number },
): string {
  const header = `${label}[${rows.length}]{${columns.join(",")}}:`;
  if (rows.length === 0) return `${header} (none)`;
  const maxCellLen = options?.maxCellLen ?? 64;
  const body = rows.map(
    (row) => `  ${row.map((cell) => sanitizeToonCell(cell, maxCellLen)).join(" | ")}`,
  );
  return [header, ...body].join("\n");
}

export function formatPlainError(
  code: string,
  message: string,
  hint: string,
): {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly isError: true;
} {
  return {
    content: [{ type: "text", text: `Error (${code}): ${message}\nHint: ${hint}` }],
    isError: true,
  };
}

export function okTextResult(text: string): {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly isError: false;
} {
  return {
    content: [{ type: "text", text }],
    isError: false,
  };
}
