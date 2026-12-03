import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { evaluateCommandApproval } from "../../lib/domain/autonomy-policy.ts";
import {
  type BriefingDraft,
  type SourceCursorState,
  type SourcePreflightResult,
  type SourceSyncResult,
  type SyncableSource,
  clipText,
  resolveHomePath,
} from "./types.ts";

const execFileAsync = promisify(execFile);

export function splitCommandArgs(rawCommand: string): string[] {
  const cleaned = rawCommand.trim().replace(/^(?:cmd|json):/iu, "").trim();
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (!ch) continue;
    if (ch === "\\" && quote !== "'") {
      const next = cleaned[i + 1];
      if (next) {
        current += next;
        i += 1;
        continue;
      }
    }
    if ((ch === "'" || ch === '"') && quote === null) {
      quote = ch;
      continue;
    }
    if (ch === quote) {
      quote = null;
      continue;
    }
    if (quote === null && /\s/u.test(ch)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new Error("Unterminated quote in CLI source command.");
  }
  if (current) args.push(current);
  return args;
}

function validateSafeCliCommand(target: string): {
  bin: string;
  args: string[];
} {
  const stripped = target.trim().replace(/^(?:cmd|json):/iu, "").trim();
  if (!stripped) {
    throw new Error("CLI command target cannot be empty.");
  }
  const approval = evaluateCommandApproval({ command: stripped });
  if (approval.verdict === "deny") {
    throw new Error(`Command rejected by safety guard (${approval.reason}).`);
  }
  if (/[`$|;&><]/u.test(stripped)) {
    // Allow quotes inside -e snippets? No: block shell pipelines & redirects outside safe flags unless explicit script file.
    const args = splitCommandArgs(stripped);
    if (args.length < 2 || args[1] !== "-e") {
      throw new Error(
        "Shell operators (|, ;, &, >, <, $, `) are not permitted in CLI source commands; point directly to an executable or script.",
      );
    }
    const [bin, ...rest] = args;
    if (!bin) throw new Error("Empty CLI binary.");
    return { bin, args: rest };
  }

  const args = splitCommandArgs(stripped);
  const [bin, ...rest] = args;
  if (!bin) throw new Error("Empty CLI binary.");
  return { bin, args: rest };
}

export async function preflightMcpCli(
  target: string,
): Promise<SourcePreflightResult> {
  try {
    const { bin, args } = validateSafeCliCommand(target);
    const resolvedArgs = args.map((a) =>
      a.startsWith("~/") ? resolveHomePath(a) : a,
    );
    const firstArg = resolvedArgs[0];
    if (
      firstArg &&
      firstArg !== "-e" &&
      (firstArg.includes("/") || firstArg.endsWith(".mjs") || firstArg.endsWith(".js") || firstArg.endsWith(".py")) &&
      !existsSync(firstArg)
    ) {
      return {
        status: "failed",
        message: `Referenced script file not found: ${firstArg}`,
      };
    }

    const { stdout } = await execFileAsync(bin, resolvedArgs, {
      timeout: 8_000,
      maxBuffer: 256 * 1024,
    });
    return {
      status: "passed",
      message: `CLI probe exited 0 (${clipText(stdout || bin, 80)})`,
    };
  } catch (err) {
    return {
      status: "failed",
      message: `CLI preflight failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

interface RawCliBriefItem {
  readonly id?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly horizon?: BriefingDraft["horizon"];
  readonly url?: string | null;
  readonly draftReply?: string | null;
}

function normalizeHorizon(h: unknown): BriefingDraft["horizon"] {
  if (h === "now" || h === "next" || h === "later" || h === "nice_to_know") {
    return h;
  }
  return "next";
}

function coerceCliOutputToBriefings(
  source: SyncableSource,
  stdout: string,
  prevCursor: string | null,
): { items: BriefingDraft[]; nextCursor: string } {
  const trimmed = stdout.trim();
  const hash = createHash("sha256").update(trimmed).digest("hex").slice(0, 16);
  if (!trimmed || hash === prevCursor) {
    return { items: [], nextCursor: hash };
  }

  let rawObjects: RawCliBriefItem[] = [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as
        | RawCliBriefItem[]
        | { items?: RawCliBriefItem[] }
        | RawCliBriefItem;
      if (Array.isArray(parsed)) {
        rawObjects = parsed;
      } else if ("items" in parsed && Array.isArray(parsed.items)) {
        rawObjects = parsed.items;
      } else {
        rawObjects = [parsed as RawCliBriefItem];
      }
    } catch {
      rawObjects = [];
    }
  } else if (trimmed.includes("\n{")) {
    for (const line of trimmed.split(/\r?\n/u)) {
      if (!line.trim().startsWith("{")) continue;
      try {
        rawObjects.push(JSON.parse(line) as RawCliBriefItem);
      } catch {
        // Ignore non-JSON lines
      }
    }
  }

  if (rawObjects.length > 0) {
    const items: BriefingDraft[] = rawObjects
      .slice(0, 20)
      .filter((item) => item.title || item.summary)
      .map((item, idx) => {
        const keyPart =
          item.id ||
          createHash("sha256")
            .update(`${item.title ?? ""}:${idx}`)
            .digest("hex")
            .slice(0, 12);
        return {
          dedupeKey: `cli:${source.id}:${keyPart}`,
          horizon: normalizeHorizon(item.horizon),
          title: clipText(item.title || source.name, 120),
          summary: clipText(item.summary || item.title || "", 320),
          sourceUrl: item.url ?? null,
          draftReply: item.draftReply ?? null,
          actions: [{ label: "Done", kind: "mark_done", payload: keyPart }],
        };
      });
    return { items, nextCursor: hash };
  }

  return {
    items: [
      {
        dedupeKey: `cli:${source.id}:${hash}`,
        horizon: "next",
        title: `${source.name} output`,
        summary: clipText(trimmed, 360),
        actions: [{ label: "Done", kind: "mark_done", payload: hash }],
      },
    ],
    nextCursor: hash,
  };
}

export async function syncMcpCli(
  source: SyncableSource,
  cursor: SourceCursorState,
): Promise<SourceSyncResult> {
  const { bin, args } = validateSafeCliCommand(source.target);
  const resolvedArgs = args.map((a) =>
    a.startsWith("~/") ? resolveHomePath(a) : a,
  );
  const { stdout } = await execFileAsync(bin, resolvedArgs, {
    timeout: 10_000,
    maxBuffer: 256 * 1024,
  });
  const { items, nextCursor } = coerceCliOutputToBriefings(
    source,
    stdout,
    cursor.cursor,
  );
  return {
    items,
    cursor: nextCursor,
    seen: cursor.seen,
  };
}
