/**
 * Pure project & worktree identity normalization.
 *
 * Notice: this module stays browser-safe (uses a lightweight synchronous FNV/SHA-like
 * fingerprint or Node `node:crypto` only in server callers, or a deterministic hash helper
 * implemented in pure TypeScript so both frontend and tests can share identity rules).
 */

export type ProjectIdentitySource =
  | "git-remote"
  | "git-common-dir"
  | "bb-project"
  | "directory";

export type WorkspaceTopology =
  | "single-repo"
  | "composite-workspace"
  | "plain-directory";

export type MemberMountKind = "dir" | "symlink";

export type WorkspaceMemberRole = "primary" | "reference" | "muted";

export interface ObservedChildRepoFact {
  readonly dirName: string;
  readonly path: string;
  readonly realPath: string;
  readonly mountKind: MemberMountKind;
  readonly repositoryRoot: string;
  readonly commonDir: string;
  readonly remoteUrl: string | null;
  readonly branch: string | null;
  readonly isMainWorktree: boolean;
  readonly isLinkedWorktree: boolean;
}

export interface ObservedWorktreeFact {
  readonly path: string;
  readonly realPath: string | null;
  readonly isDirectory: boolean;
  readonly isMainWorktree: boolean;
  readonly isLinkedWorktree: boolean;
  readonly isNestedRepository: boolean;
  readonly repositoryRoot: string | null;
  readonly commonDir: string | null;
  readonly remoteUrl: string | null;
  readonly worktrees: readonly {
    readonly path: string;
    readonly branch: string | null;
    readonly head: string | null;
    readonly detached: boolean;
    readonly prunable: boolean;
  }[];
  readonly childRepos?: readonly ObservedChildRepoFact[];
  readonly childReposTruncated?: boolean;
}

export interface ResolvedProjectIdentity {
  readonly projectKey: string;
  readonly displayName: string;
  readonly identitySource: ProjectIdentitySource;
  readonly topology: WorkspaceTopology;
  readonly canonicalInput: string;
  readonly normalizedRemote: string | null;
  readonly commonDir: string | null;
  readonly worktreeKey: string;
  readonly worktreePath: string;
  readonly worktreeBranch: string | null;
  readonly isMainWorktree: boolean;
}

export function defaultMemberRoleForMount(
  mountKind: MemberMountKind,
): "primary" | "reference" {
  return mountKind === "symlink" ? "reference" : "primary";
}

export function effectiveMemberRole(
  mountKind: MemberMountKind,
  roleOverride: WorkspaceMemberRole | null | undefined,
): WorkspaceMemberRole {
  return roleOverride ?? defaultMemberRoleForMount(mountKind);
}

export function isSubpathOf(parentPath: string, childPath: string): boolean {
  const parent = normalizeFsPath(parentPath);
  const child = normalizeFsPath(childPath);
  if (!parent || !child || parent === child) return false;
  const prefix = parent.endsWith("/") ? parent : `${parent}/`;
  return child.startsWith(prefix);
}

/**
 * Pure-JS 64-bit deterministic FNV-1a hex digest (16 lowercase hex chars)
 * so identity resolution runs identically in browser, server, host, and tests.
 */
export function deterministicHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

export function normalizeFsPath(rawPath: string): string {
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/u, "");
}

export function normalizeRemoteUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // git@github.com:example/acme-app.git -> github.com/example/acme-app
  const scpLike = /^(?:[^@\s]+@)?([A-Za-z0-9.-]+):(.+)$/u.exec(trimmed);
  if (scpLike && !trimmed.includes("://")) {
    const host = (scpLike[1] ?? "").toLowerCase();
    const repoPath = (scpLike[2] ?? "")
      .replace(/^\/+/u, "")
      .replace(/\.git$/iu, "")
      .replace(/\/+$/u, "")
      .toLowerCase();
    return host && repoPath ? `${host}/${repoPath}` : null;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const repoPath = parsed.pathname
      .replace(/^\/+/u, "")
      .replace(/\.git$/iu, "")
      .replace(/\/+$/u, "")
      .toLowerCase();
    return host && repoPath ? `${host}/${repoPath}` : trimmed.toLowerCase();
  } catch {
    return trimmed.replace(/\.git$/iu, "").replace(/\/+$/u, "").toLowerCase();
  }
}

export function deriveSlug(input: string, fallback = "project"): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return (base.slice(0, 28) || fallback).replace(/-+$/gu, "");
}

export function basenameOfPath(targetPath: string): string {
  const normalized = normalizeFsPath(targetPath);
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return normalized || "project";
  return normalized.slice(idx + 1) || "project";
}

function findMatchingBranch(
  worktreePath: string,
  fact: ObservedWorktreeFact | null | undefined,
): string | null {
  if (!fact) return null;
  const target = normalizeFsPath(fact.realPath ?? worktreePath);
  const match = fact.worktrees.find(
    (item) => normalizeFsPath(item.path) === target,
  );
  return match?.branch ?? null;
}

export function computeProjectIdentity(args: {
  readonly bbProjectId?: string | null;
  readonly bbProjectName?: string | null;
  readonly bbProjectKind?: "personal" | "standard" | null;
  readonly workspaceProvisionType?:
    | "managed-worktree"
    | "personal"
    | "unmanaged"
    | null;
  readonly bbProjectRemote?: string | null;
  readonly bbProjectSourcePath?: string | null;
  readonly environmentPath?: string | null;
  readonly hostFact?: ObservedWorktreeFact | null;
}): ResolvedProjectIdentity {
  const rawEnvPath = args.environmentPath
    ? normalizeFsPath(args.environmentPath)
    : null;
  const rawWorktreePath =
    args.hostFact?.realPath ??
    args.environmentPath ??
    args.hostFact?.repositoryRoot ??
    args.bbProjectId ??
    "unknown";
  const worktreePath = normalizeFsPath(rawWorktreePath);
  const worktreeKey = deterministicHex64(worktreePath);

  if (
    args.bbProjectKind === "personal" ||
    args.workspaceProvisionType === "personal"
  ) {
    const bbId = args.bbProjectId?.trim() || "personal";
    const displayBase = args.bbProjectName?.trim() || "Personal";
    const slug = deriveSlug(displayBase, "personal") || "personal";
    const canonicalInput = `bb-project:${bbId}`;
    const hash = deterministicHex64(canonicalInput).slice(0, 12);
    return {
      projectKey: `${slug}-${hash}`,
      displayName: displayBase,
      identitySource: "bb-project",
      topology: "plain-directory",
      canonicalInput,
      normalizedRemote: null,
      commonDir: null,
      worktreeKey,
      worktreePath,
      worktreeBranch: null,
      isMainWorktree: false,
    };
  }

  const normalizedRemote = normalizeRemoteUrl(
    args.hostFact?.remoteUrl ?? args.bbProjectRemote ?? null,
  );
  const normalizedCommonDir = args.hostFact?.commonDir
    ? normalizeFsPath(args.hostFact.commonDir)
    : null;

  const confirmedNonGitDir = Boolean(
    args.hostFact?.isDirectory && !normalizedCommonDir && !normalizedRemote,
  );
  const isContainerChild = Boolean(
    args.bbProjectSourcePath &&
      rawEnvPath &&
      isSubpathOf(args.bbProjectSourcePath, rawEnvPath),
  );
  const hasCompositeChildren = Boolean(
    (args.hostFact?.childRepos?.length ?? 0) > 0 &&
      !args.hostFact?.childReposTruncated,
  );
  const topology: WorkspaceTopology =
    normalizedRemote || normalizedCommonDir
      ? "single-repo"
      : hasCompositeChildren
        ? "composite-workspace"
        : "plain-directory";

  let identitySource: ProjectIdentitySource;
  let canonicalInput: string;
  let displayBase: string;

  if (normalizedRemote) {
    identitySource = "git-remote";
    canonicalInput = `git-remote:${normalizedRemote}`;
    displayBase =
      args.bbProjectName?.trim() ||
      basenameOfPath(normalizedRemote) ||
      "project";
  } else if (normalizedCommonDir) {
    identitySource = "git-common-dir";
    canonicalInput = `git-common:${normalizedCommonDir}`;
    const repoParent =
      basenameOfPath(normalizedCommonDir) === ".git"
        ? basenameOfPath(
            normalizedCommonDir.slice(0, -".git".length) || normalizedCommonDir,
          )
        : basenameOfPath(args.hostFact?.repositoryRoot ?? worktreePath);
    displayBase = args.bbProjectName?.trim() || repoParent;
  } else if ((confirmedNonGitDir || isContainerChild) && rawEnvPath) {
    identitySource = "directory";
    canonicalInput = `dir:${worktreePath}`;
    displayBase =
      topology === "composite-workspace" || isContainerChild
        ? basenameOfPath(worktreePath) || args.bbProjectName?.trim() || "workspace"
        : args.bbProjectName?.trim() || basenameOfPath(worktreePath) || "project";
  } else if (args.bbProjectId?.trim()) {
    identitySource = "bb-project";
    canonicalInput = `bb-project:${args.bbProjectId.trim()}`;
    displayBase = args.bbProjectName?.trim() || args.bbProjectId.trim();
  } else {
    identitySource = "directory";
    canonicalInput = `dir:${worktreePath}`;
    displayBase =
      args.bbProjectName?.trim() || basenameOfPath(worktreePath) || "project";
  }

  let slug = "";
  if (normalizedRemote) {
    slug = deriveSlug(basenameOfPath(normalizedRemote), "");
  } else if (normalizedCommonDir) {
    const repoParent =
      basenameOfPath(normalizedCommonDir) === ".git"
        ? basenameOfPath(
            normalizedCommonDir.slice(0, -".git".length) || normalizedCommonDir,
          )
        : basenameOfPath(args.hostFact?.repositoryRoot ?? worktreePath);
    slug = deriveSlug(repoParent, "");
  } else if (identitySource === "directory" && rawEnvPath) {
    slug = deriveSlug(basenameOfPath(worktreePath), "");
  }
  if (!slug) {
    slug = deriveSlug(displayBase, "");
  }
  if (!slug && normalizedRemote) {
    slug = deriveSlug(basenameOfPath(normalizedRemote), "");
  }
  if (!slug && args.environmentPath) {
    slug = deriveSlug(basenameOfPath(args.environmentPath), "");
  }
  if (!slug) {
    slug = topology === "composite-workspace" ? "workspace" : "project";
  }
  const hash = deterministicHex64(canonicalInput).slice(0, 12);
  const projectKey = `${slug}-${hash}`;

  return {
    projectKey,
    displayName: displayBase,
    identitySource,
    topology,
    canonicalInput,
    normalizedRemote,
    commonDir: normalizedCommonDir,
    worktreeKey,
    worktreePath,
    worktreeBranch: findMatchingBranch(worktreePath, args.hostFact),
    isMainWorktree: args.hostFact?.isMainWorktree ?? false,
  };
}
