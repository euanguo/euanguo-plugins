import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  OpenSpecChangeInfo,
  SpecLocation,
  SpecStorageMode,
} from "../lib/schemas.ts";

const execFileAsync = promisify(execFile);

const SAFE_CHANGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_SINGLE_SPEC_READ_BYTES = 64 * 1024;
const MAX_TOTAL_SPEC_READ_BYTES = 256 * 1024;

export interface OpenSpecRootOptions {
  readonly cwd: string;
  readonly hostDataDir?: string | null;
  readonly projectKey?: string | null;
  readonly explicitRoot?: string | null;
  readonly storageMode?: SpecStorageMode | null;
  readonly externalSpecsBaseDir?: string | null;
}

export interface ResolvedOpenSpecRoot {
  readonly openspecRoot: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly exists: boolean;
}

function isExistingDir(targetPath: string): boolean {
  try {
    return existsSync(targetPath) && statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function assertSafeRootPath(candidate: string): string {
  if (!candidate || candidate.includes("\0") || /[\r\n]/.test(candidate)) {
    throw new Error("Invalid OpenSpec directory path (contains control characters or NUL).");
  }
  const resolved = path.resolve(candidate);
  if (path.parse(resolved).root === resolved) {
    throw new Error("Refusing to use filesystem root as OpenSpec directory.");
  }
  return resolved;
}

function resolveRealPathWithAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = resolved;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

function isInsideDirectory(parentDir: string, childPath: string): boolean {
  const realParent = resolveRealPathWithAncestor(parentDir);
  const realChild = resolveRealPathWithAncestor(childPath);
  const rel = path.relative(realParent, realChild);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function hasSymlinkComponentUnderRoot(rootDir: string, targetPath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return true;
  if (!rel) return false;
  const realRoot = resolveRealPathWithAncestor(resolvedRoot);
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = realRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!existsSync(cursor)) break;
    if (lstatSync(cursor).isSymbolicLink()) return true;
  }
  return false;
}

export function sanitizeProjectSpecSlug(projectKey: string): string {
  const raw = projectKey.trim() || "project";
  const prefix =
    raw
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "project";
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 10);
  return `${prefix}_${hash}`;
}

export function assertValidChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !SAFE_CHANGE_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid changeId "${raw}". Use 1–128 alphanumeric, '.', '_', or '-' characters (no slashes or '..').`,
    );
  }
  return trimmed;
}

function normalizeSafeChangeRelativePath(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.includes("..")
  ) {
    throw new Error(`Invalid OpenSpec relative file path "${raw}".`);
  }
  if (
    normalized === "proposal.md" ||
    normalized === "design.md" ||
    normalized === "tasks.md"
  ) {
    return normalized;
  }
  const parts = normalized.split("/");
  if (
    parts[0] === "specs" &&
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts[parts.length - 1]?.endsWith(".md") &&
    parts.slice(1).every((seg) => SAFE_PATH_SEGMENT_RE.test(seg))
  ) {
    return normalized;
  }
  throw new Error(
    `Unsupported OpenSpec file "${raw}". Allowed: proposal.md, design.md, tasks.md, or specs/<capability>/spec.md.`,
  );
}

/**
 * Resolves the effective OpenSpec root directory with external-first priority
 * and seamless backward compatibility for repositories that already have `<cwd>/openspec/`.
 *
 * Resolution order:
 * 1. Explicit `explicitRoot` override (special value `"repo"` forces `<cwd>/openspec`;
 *    absolute paths live outside the repo; relative paths resolve against `cwd`).
 * 2. When `storageMode === "repo"`, use `<cwd>/openspec`.
 * 3. Default (`storageMode === "external"`):
 *    a. If the managed external root already exists on disk, use it (`external_managed`).
 *    b. Else if `<cwd>/openspec` already exists on disk, keep reading/using it (`in_repo`, backward compat).
 *    c. Else default to `<externalBase>/<projectSlug>/openspec` (`external_managed`, zero repo intrusion).
 */
export function resolveEffectiveOpenSpecRoot(
  options: OpenSpecRootOptions,
): ResolvedOpenSpecRoot {
  const {
    cwd,
    hostDataDir,
    projectKey,
    explicitRoot,
    storageMode = "external",
    externalSpecsBaseDir,
  } = options;
  const localRepoRoot = path.resolve(cwd, "openspec");

  const trimmedExplicit = explicitRoot?.trim();
  const trimmedBase = externalSpecsBaseDir?.trim();
  const baseDir = trimmedBase
    ? assertSafeRootPath(expandHomePath(trimmedBase))
    : hostDataDir?.trim()
      ? assertSafeRootPath(path.join(hostDataDir.trim(), "spec-harness", "specs"))
      : null;

  const managedRoot =
    baseDir && projectKey?.trim()
      ? path.join(baseDir, sanitizeProjectSpecSlug(projectKey.trim()), "openspec")
      : null;

  if (trimmedExplicit) {
    if (trimmedExplicit === "repo" || trimmedExplicit === "./openspec") {
      return {
        openspecRoot: localRepoRoot,
        specLocation: "in_repo",
        isExternalSpec: false,
        exists: isExistingDir(localRepoRoot),
      };
    }
    if (trimmedExplicit === "external" && managedRoot) {
      return {
        openspecRoot: managedRoot,
        specLocation: "external_managed",
        isExternalSpec: true,
        exists: isExistingDir(managedRoot),
      };
    }
    const expanded = expandHomePath(trimmedExplicit);
    const candidate = path.isAbsolute(expanded)
      ? assertSafeRootPath(expanded)
      : assertSafeRootPath(path.resolve(cwd, expanded));
    const isExternalSpec = !isInsideDirectory(cwd, candidate);
    return {
      openspecRoot: candidate,
      specLocation: isExternalSpec ? "external_custom" : "in_repo",
      isExternalSpec,
      exists: isExistingDir(candidate),
    };
  }

  if (storageMode === "repo") {
    return {
      openspecRoot: localRepoRoot,
      specLocation: "in_repo",
      isExternalSpec: false,
      exists: isExistingDir(localRepoRoot),
    };
  }

  if (managedRoot && isExistingDir(managedRoot)) {
    return {
      openspecRoot: managedRoot,
      specLocation: "external_managed",
      isExternalSpec: true,
      exists: true,
    };
  }

  if (isExistingDir(localRepoRoot)) {
    return {
      openspecRoot: localRepoRoot,
      specLocation: "in_repo",
      isExternalSpec: false,
      exists: true,
    };
  }

  if (managedRoot) {
    return {
      openspecRoot: managedRoot,
      specLocation: "external_managed",
      isExternalSpec: true,
      exists: false,
    };
  }

  return {
    openspecRoot: localRepoRoot,
    specLocation: "in_repo",
    isExternalSpec: false,
    exists: isExistingDir(localRepoRoot),
  };
}

export function resolveOpenSpecRoot(
  cwd: string,
  explicitRoot?: string | null,
): string | null {
  if (explicitRoot?.trim()) {
    const expanded = expandHomePath(explicitRoot.trim());
    const candidate = path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(cwd, expanded);
    if (isExistingDir(candidate)) return candidate;
  }
  const local = path.join(cwd, "openspec");
  if (isExistingDir(local)) {
    return local;
  }
  return null;
}

export async function probeOpenSpecCli(cwd: string): Promise<boolean> {
  const probeCwd = isExistingDir(cwd) ? cwd : os.tmpdir();
  try {
    await execFileAsync("openspec", ["--version"], {
      cwd: probeCwd,
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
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

function scanLocalChangesAtRoot(openspecRoot: string): OpenSpecChangeInfo[] {
  const changesDir = path.join(openspecRoot, "changes");
  if (!isExistingDir(changesDir)) {
    return [];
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
  return changes;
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
  return {
    openspecRoot,
    changes: scanLocalChangesAtRoot(openspecRoot),
  };
}

function resolveCliWorkingDirForRoot(openspecRoot: string): string | null {
  if (path.basename(openspecRoot) !== "openspec") return null;
  const parent = path.dirname(openspecRoot);
  return isExistingDir(parent) ? parent : null;
}

/**
 * Discovers active OpenSpec changes from the resolved external or in-repo root,
 * plus any OpenSpec Store entries when `openspec` CLI is available at that root.
 */
export async function listOpenSpecChangesUnified(
  cwdOrOptions: string | OpenSpecRootOptions,
  explicitRoot?: string | null,
): Promise<{
  readonly openspecRoot: string | null;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly openspecExists: boolean;
  readonly changes: OpenSpecChangeInfo[];
}> {
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, explicitRoot, storageMode: explicitRoot ? "external" : "repo" }
      : cwdOrOptions;

  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const localChanges = resolved.exists ? scanLocalChangesAtRoot(resolved.openspecRoot) : [];
  const byId = new Map<string, OpenSpecChangeInfo>(
    localChanges.map((c) => [c.id, c]),
  );

  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  if (cliCwd && (await probeOpenSpecCli(cliCwd))) {
    try {
      const { stdout } = await execFileAsync("openspec", ["list", "--json"], {
        cwd: cliCwd,
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed: unknown = JSON.parse(String(stdout));
      const rawItems = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { changes?: unknown }).changes)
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
      // Fall back silently to direct filesystem scan when CLI output is unavailable
    }
  }

  const changes = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    openspecRoot: resolved.openspecRoot,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    openspecExists: resolved.exists,
    changes,
  };
}

function ensureOpenSpecSkeleton(openspecRoot: string): void {
  mkdirSync(path.join(openspecRoot, "changes"), { recursive: true });
  mkdirSync(path.join(openspecRoot, "specs"), { recursive: true });
  const configPath = path.join(openspecRoot, "config.yaml");
  if (!existsSync(configPath)) {
    writeFileSync(configPath, "schema: spec-driven\n", "utf8");
  }
}

export function createOpenSpecChange(
  options: OpenSpecRootOptions & {
    readonly changeId: string;
    readonly title?: string;
    readonly proposal?: string;
    readonly design?: string;
    readonly tasks?: string;
    readonly specFiles?: Readonly<Record<string, string>>;
    readonly overwrite?: boolean;
  },
): {
  readonly openspecRoot: string;
  readonly changePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly createdFiles: string[];
} {
  const changeId = assertValidChangeId(options.changeId);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  ensureOpenSpecSkeleton(resolved.openspecRoot);

  const changesRoot = path.join(resolved.openspecRoot, "changes");
  const changePath = path.join(changesRoot, changeId);
  if (!isInsideDirectory(changesRoot, changePath) || hasSymlinkComponentUnderRoot(changesRoot, changePath)) {
    throw new Error(`Unsafe OpenSpec change path for "${changeId}".`);
  }
  if (existsSync(changePath) && !options.overwrite) {
    throw new Error(
      `OpenSpec change "${changeId}" already exists at ${changePath}. Pass overwrite=true or use spec.update to edit existing files.`,
    );
  }
  mkdirSync(changePath, { recursive: true });

  const displayTitle = options.title?.trim() || changeId;
  const proposalContent =
    options.proposal?.trim() ||
    [
      `# ${displayTitle}`,
      "",
      "## Why",
      "Describe the problem, user impact, and why this change is needed.",
      "",
      "## What Changes",
      "- Outline concrete deliverables and boundaries.",
      "",
      "## Out of Scope",
      "- List explicit non-goals to prevent scope creep.",
      "",
    ].join("\n");

  const tasksContent =
    options.tasks?.trim() ||
    [
      `# Tasks: ${displayTitle}`,
      "",
      "- [ ] 1. Implement core changes and contracts",
      "- [ ] 2. Add unit and negative/boundary tests",
      "- [ ] 3. Verify all checks and gates pass",
      "",
    ].join("\n");

  const createdFiles: string[] = [];
  const writeRel = (relPath: string, content: string) => {
    const safeRel = normalizeSafeChangeRelativePath(relPath);
    const fullPath = path.join(changePath, safeRel);
    if (!isInsideDirectory(changePath, fullPath) || hasSymlinkComponentUnderRoot(changePath, fullPath)) {
      throw new Error(`Refusing to write outside change directory: ${safeRel}`);
    }
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
    createdFiles.push(safeRel);
  };

  writeRel("proposal.md", proposalContent);
  writeRel("tasks.md", tasksContent);
  if (options.design?.trim()) {
    writeRel("design.md", options.design);
  }
  if (options.specFiles) {
    for (const [key, content] of Object.entries(options.specFiles)) {
      const normalizedKey = key.startsWith("specs/")
        ? key
        : key.endsWith(".md")
          ? `specs/${key}`
          : `specs/${key}/spec.md`;
      writeRel(normalizedKey, content);
    }
  }

  return {
    openspecRoot: resolved.openspecRoot,
    changePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    createdFiles,
  };
}

function readBoundedFile(
  filePath: string,
  budget: { remaining: number; truncated: boolean },
): string | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8");
    const cap = Math.min(MAX_SINGLE_SPEC_READ_BYTES, Math.max(0, budget.remaining));
    if (raw.length > cap) {
      budget.truncated = true;
      budget.remaining = 0;
      return `${raw.slice(0, cap)}\n\n... [truncated]`;
    }
    budget.remaining = Math.max(0, budget.remaining - raw.length);
    return raw;
  } catch {
    return null;
  }
}

function collectSpecMarkdownFiles(
  baseDir: string,
  currentDir: string,
  out: Record<string, string>,
  budget: { remaining: number; truncated: boolean },
  depth = 0,
): void {
  if (depth > 4 || !isExistingDir(currentDir)) return;
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(currentDir, entry.name);
    if (lstatSync(full).isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectSpecMarkdownFiles(baseDir, full, out, budget, depth + 1);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const rel = path.relative(baseDir, full).replace(/\\/g, "/");
      const content = readBoundedFile(full, budget);
      if (content !== null) {
        out[rel] = content;
      }
    }
  }
}

export function readOpenSpecChange(
  options: OpenSpecRootOptions & { readonly changeId: string },
): {
  readonly openspecRoot: string;
  readonly changePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly exists: boolean;
  readonly files: {
    readonly proposal: string | null;
    readonly design: string | null;
    readonly tasks: string | null;
    readonly specs: Record<string, string>;
  };
  readonly truncated: boolean;
} {
  const changeId = assertValidChangeId(options.changeId);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  const changePath = path.join(resolved.openspecRoot, "changes", changeId);
  if (!isExistingDir(changePath) || hasSymlinkComponentUnderRoot(resolved.openspecRoot, changePath)) {
    return {
      openspecRoot: resolved.openspecRoot,
      changePath,
      specLocation: resolved.specLocation,
      isExternalSpec: resolved.isExternalSpec,
      exists: false,
      files: { proposal: null, design: null, tasks: null, specs: {} },
      truncated: false,
    };
  }

  const budget = { remaining: MAX_TOTAL_SPEC_READ_BYTES, truncated: false };
  const proposal = readBoundedFile(path.join(changePath, "proposal.md"), budget);
  const design = readBoundedFile(path.join(changePath, "design.md"), budget);
  const tasks = readBoundedFile(path.join(changePath, "tasks.md"), budget);
  const specs: Record<string, string> = {};
  collectSpecMarkdownFiles(
    path.join(changePath, "specs"),
    path.join(changePath, "specs"),
    specs,
    budget,
  );

  return {
    openspecRoot: resolved.openspecRoot,
    changePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    exists: true,
    files: { proposal, design, tasks, specs },
    truncated: budget.truncated,
  };
}

export function updateOpenSpecFile(
  options: OpenSpecRootOptions & {
    readonly changeId: string;
    readonly relativePath: string;
    readonly content: string;
  },
): {
  readonly openspecRoot: string;
  readonly filePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly bytesWritten: number;
} {
  const changeId = assertValidChangeId(options.changeId);
  const safeRel = normalizeSafeChangeRelativePath(options.relativePath);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  const changePath = path.join(resolved.openspecRoot, "changes", changeId);
  if (!isExistingDir(changePath)) {
    throw new Error(
      `OpenSpec change "${changeId}" does not exist at ${changePath}. Create it first with spec.create.`,
    );
  }
  const filePath = path.join(changePath, safeRel);
  if (!isInsideDirectory(changePath, filePath) || hasSymlinkComponentUnderRoot(changePath, filePath)) {
    throw new Error(`Refusing to write outside OpenSpec change directory: ${safeRel}`);
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, options.content, "utf8");
  return {
    openspecRoot: resolved.openspecRoot,
    filePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    bytesWritten: Buffer.byteLength(options.content, "utf8"),
  };
}

function validateOpenSpecStructural(
  openspecRoot: string,
  changeId: string,
  isExternalSpec: boolean,
): {
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string;
  readonly isExternalSpec: boolean;
} {
  const changes = scanLocalChangesAtRoot(openspecRoot);
  const found = changes.find((c) => c.id === changeId);
  if (!found) {
    return {
      passed: false,
      exitCode: 1,
      output: `OpenSpec change "${changeId}" does not exist under ${path.join(openspecRoot, "changes")}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  const missing: string[] = [];
  if (!found.hasProposal) missing.push("proposal.md");
  if (!found.hasTasks) missing.push("tasks.md");
  if (missing.length > 0) {
    return {
      passed: false,
      exitCode: 1,
      output: `Structural validation failed: missing ${missing.join(", ")} in ${found.path}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  const proposalText = readFileSync(path.join(found.path, "proposal.md"), "utf8").trim();
  const tasksText = readFileSync(path.join(found.path, "tasks.md"), "utf8").trim();
  if (!proposalText || !tasksText) {
    return {
      passed: false,
      exitCode: 1,
      output: `Structural validation failed: proposal.md and tasks.md must be non-empty in ${found.path}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  return {
    passed: true,
    exitCode: 0,
    output: `Structural OpenSpec validation passed for "${changeId}" at ${found.path}.`,
    openspecRoot,
    isExternalSpec,
  };
}

export async function runOpenSpecValidate(
  cwdOrOptions: string | OpenSpecRootOptions,
  changeIdRaw: string,
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string | null;
  readonly isExternalSpec: boolean;
}> {
  const changeId = assertValidChangeId(changeIdRaw);
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, storageMode: "repo" }
      : cwdOrOptions;
  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  const cliOk = cliCwd ? await probeOpenSpecCli(cliCwd) : false;

  if (!cliOk || !cliCwd) {
    return validateOpenSpecStructural(
      resolved.openspecRoot,
      changeId,
      resolved.isExternalSpec,
    );
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["validate", changeId, "--strict"],
      {
        cwd: cliCwd,
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || "openspec validate --strict passed.",
      openspecRoot: resolved.openspecRoot,
      isExternalSpec: resolved.isExternalSpec,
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
      openspecRoot: resolved.openspecRoot,
      isExternalSpec: resolved.isExternalSpec,
    };
  }
}

function copyTreeSafe(srcRoot: string, srcDir: string, dstDir: string, depth = 0): void {
  if (depth > 6 || !isExistingDir(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const srcPath = path.join(srcDir, entry.name);
    if (lstatSync(srcPath).isSymbolicLink()) continue;
    if (!isInsideDirectory(srcRoot, srcPath)) continue;
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeSafe(srcRoot, srcPath, dstPath, depth + 1);
    } else if (entry.isFile()) {
      mkdirSync(path.dirname(dstPath), { recursive: true });
      copyFileSync(srcPath, dstPath);
    }
  }
}

function mergeDeltaSpecsSafe(
  srcRoot: string,
  srcDir: string,
  dstDir: string,
  changeId: string,
  datePrefix: string,
  depth = 0,
): void {
  if (depth > 6 || !isExistingDir(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const srcPath = path.join(srcDir, entry.name);
    if (lstatSync(srcPath).isSymbolicLink()) continue;
    if (!isInsideDirectory(srcRoot, srcPath)) continue;
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      mergeDeltaSpecsSafe(srcRoot, srcPath, dstPath, changeId, datePrefix, depth + 1);
    } else if (entry.isFile()) {
      mkdirSync(path.dirname(dstPath), { recursive: true });
      if (!existsSync(dstPath)) {
        copyFileSync(srcPath, dstPath);
      } else if (entry.name.endsWith(".md")) {
        const existing = readFileSync(dstPath, "utf8").trimEnd();
        const delta = readFileSync(srcPath, "utf8").trim();
        if (delta && !existing.includes(delta)) {
          writeFileSync(
            dstPath,
            `${existing}\n\n<!-- Archived delta from ${changeId} (${datePrefix}) -->\n\n${delta}\n`,
            "utf8",
          );
        }
      }
    }
  }
}

function archiveOpenSpecNative(
  openspecRoot: string,
  changeId: string,
  isExternalSpec: boolean,
): {
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string;
  readonly archivePath: string | null;
  readonly isExternalSpec: boolean;
} {
  const changesDir = path.join(openspecRoot, "changes");
  const sourceDir = path.join(changesDir, changeId);
  if (!isExistingDir(sourceDir) || hasSymlinkComponentUnderRoot(openspecRoot, sourceDir)) {
    return {
      passed: false,
      exitCode: 1,
      output: `Cannot archive: OpenSpec change "${changeId}" not found at ${sourceDir}.`,
      openspecRoot,
      archivePath: null,
      isExternalSpec,
    };
  }

  const datePrefix = new Date().toISOString().slice(0, 10);

  // Merge delta specs into `<openspecRoot>/specs/` non-destructively before moving the change folder.
  const deltaSpecsDir = path.join(sourceDir, "specs");
  if (isExistingDir(deltaSpecsDir)) {
    mergeDeltaSpecsSafe(
      deltaSpecsDir,
      deltaSpecsDir,
      path.join(openspecRoot, "specs"),
      changeId,
      datePrefix,
    );
  }

  const archiveRoot = path.join(changesDir, "archive");
  mkdirSync(archiveRoot, { recursive: true });
  let targetDir = path.join(archiveRoot, `${datePrefix}-${changeId}`);
  let suffix = 2;
  while (existsSync(targetDir)) {
    targetDir = path.join(archiveRoot, `${datePrefix}-${changeId}-${suffix}`);
    suffix += 1;
  }

  try {
    renameSync(sourceDir, targetDir);
  } catch {
    // Cross-device fallback: copy then remove source
    copyTreeSafe(sourceDir, sourceDir, targetDir);
    rmSync(sourceDir, { recursive: true, force: true });
  }

  return {
    passed: true,
    exitCode: 0,
    output: `Archived OpenSpec change "${changeId}" to ${targetDir} (native archive).`,
    openspecRoot,
    archivePath: targetDir,
    isExternalSpec,
  };
}

export async function runOpenSpecArchive(
  cwdOrOptions: string | OpenSpecRootOptions,
  changeIdRaw: string,
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string | null;
  readonly archivePath: string | null;
  readonly isExternalSpec: boolean;
}> {
  const changeId = assertValidChangeId(changeIdRaw);
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, storageMode: "repo" }
      : cwdOrOptions;
  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  const cliOk = cliCwd ? await probeOpenSpecCli(cliCwd) : false;

  if (!cliOk || !cliCwd) {
    return archiveOpenSpecNative(
      resolved.openspecRoot,
      changeId,
      resolved.isExternalSpec,
    );
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["archive", changeId, "--yes"],
      {
        cwd: cliCwd,
        timeout: 90_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || `openspec archive ${changeId} succeeded.`,
      openspecRoot: resolved.openspecRoot,
      archivePath: path.join(resolved.openspecRoot, "changes", "archive"),
      isExternalSpec: resolved.isExternalSpec,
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
      openspecRoot: resolved.openspecRoot,
      archivePath: null,
      isExternalSpec: resolved.isExternalSpec,
    };
  }
}
