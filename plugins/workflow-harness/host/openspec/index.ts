import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { z } from "zod";
import type { openspecOpInputSchema, openspecOpOutputSchema } from "../../lib/host-schemas.ts";
import { resolveRealPathWithAncestor } from "../support/fs-safe.ts";

/** Read-only OpenSpec root resolution and change listing for `catalog.list`. */

export type OpenSpecOpInput = z.infer<typeof openspecOpInputSchema>;
export type OpenSpecOpOutput = z.infer<typeof openspecOpOutputSchema>;

export interface OpenSpecHostContext {
  readonly hostDataDir: string;
  readonly projectKey?: string;
}

interface OpenSpecChangeSummary {
  readonly id: string;
  readonly path: string;
  readonly archived: boolean;
  readonly hasProposal: boolean;
  readonly hasDesign: boolean;
  readonly hasTasks: boolean;
  readonly specFiles: string[];
  readonly tasks: { readonly total: number; readonly completed: number; readonly open: number };
}

const ARCHIVE_ENTRY_RE = /^(\d{4}-\d{2}-\d{2})-(.+)$/u;
const CHECKBOX_RE = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+/gmu;
const MAX_TASK_BYTES = 512 * 1024;
const MAX_SPEC_DEPTH = 4;

const isRealDir = (p: string): boolean => {
  try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; }
};
const isRealFile = (p: string): boolean => {
  try { const s = lstatSync(p); return s.isFile() && !s.isSymbolicLink(); } catch { return false; }
};

function projectKeyForRepo(repoPath: string): string {
  const resolved = resolveRealPathWithAncestor(path.resolve(repoPath));
  const slug = path.basename(resolved).replace(/[^A-Za-z0-9._-]+/gu, "_").replace(/^[._-]+/u, "").slice(0, 40) || "repo";
  return `${slug}_${createHash("sha256").update(resolved).digest("hex").slice(0, 10)}`;
}

function resolveOpenSpecRoot(repoPath: string, hostDataDir: string, explicitKey?: string): string {
  if (repoPath.includes("\u0000") || /[\r\n]/u.test(repoPath)) throw new Error("OPENSPEC_INVALID_REPO_PATH");
  const repoRoot = resolveRealPathWithAncestor(path.resolve(repoPath));
  const projectKey = explicitKey?.trim() || projectKeyForRepo(repoRoot);
  const externalRoot = path.join(path.resolve(hostDataDir), "openspec", projectKey);
  const inRepoRoot = path.join(repoRoot, "openspec");
  const chosen = isRealDir(externalRoot) ? externalRoot : isRealDir(inRepoRoot) ? inRepoRoot : externalRoot;
  let symlinked = false;
  try { symlinked = lstatSync(chosen).isSymbolicLink(); } catch { /* does not exist yet */ }
  if (symlinked) throw new Error(`OPENSPEC_SYMLINK_ROOT: ${chosen}`);
  return chosen;
}

function parseTaskProgress(tasksPath: string): { total: number; completed: number; open: number } {
  if (!isRealFile(tasksPath)) return { total: 0, completed: 0, open: 0 };
  try {
    const raw = readFileSync(tasksPath);
    const text = raw.subarray(0, MAX_TASK_BYTES).toString("utf8");
    let total = 0; let completed = 0;
    for (const match of text.matchAll(CHECKBOX_RE)) {
      total += 1;
      if ((match[1] ?? "").toLowerCase() === "x") completed += 1;
    }
    return { total, completed, open: total - completed };
  } catch { return { total: 0, completed: 0, open: 0 }; }
}

function collectSpecFiles(dir: string, relBase = "", depth = 0, out: string[] = []): string[] {
  if (depth > MAX_SPEC_DEPTH || !isRealDir(dir) || out.length >= 256) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) collectSpecFiles(full, rel, depth + 1, out);
    else if (entry.isFile() && entry.name.endsWith(".md") && out.length < 256) out.push(`specs/${rel}`);
  }
  return out;
}

function summarizeChange(id: string, dirPath: string, archived: boolean): OpenSpecChangeSummary {
  return {
    id, path: dirPath, archived,
    hasProposal: isRealFile(path.join(dirPath, "proposal.md")),
    hasDesign: isRealFile(path.join(dirPath, "design.md")),
    hasTasks: isRealFile(path.join(dirPath, "tasks.md")),
    specFiles: collectSpecFiles(path.join(dirPath, "specs")),
    tasks: parseTaskProgress(path.join(dirPath, "tasks.md")),
  };
}

function listChanges(openspecRoot: string): OpenSpecChangeSummary[] {
  const changesDir = path.join(openspecRoot, "changes");
  if (!isRealDir(changesDir)) return [];
  const results: OpenSpecChangeSummary[] = [];
  for (const entry of readdirSync(changesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name === "archive" || entry.name.startsWith(".")) continue;
    results.push(summarizeChange(entry.name, path.join(changesDir, entry.name), false));
  }
  const archiveDir = path.join(changesDir, "archive");
  if (isRealDir(archiveDir)) {
    for (const entry of readdirSync(archiveDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name.startsWith(".")) continue;
      const m = ARCHIVE_ENTRY_RE.exec(entry.name);
      results.push(summarizeChange(m?.[2] ?? entry.name, path.join(archiveDir, entry.name), true));
    }
  }
  return results.slice(0, 256);
}

export async function executeOpenSpecOp(input: OpenSpecOpInput, context: OpenSpecHostContext): Promise<OpenSpecOpOutput> {
  const openspecRoot = resolveOpenSpecRoot(input.repoPath, context.hostDataDir, context.projectKey);
  return { ok: true, op: "list", archivedPath: null, openspecRoot, changes: listChanges(openspecRoot) };
}
