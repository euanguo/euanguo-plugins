import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import { ensureDirectory, writeFileAtomic } from "../support/fs-safe.ts";
import {
  assertWithinRoot,
  changePathFor,
  normalizeChangeRelativePath,
  type OpenSpecRoot,
} from "./paths.ts";

/**
 * Change-directory CRUD for one resolved OpenSpec root.
 *
 * Reads are bounded (bytes, file count, depth) so a hostile change directory
 * cannot turn an RPC into an unbounded allocation; writes are atomic
 * (sibling temp file + rename) and refuse a symlinked leaf, so a crash can
 * never leave a half-written `tasks.md` behind.
 */

export const MAX_CHANGE_FILE_BYTES = 512 * 1024;
export const MAX_SPEC_READ_BYTES = 256 * 1024;
export const MAX_SPEC_READ_FILES = 64;
export const MAX_SPEC_DEPTH = 4;

export interface OpenSpecTaskProgress {
  readonly total: number;
  readonly completed: number;
  readonly open: number;
}

export interface OpenSpecChangeSummary {
  readonly id: string;
  readonly path: string;
  readonly archived: boolean;
  readonly hasProposal: boolean;
  readonly hasDesign: boolean;
  readonly hasTasks: boolean;
  readonly specFiles: readonly string[];
  readonly tasks: OpenSpecTaskProgress;
}

export interface OpenSpecChangeFiles {
  readonly proposal: string | null;
  readonly design: string | null;
  readonly tasks: string | null;
  readonly specs: Readonly<Record<string, string>>;
}

export interface ReadChangeResult {
  readonly changeId: string;
  readonly changePath: string;
  readonly exists: boolean;
  readonly files: OpenSpecChangeFiles;
  readonly truncated: boolean;
}

export interface CreateChangeInput {
  readonly root: OpenSpecRoot;
  readonly changeId: string;
  readonly title?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly overwrite?: boolean;
}

export interface CreateChangeResult {
  readonly changePath: string;
  readonly created: boolean;
  readonly written: readonly string[];
}

export interface UpdateFileInput {
  readonly root: OpenSpecRoot;
  readonly changeId: string;
  readonly relativePath: string;
  readonly content: string;
}

export interface UpdateFileResult {
  readonly filePath: string;
  readonly relativePath: string;
  readonly bytesWritten: number;
  readonly created: boolean;
}

const CHECKBOX_PATTERN = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+/gmu;
const EMPTY_FILES: OpenSpecChangeFiles = { proposal: null, design: null, tasks: null, specs: {} };

interface ReadBudget {
  remainingBytes: number;
  remainingFiles: number;
  truncated: boolean;
}

function isRealDirectory(targetPath: string): boolean {
  try {
    const stats = lstatSync(targetPath);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealFile(targetPath: string): boolean {
  try {
    const stats = lstatSync(targetPath);
    return stats.isFile() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Count `- [ ]` / `- [x]` boxes; `open` is what a delivery gate still blocks on. */
export function parseTaskProgress(text: string | null): OpenSpecTaskProgress {
  if (text === null) return { total: 0, completed: 0, open: 0 };
  let total = 0;
  let completed = 0;
  for (const match of text.matchAll(CHECKBOX_PATTERN)) {
    total += 1;
    if ((match[1] ?? "").toLowerCase() === "x") completed += 1;
  }
  return { total, completed, open: total - completed };
}

function readBounded(absPath: string, budget: ReadBudget): string | null {
  if (budget.remainingBytes <= 0 || budget.remainingFiles <= 0) {
    budget.truncated = true;
    return null;
  }
  try {
    const stats = lstatSync(absPath);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    if (stats.size > MAX_CHANGE_FILE_BYTES || stats.size > budget.remainingBytes) {
      budget.truncated = true;
      return null;
    }
    const content = readFileSync(absPath, "utf8");
    budget.remainingBytes -= content.length;
    budget.remainingFiles -= 1;
    return content;
  } catch {
    return null;
  }
}

function collectSpecFiles(
  rootDir: string,
  baseDir: string,
  currentDir: string,
  out: Record<string, string>,
  budget: ReadBudget,
  depth: number,
): void {
  if (depth > MAX_SPEC_DEPTH) return;
  if (!isRealDirectory(currentDir)) return;
  assertWithinRoot(rootDir, currentDir, "specs");
  let entries: Dirent[];
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectSpecFiles(rootDir, baseDir, absolute, out, budget, depth + 1);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const relative = path.relative(baseDir, absolute).split(path.sep).join("/");
    const content = readBounded(absolute, budget);
    if (content !== null) out[relative] = content;
  }
}

/** Ids of change directories under `changes/`, excluding `archive/`. */
export function listChanges(root: OpenSpecRoot): readonly OpenSpecChangeSummary[] {
  if (!isRealDirectory(root.changesDir)) return [];
  assertWithinRoot(root.openspecRoot, root.changesDir, "changes");
  const summaries: OpenSpecChangeSummary[] = [];
  for (const entry of readdirSync(root.changesDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "archive") continue;
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const changePath = path.join(root.changesDir, entry.name);
    const specsDir = path.join(changePath, "specs");
    const collected: Record<string, string> = {};
    const budget: ReadBudget = { remainingBytes: MAX_SPEC_READ_BYTES, remainingFiles: 16, truncated: false };
    if (isRealDirectory(specsDir)) {
      collectSpecFiles(root.openspecRoot, specsDir, specsDir, collected, budget, 0);
    }
    const tasksPath = path.join(changePath, "tasks.md");
    const tasksText = isRealFile(tasksPath)
      ? readBounded(tasksPath, { remainingBytes: MAX_CHANGE_FILE_BYTES, remainingFiles: 1, truncated: false })
      : null;
    summaries.push({
      id: entry.name,
      path: changePath,
      archived: false,
      hasProposal: isRealFile(path.join(changePath, "proposal.md")),
      hasDesign: isRealFile(path.join(changePath, "design.md")),
      hasTasks: isRealFile(tasksPath),
      specFiles: Object.keys(collected).sort((left, right) => left.localeCompare(right)),
      tasks: parseTaskProgress(tasksText),
    });
  }
  return summaries.sort((left, right) => left.id.localeCompare(right.id));
}

/** Read `proposal.md`, `design.md`, `tasks.md`, and every `specs/**` markdown file. */
export function readChange(input: { readonly root: OpenSpecRoot; readonly changeId: string }): ReadChangeResult {
  const changePath = changePathFor(input.root, input.changeId);
  if (!isRealDirectory(changePath)) {
    return { changeId: input.changeId, changePath, exists: false, files: EMPTY_FILES, truncated: false };
  }
  const budget: ReadBudget = {
    remainingBytes: MAX_SPEC_READ_BYTES,
    remainingFiles: MAX_SPEC_READ_FILES,
    truncated: false,
  };
  const specs: Record<string, string> = {};
  const specsDir = path.join(changePath, "specs");
  if (existsSync(specsDir)) {
    // A symlinked `specs/` is rejected outright, never silently skipped.
    assertWithinRoot(input.root.openspecRoot, specsDir, "specs");
    collectSpecFiles(input.root.openspecRoot, specsDir, specsDir, specs, budget, 0);
  }
  return {
    changeId: input.changeId,
    changePath,
    exists: true,
    truncated: budget.truncated,
    files: {
      proposal: readBounded(path.join(changePath, "proposal.md"), budget),
      design: readBounded(path.join(changePath, "design.md"), budget),
      tasks: readBounded(path.join(changePath, "tasks.md"), budget),
      specs,
    },
  };
}

function defaultProposal(changeId: string, title: string): string {
  return [
    `# ${title}`,
    "",
    "## Why",
    "",
    `The change \`${changeId}\` must be delivered with a host-verified proof.`,
    "",
    "## What Changes",
    "",
    "- (fill in the concrete edits, each one inside the declared scope)",
    "",
    "## Impact",
    "",
    "- Affected capabilities: (fill in)",
    "",
  ].join("\n");
}

function defaultTasks(): string {
  return [
    "# Tasks",
    "",
    "- [ ] Implement the change inside the declared scope",
    "- [ ] Run the project fast gates",
    "",
  ].join("\n");
}

function writeChangeFile(root: OpenSpecRoot, changePath: string, relativePath: string, content: string): string {
  const safeRelative = normalizeChangeRelativePath(relativePath);
  if (Buffer.byteLength(content, "utf8") > MAX_CHANGE_FILE_BYTES) {
    throw new Error(`OPENSPEC_FILE_TOO_LARGE: ${safeRelative} exceeds ${MAX_CHANGE_FILE_BYTES} bytes`);
  }
  const filePath = assertWithinRoot(root.openspecRoot, path.join(changePath, safeRelative), safeRelative);
  ensureDirectory(path.dirname(filePath));
  writeFileAtomic(filePath, content, 0o644);
  return safeRelative;
}

/** Create one change directory with the required artifacts already in place. */
export function createChange(input: CreateChangeInput): CreateChangeResult {
  const changePath = changePathFor(input.root, input.changeId);
  const existed = existsSync(changePath);
  if (existed && input.overwrite !== true) {
    if (!isRealDirectory(changePath)) {
      throw new Error(`OPENSPEC_SYMLINK_ESCAPE: ${changePath} is not a real directory`);
    }
    throw new Error(`OPENSPEC_CHANGE_EXISTS: ${input.changeId} already exists at ${changePath}`);
  }
  if (existed) rmSync(changePath, { recursive: true, force: true });
  mkdirSync(changePath, { recursive: true, mode: 0o755 });

  const provided = input.files ?? {};
  const files: Record<string, string> = {
    "proposal.md": defaultProposal(input.changeId, input.title ?? input.changeId),
    "tasks.md": defaultTasks(),
    ...provided,
  };
  const written: string[] = [];
  for (const relativePath of Object.keys(files).sort((left, right) => left.localeCompare(right))) {
    const content = files[relativePath];
    if (content === undefined) continue;
    written.push(writeChangeFile(input.root, changePath, relativePath, content));
  }
  return { changePath, created: !existed, written };
}

/** Write one change file atomically, refusing an escaping or symlinked target. */
export function updateFile(input: UpdateFileInput): UpdateFileResult {
  const changePath = changePathFor(input.root, input.changeId);
  if (!isRealDirectory(changePath)) {
    throw new Error(`OPENSPEC_CHANGE_NOT_FOUND: ${input.changeId} is missing at ${changePath}`);
  }
  const safeRelative = normalizeChangeRelativePath(input.relativePath);
  const existing = path.join(changePath, safeRelative);
  const created = !existsSync(existing);
  const written = writeChangeFile(input.root, changePath, safeRelative, input.content);
  return {
    filePath: path.join(changePath, written),
    relativePath: written,
    bytesWritten: Buffer.byteLength(input.content, "utf8"),
    created,
  };
}
