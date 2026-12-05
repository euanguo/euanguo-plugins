/**
 * Lightweight line-level unified diff builder for BB's `experimental_Diff` component.
 * Zero external dependencies; handles create, update, and retire proposals cleanly.
 */

export function buildUnifiedDiffPatch(args: {
  readonly filePath: string;
  readonly before: string | null;
  readonly after: string;
}): string {
  const relPath = args.filePath.replace(/^\/+/u, "") || "entry.md";
  const oldLines = args.before !== null ? splitLines(args.before) : [];
  const newLines = splitLines(args.after);

  if (args.before === null) {
    const body = newLines.map((line) => `+${line}`).join("\n");
    return [
      `diff --git a/${relPath} b/${relPath}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${newLines.length} @@`,
      body,
    ].join("\n");
  }

  const ops = computeLineDiffOps(oldLines, newLines);
  const hunkBody = ops
    .map((op) => {
      if (op.kind === "add") return `+${op.line}`;
      if (op.kind === "del") return `-${op.line}`;
      return ` ${op.line}`;
    })
    .join("\n");

  return [
    `diff --git a/${relPath} b/${relPath}`,
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    hunkBody,
  ].join("\n");
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.replace(/\r\n/gu, "\n").split("\n");
}

type DiffOp =
  | { readonly kind: "ctx"; readonly line: string }
  | { readonly kind: "add"; readonly line: string }
  | { readonly kind: "del"; readonly line: string };

function computeLineDiffOps(
  a: readonly string[],
  b: readonly string[],
): DiffOp[] {
  const n = a.length;
  const m = b.length;
  // Guard against quadratic memory on huge documents: fall back to full replace hunk.
  if (n * m > 180_000) {
    return [
      ...a.map((line): DiffOp => ({ kind: "del", line })),
      ...b.map((line): DiffOp => ({ kind: "add", line })),
    ];
  }

  const dp: Uint32Array[] = Array.from(
    { length: n + 1 },
    () => new Uint32Array(m + 1),
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = Math.max(down, right);
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const ai = a[i] ?? "";
    const bj = b[j] ?? "";
    if (ai === bj) {
      ops.push({ kind: "ctx", line: ai });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      ops.push({ kind: "del", line: ai });
      i += 1;
    } else {
      ops.push({ kind: "add", line: bj });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ kind: "del", line: a[i] ?? "" });
    i += 1;
  }
  while (j < m) {
    ops.push({ kind: "add", line: b[j] ?? "" });
    j += 1;
  }
  return ops;
}
