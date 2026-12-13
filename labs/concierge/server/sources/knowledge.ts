import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type BriefingDraft,
  type SourceCursorState,
  type SourcePreflightResult,
  type SourceSyncResult,
  type SyncableSource,
  clipText,
  resolveHomePath,
} from "./types.ts";

const SKIP_DIRS = new Set([".git", ".obsidian", "node_modules", "dist"]);

function walkMarkdownFiles(
  root: string,
  dir: string,
  depth: number,
  out: string[],
): void {
  if (depth > 4 || out.length >= 200) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= 200) break;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walkMarkdownFiles(root, join(dir, entry.name), depth + 1, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(join(dir, entry.name));
    }
  }
}

function parseFrontmatterAndTasks(md: string): {
  title: string | null;
  openTasks: string[];
  excerpt: string;
} {
  let body = md;
  let title: string | null = null;
  if (md.startsWith("---\n") || md.startsWith("---\r\n")) {
    const end = md.indexOf("\n---", 4);
    if (end !== -1) {
      const fm = md.slice(4, end);
      const tMatch = fm.match(/^title:\s*["']?([^\r\n"']+)/imu);
      if (tMatch?.[1]) title = tMatch[1].trim();
      body = md.slice(end + 4).trim();
    }
  }
  const heading = body.match(/^#\s+(.+)$/mu)?.[1]?.trim();
  if (!title && heading) title = heading;

  const openTasks = Array.from(body.matchAll(/^[-*]\s+\[\s\]\s+(.+)$/gmu))
    .map((m) => (m[1] ?? "").trim())
    .filter(Boolean);

  return {
    title,
    openTasks,
    excerpt: clipText(body.replace(/^#+\s*/gmu, ""), 220),
  };
}

export function preflightLocalVault(target: string): SourcePreflightResult {
  const dir = resolveHomePath(target);
  if (!existsSync(dir)) {
    return { status: "failed", message: `Directory not found: ${dir}` };
  }
  if (!statSync(dir).isDirectory()) {
    return { status: "failed", message: `Path is not a directory: ${dir}` };
  }
  const files: string[] = [];
  walkMarkdownFiles(dir, dir, 0, files);
  return {
    status: "passed",
    message: `Vault readable (${files.length} Markdown note(s) indexed).`,
  };
}

export function syncLocalVault(
  source: SyncableSource,
  _cursor: SourceCursorState,
  nowMs = Date.now(),
): SourceSyncResult {
  const dir = resolveHomePath(source.target);
  if (!existsSync(dir)) {
    throw new Error(`Local vault not found: ${dir}`);
  }
  const files: string[] = [];
  walkMarkdownFiles(dir, dir, 0, files);

  const items: BriefingDraft[] = [];
  const ranked = files
    .map((filePath) => ({
      filePath,
      mtimeMs: statSync(filePath).mtimeMs,
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of ranked.slice(0, 25)) {
    const content = readFileSync(file.filePath, "utf8");
    const relPath = relative(dir, file.filePath);
    const parsed = parseFrontmatterAndTasks(content);
    const hasOpenTasks = parsed.openTasks.length > 0;
    const isRecent = nowMs - file.mtimeMs <= 7 * 86_400_000;
    if (!hasOpenTasks && !isRecent) continue;

    const hash = createHash("sha256")
      .update(`${relPath}:${parsed.openTasks.join("|")}`)
      .digest("hex")
      .slice(0, 12);
    const taskPreview = hasOpenTasks
      ? `Open tasks (${parsed.openTasks.length}): ${parsed.openTasks.slice(0, 3).join("; ")}`
      : parsed.excerpt;

    items.push({
      dedupeKey: `vault:${source.id}:${hash}`,
      horizon: hasOpenTasks ? "next" : "later",
      title: clipText(parsed.title || relPath, 120),
      summary: `${relPath} — ${clipText(taskPreview, 240)}`,
      actions: [{ label: "Done", kind: "mark_done", payload: relPath }],
    });
    if (items.length >= 15) break;
  }

  return {
    items,
    auditNote: `Scanned ${files.length} Markdown file(s) read-only.`,
  };
}

function notionToken(): string | null {
  return (
    process.env.NOTION_TOKEN?.trim() ||
    process.env.CONCIERGE_NOTION_TOKEN?.trim() ||
    null
  );
}

export async function preflightNotion(
  target: string,
): Promise<SourcePreflightResult> {
  if (!target.trim()) {
    return { status: "failed", message: "Notion target query or DB id is empty." };
  }
  const token = notionToken();
  if (!token) {
    return {
      status: "failed",
      message: "Missing NOTION_TOKEN (or CONCIERGE_NOTION_TOKEN) env var.",
    };
  }
  try {
    const res = await fetch("https://api.notion.com/v1/users/me", {
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": "2022-06-28",
      },
      signal: AbortSignal.timeout(6_000),
    });
    return res.ok
      ? { status: "passed", message: "Notion read-only integration verified." }
      : { status: "failed", message: `Notion auth returned HTTP ${res.status}` };
  } catch (err) {
    return {
      status: "failed",
      message: `Notion probe error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function extractNotionTitle(page: Record<string, unknown>): string {
  const props = page.properties as Record<string, Record<string, unknown>> | undefined;
  if (props) {
    for (const prop of Object.values(props)) {
      if (prop.type === "title" && Array.isArray(prop.title)) {
        const joined = prop.title
          .map((t) => (t as { plain_text?: string }).plain_text ?? "")
          .join("")
          .trim();
        if (joined) return joined;
      }
    }
  }
  return "Untitled Notion Page";
}

export async function syncNotion(
  source: SyncableSource,
  _cursor: SourceCursorState,
): Promise<SourceSyncResult> {
  const token = notionToken();
  if (!token) {
    throw new Error("Missing NOTION_TOKEN or CONCIERGE_NOTION_TOKEN env var.");
  }

  const trimmed = source.target.trim();
  const dbMatch = trimmed.match(/^(?:notion:db:|db:)?([0-9a-f-]{32,36})$/iu);
  const endpoint = dbMatch?.[1]
    ? `https://api.notion.com/v1/databases/${dbMatch[1]}/query`
    : "https://api.notion.com/v1/search";
  const queryText = trimmed
    .replace(/^notion:(?:search:)?/iu, "")
    .trim();
  const body = dbMatch?.[1]
    ? { page_size: 12 }
    : {
        ...(queryText && queryText !== "search" ? { query: queryText } : {}),
        page_size: 12,
        sort: { direction: "descending", timestamp: "last_edited_time" },
      };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Notion query failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    results?: Array<Record<string, unknown>>;
  };

  const items: BriefingDraft[] = [];
  for (const row of data.results ?? []) {
    const id = String(row.id ?? "");
    if (!id) continue;
    const title = extractNotionTitle(row);
    const url = typeof row.url === "string" ? row.url : null;
    const edited =
      typeof row.last_edited_time === "string"
        ? new Date(row.last_edited_time).toLocaleString()
        : "";
    items.push({
      dedupeKey: `notion:${source.id}:${id}`,
      horizon: "next",
      title: `[Notion] ${clipText(title, 110)}`,
      summary: edited ? `Last edited ${edited}` : "Notion page",
      sourceUrl: url,
      actions: [
        ...(url ? [{ label: "Open Notion", kind: "open_url" as const, payload: url }] : []),
        { label: "Done", kind: "mark_done" as const, payload: id },
      ],
    });
  }

  return { items };
}
