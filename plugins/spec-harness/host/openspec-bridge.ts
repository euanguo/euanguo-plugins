import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { OpenSpecChangeInfo } from "../lib/schemas.ts";

const execFileAsync = promisify(execFile);

export async function probeOpenSpecCli(cwd: string): Promise<boolean> {
  try {
    await execFileAsync("openspec", ["--version"], {
      cwd,
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

export function resolveOpenSpecRoot(
  cwd: string,
  explicitRoot?: string | null,
): string | null {
  if (explicitRoot?.trim()) {
    const candidate = path.isAbsolute(explicitRoot)
      ? explicitRoot
      : path.resolve(cwd, explicitRoot);
    if (existsSync(candidate)) return candidate;
  }
  const local = path.join(cwd, "openspec");
  if (existsSync(local) && statSync(local).isDirectory()) {
    return local;
  }
  return null;
}

function parseProposalTitle(proposalPath: string, fallback: string): string {
  if (!existsSync(proposalPath)) return fallback;
  try {
    const content = readFileSync(proposalPath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = /^#\s+(.+)$/.exec(line.trim());
      if (m?.[1]?.trim()) return m[1].trim();
    }
  } catch {
    // Ignore read error
  }
  return fallback;
}

function parseTasksMarkdown(tasksPath: string): {
  readonly total: number;
  readonly completed: number;
  readonly items: string[];
} {
  if (!existsSync(tasksPath)) {
    return { total: 0, completed: 0, items: [] };
  }
  try {
    const content = readFileSync(tasksPath, "utf8");
    const items: string[] = [];
    let total = 0;
    let completed = 0;
    for (const line of content.split(/\r?\n/)) {
      const m = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
      if (!m) continue;
      total += 1;
      const done = (m[1] ?? "").toLowerCase() === "x";
      if (done) completed += 1;
      const label = m[2]?.trim();
      if (label) items.push(label);
    }
    return { total, completed, items };
  } catch {
    return { total: 0, completed: 0, items: [] };
  }
}

export function listOpenSpecChangesLocal(
  cwd: string,
  explicitRoot?: string | null,
): {
  readonly openspecRoot: string | null;
  readonly changes: OpenSpecChangeInfo[];
} {
  const openspecRoot = resolveOpenSpecRoot(cwd, explicitRoot);
  if (!openspecRoot) {
    return { openspecRoot: null, changes: [] };
  }
  const changesDir = path.join(openspecRoot, "changes");
  if (!existsSync(changesDir) || !statSync(changesDir).isDirectory()) {
    return { openspecRoot, changes: [] };
  }

  const entries = readdirSync(changesDir, { withFileTypes: true });
  const changes: OpenSpecChangeInfo[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "archive" || entry.name.startsWith(".")) continue;
    const changePath = path.join(changesDir, entry.name);
    const proposalPath = path.join(changePath, "proposal.md");
    const designPath = path.join(changePath, "design.md");
    const specsPath = path.join(changePath, "specs");
    const tasksPath = path.join(changePath, "tasks.md");

    const tasks = parseTasksMarkdown(tasksPath);
    changes.push({
      id: entry.name,
      title: parseProposalTitle(proposalPath, entry.name),
      path: changePath,
      source: "local",
      hasProposal: existsSync(proposalPath),
      hasDesign: existsSync(designPath),
      hasSpecs: existsSync(specsPath),
      hasTasks: existsSync(tasksPath),
      tasksTotal: tasks.total,
      tasksCompleted: tasks.completed,
      taskItems: tasks.items,
    });
  }

  changes.sort((a, b) => a.id.localeCompare(b.id));
  return { openspecRoot, changes };
}

/**
 * Discovers both local `openspec/changes/` entries and external OpenSpec Store changes
 * (when the `openspec` CLI is installed and returns JSON changes from configured stores).
 */
export async function listOpenSpecChangesUnified(
  cwd: string,
  explicitRoot?: string | null,
): Promise<{
  readonly openspecRoot: string | null;
  readonly changes: OpenSpecChangeInfo[];
}> {
  const local = listOpenSpecChangesLocal(cwd, explicitRoot);
  const byId = new Map<string, OpenSpecChangeInfo>(
    local.changes.map((c) => [c.id, c]),
  );

  const cliOk = await probeOpenSpecCli(cwd);
  if (cliOk) {
    try {
      const { stdout } = await execFileAsync("openspec", ["list", "--json"], {
        cwd,
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed: unknown = JSON.parse(String(stdout));
      const rawItems = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { changes?: unknown }).changes)
          ? (parsed as { changes: unknown[] }).changes
          : [];
      for (const item of rawItems) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = String(rec.name ?? rec.id ?? "").trim();
        if (!id || byId.has(id)) continue;
        const completed = Number(rec.completedTasks ?? 0);
        const total = Number(rec.totalTasks ?? 0);
        byId.set(id, {
          id,
          title: String(rec.title ?? id),
          path: String(rec.path ?? `openspec-store://${id}`),
          source: "store",
          hasProposal: true,
          hasDesign: true,
          hasSpecs: true,
          hasTasks: total > 0,
          tasksTotal: Number.isFinite(total) ? Math.max(0, total) : 0,
          tasksCompleted: Number.isFinite(completed) ? Math.max(0, completed) : 0,
          taskItems: [],
        });
      }
    } catch {
      // Fall back silently to local scan when CLI output is unavailable or non-JSON
    }
  }

  const changes = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    openspecRoot: local.openspecRoot,
    changes,
  };
}

export async function runOpenSpecValidate(
  cwd: string,
  changeId: string,
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
}> {
  const cliOk = await probeOpenSpecCli(cwd);
  if (!cliOk) {
    // Structural local fallback when openspec CLI binary is not installed on host.
    const listed = listOpenSpecChangesLocal(cwd);
    const found = listed.changes.find((c) => c.id === changeId);
    if (!found) {
      return {
        passed: false,
        exitCode: 1,
        output: `openspec CLI not found and local change "${changeId}" does not exist under openspec/changes/.`,
      };
    }
    const missing: string[] = [];
    if (!found.hasProposal) missing.push("proposal.md");
    if (!found.hasTasks) missing.push("tasks.md");
    if (missing.length > 0) {
      return {
        passed: false,
        exitCode: 1,
        output: `Structural validation failed (openspec CLI unavailable): missing ${missing.join(", ")} in ${found.path}.`,
      };
    }
    return {
      passed: true,
      exitCode: 0,
      output: `Structural OpenSpec validation passed for "${changeId}" (install openspec CLI for full strict schema validation).`,
    };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["validate", changeId, "--strict"],
      {
        cwd,
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || "openspec validate --strict passed.",
    };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      passed: false,
      exitCode: typeof e.code === "number" ? e.code : 1,
      output: `${e.stdout ? String(e.stdout) : ""}\n${e.stderr ? String(e.stderr) : e.message ?? ""}`.trim(),
    };
  }
}

export async function runOpenSpecArchive(
  cwd: string,
  changeId: string,
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
}> {
  const cliOk = await probeOpenSpecCli(cwd);
  if (!cliOk) {
    return {
      passed: false,
      exitCode: 127,
      output:
        "openspec CLI binary is required to run `openspec archive`. Install `@fission-ai/openspec` on the host.",
    };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["archive", changeId, "--yes"],
      {
        cwd,
        timeout: 90_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || `openspec archive ${changeId} succeeded.`,
    };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      passed: false,
      exitCode: typeof e.code === "number" ? e.code : 1,
      output: `${e.stdout ? String(e.stdout) : ""}\n${e.stderr ? String(e.stderr) : e.message ?? ""}`.trim(),
    };
  }
}
