import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { hasSymlinkComponent, resolveRealPathWithAncestor } from "../support/fs-safe.ts";

/**
 * OpenSpec root resolution and change-id containment.
 *
 * Two roots exist and they never mix: the zero-intrusion external root under
 * `<hostDataDir>/openspec/<projectKey>`, which is the default so a delivery run
 * never writes `openspec/` into the target repository, and the in-repo root
 * `<repo>/openspec` owned by a repository that already adopted OpenSpec.
 *
 * Every downstream path is built from a validated id and then compared against
 * the real path of its root, so `..`, an absolute path, or a symlink planted
 * anywhere along the chain fails before a single byte is read or written.
 */

export const CHANGE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
export const PROJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;
export const OPENSPEC_DIR_NAME = "openspec";
export const CHANGES_DIR_NAME = "changes";
export const ARCHIVE_DIR_NAME = "archive";
export const SPECS_DIR_NAME = "specs";

const ARCHIVE_ENTRY_PATTERN = /^(\d{4}-\d{2}-\d{2})-(.+)$/u;

export type OpenSpecRootMode = "auto" | "external" | "in_repo";
export type OpenSpecLocation = "external_managed" | "in_repo";

export interface OpenSpecRootRequest {
  readonly repoPath: string;
  readonly hostDataDir: string;
  /** Overrides the slug derived from the repository path. */
  readonly projectKey?: string | null;
  readonly mode?: OpenSpecRootMode;
}

export interface OpenSpecRoot {
  readonly openspecRoot: string;
  readonly changesDir: string;
  readonly archiveDir: string;
  readonly location: OpenSpecLocation;
  readonly projectKey: string;
  readonly exists: boolean;
}

function hasControlCharacters(value: string): boolean {
  return value.includes("\u0000") || /[\r\n]/u.test(value);
}

export function assertChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (!CHANGE_ID_PATTERN.test(trimmed) || trimmed.includes("..")) {
    throw new Error(
      `OPENSPEC_INVALID_CHANGE_ID: ${JSON.stringify(raw)} must match ${String(CHANGE_ID_PATTERN)}`,
    );
  }
  return trimmed;
}

/** A filesystem-safe, stable key for one repository's external spec root. */
export function projectKeyForRepo(repoPath: string): string {
  const resolved = resolveRealPathWithAncestor(path.resolve(repoPath));
  const slug =
    path
      .basename(resolved)
      .replace(/[^A-Za-z0-9._-]+/gu, "_")
      .replace(/^[._-]+/u, "")
      .slice(0, 40) || "repo";
  const digest = createHash("sha256").update(resolved).digest("hex").slice(0, 10);
  return `${slug}_${digest}`;
}

function assertProjectKey(raw: string): string {
  if (!PROJECT_KEY_PATTERN.test(raw) || raw.includes("..")) {
    throw new Error(
      `OPENSPEC_INVALID_PROJECT_KEY: ${JSON.stringify(raw)} must match ${String(PROJECT_KEY_PATTERN)}`,
    );
  }
  return raw;
}

function assertSafeBase(directory: string): string {
  if (directory.trim().length === 0 || hasControlCharacters(directory)) {
    throw new Error("OPENSPEC_INVALID_HOST_DATA_DIR: the external root needs a real data directory");
  }
  const resolved = path.resolve(directory);
  if (path.parse(resolved).root === resolved) {
    throw new Error(`OPENSPEC_INVALID_HOST_DATA_DIR: ${resolved} is the filesystem root`);
  }
  return resolved;
}

function isSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealDirectory(targetPath: string): boolean {
  try {
    const stats = lstatSync(targetPath);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

function buildRoot(
  openspecRoot: string,
  location: OpenSpecLocation,
  projectKey: string,
): OpenSpecRoot {
  if (existsSync(openspecRoot) && isSymlink(openspecRoot)) {
    throw new Error(`OPENSPEC_SYMLINK_ROOT: ${openspecRoot} is a symlink`);
  }
  const changesDir = path.join(openspecRoot, CHANGES_DIR_NAME);
  return {
    openspecRoot,
    changesDir,
    archiveDir: path.join(changesDir, ARCHIVE_DIR_NAME),
    location,
    projectKey,
    exists: isRealDirectory(openspecRoot),
  };
}

/** The external root for one project: `<hostDataDir>/openspec/<projectKey>`. */
export function externalOpenSpecRoot(hostDataDir: string, projectKey: string): string {
  return path.join(assertSafeBase(hostDataDir), OPENSPEC_DIR_NAME, assertProjectKey(projectKey));
}

/**
 * Resolve the effective root.
 *
 * `auto` prefers an existing external root, then an existing in-repo root (a
 * repository that already adopted OpenSpec keeps working), and otherwise picks
 * the external root — which is what makes the default zero-intrusion: on a
 * clean repository nothing is ever created inside the checkout.
 */
export function resolveOpenSpecRoot(request: OpenSpecRootRequest): OpenSpecRoot {
  if (hasControlCharacters(request.repoPath)) {
    throw new Error("OPENSPEC_INVALID_REPO_PATH: the repository path contains control characters");
  }
  const repoRoot = resolveRealPathWithAncestor(path.resolve(request.repoPath));
  const projectKey = request.projectKey?.trim()
    ? assertProjectKey(request.projectKey.trim())
    : projectKeyForRepo(repoRoot);
  const inRepoRoot = path.join(repoRoot, OPENSPEC_DIR_NAME);
  const externalRoot = externalOpenSpecRoot(request.hostDataDir, projectKey);
  const mode = request.mode ?? "auto";

  if (mode === "in_repo") return buildRoot(inRepoRoot, "in_repo", projectKey);
  if (mode === "external") return buildRoot(externalRoot, "external_managed", projectKey);
  if (isRealDirectory(externalRoot)) return buildRoot(externalRoot, "external_managed", projectKey);
  if (isRealDirectory(inRepoRoot)) return buildRoot(inRepoRoot, "in_repo", projectKey);
  return buildRoot(externalRoot, "external_managed", projectKey);
}

/**
 * Contain `target` inside `rootDir` by lexical and real path, rejecting any
 * symlink on the way down. Returns the resolved absolute target.
 */
export function assertWithinRoot(rootDir: string, target: string, label: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`OPENSPEC_PATH_ESCAPE: ${label} is outside ${resolvedRoot}`);
  }
  if (hasSymlinkComponent(resolvedRoot, resolvedTarget)) {
    throw new Error(`OPENSPEC_SYMLINK_ESCAPE: ${label} traverses a symlink`);
  }
  const realRoot = resolveRealPathWithAncestor(resolvedRoot);
  const realTarget = resolveRealPathWithAncestor(resolvedTarget);
  const realRelative = path.relative(realRoot, realTarget);
  if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
    throw new Error(`OPENSPEC_PATH_ESCAPE: ${label} resolves outside ${realRoot}`);
  }
  return resolvedTarget;
}

/** `<root>/changes/<changeId>`, contained and validated. */
export function changePathFor(root: OpenSpecRoot, changeId: string): string {
  const id = assertChangeId(changeId);
  return assertWithinRoot(root.openspecRoot, path.join(root.changesDir, id), `changes/${id}`);
}

const CHANGE_FILE_NAMES: ReadonlySet<string> = new Set(["proposal.md", "design.md", "tasks.md"]);
const SPEC_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u;

/**
 * Normalize a change-relative file path or reject it.
 *
 * Only the three canonical artifacts and `specs/<capability>/spec.md` (up to
 * three nested segments) are addressable, so a caller cannot name `../../x`,
 * an absolute path, or a file outside the change directory at all.
 */
export function normalizeChangeRelativePath(raw: string): string {
  const normalized = raw.trim().replace(/\\/gu, "/").replace(/^\.\//u, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.includes("\u0000") ||
    normalized.includes("..")
  ) {
    throw new Error(`OPENSPEC_INVALID_FILE_PATH: ${JSON.stringify(raw)}`);
  }
  if (CHANGE_FILE_NAMES.has(normalized)) return normalized;
  const segments = normalized.split("/");
  const head = segments[0];
  const rest = segments.slice(1);
  const file = rest[rest.length - 1];
  if (
    head !== SPECS_DIR_NAME ||
    rest.length === 0 ||
    rest.length > 3 ||
    file === undefined ||
    !file.endsWith(".md")
  ) {
    throw new Error(
      `OPENSPEC_INVALID_FILE_PATH: ${JSON.stringify(raw)} must be proposal.md, design.md, tasks.md, or specs/<capability>/spec.md`,
    );
  }
  for (const segment of rest) {
    if (!SPEC_SEGMENT_PATTERN.test(segment)) {
      throw new Error(`OPENSPEC_INVALID_FILE_PATH: ${JSON.stringify(raw)} has an unsafe segment`);
    }
  }
  return normalized;
}

export interface ArchivedChangeLocation {
  readonly changeId: string;
  readonly archivedPath: string;
  readonly dateKey: string;
}

/**
 * Every `<date>-<changeId>` directory already sitting in `changes/archive`.
 *
 * Used by archive replay: a rename that succeeded before a crash leaves only
 * the archived directory, and replaying the same archive must succeed.
 */
export function findArchivedChanges(
  root: OpenSpecRoot,
  changeId: string,
): readonly ArchivedChangeLocation[] {
  const id = assertChangeId(changeId);
  if (!isRealDirectory(root.archiveDir)) return [];
  const found: ArchivedChangeLocation[] = [];
  for (const name of readdirSync(root.archiveDir).sort((left, right) => left.localeCompare(right))) {
    const match = ARCHIVE_ENTRY_PATTERN.exec(name);
    if (!match || match[2] !== id) continue;
    const dateKey = match[1] ?? "";
    found.push({
      changeId: id,
      dateKey,
      archivedPath: assertWithinRoot(
        root.openspecRoot,
        path.join(root.archiveDir, name),
        `changes/archive/${name}`,
      ),
    });
  }
  return found;
}
