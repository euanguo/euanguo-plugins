import { createHash } from "node:crypto";
import path from "node:path";

export type ProjectIdentitySource =
  | "git-common-dir"
  | "git-remote"
  | "explicit-directory"
  | "bb-project-fallback";

export interface ProjectIdentityInput {
  readonly bbProjectId: string;
  readonly bbProjectName: string;
  readonly bbProjectKind?: string | null;
  readonly gitRemoteUrl?: string | null;
  readonly gitCommonDir?: string | null;
  readonly repositoryRoot?: string | null;
  readonly environmentPath?: string | null;
}

export interface ProjectIdentity {
  readonly projectKey: string;
  readonly displayName: string;
  readonly source: ProjectIdentitySource;
  readonly normalizedRemote: string | null;
  readonly commonDir: string | null;
  readonly workspacePath: string | null;
}

export function normalizeGitRemote(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // scp-style git@host:owner/repo(.git)
  const scpMatch = /^[^@]+@([^:]+):(.+)$/.exec(trimmed);
  if (scpMatch?.[1] && scpMatch[2]) {
    const host = scpMatch[1].toLowerCase().trim();
    const repoPath = scpMatch[2]
      .replace(/^\/+/, "")
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    return host && repoPath ? `${host}/${repoPath}` : null;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const repoPath = parsed.pathname
      .replace(/^\/+/, "")
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
    return host && repoPath ? `${host}/${repoPath}` : null;
  } catch {
    return trimmed
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase();
  }
}

export function normalizeFsPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, "/"));
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/**
 * Computes a canonical, worktree-stable project identity that isolates unrelated
 * repositories and non-Git multi-repo containers without cross-talk.
 */
export function computeProjectIdentity(input: ProjectIdentityInput): ProjectIdentity {
  const normalizedRemote = normalizeGitRemote(input.gitRemoteUrl);
  const commonDir = normalizeFsPath(input.gitCommonDir);
  const envPath = normalizeFsPath(input.environmentPath);
  const repoRoot = normalizeFsPath(input.repositoryRoot);
  const displayName =
    input.bbProjectName.trim() ||
    (repoRoot ? path.posix.basename(repoRoot) : null) ||
    (envPath ? path.posix.basename(envPath) : null) ||
    input.bbProjectId;

  if (commonDir) {
    return {
      projectKey: `gitdir_${shortHash(commonDir)}`,
      displayName,
      source: "git-common-dir",
      normalizedRemote,
      commonDir,
      workspacePath: repoRoot ?? envPath,
    };
  }

  if (normalizedRemote) {
    return {
      projectKey: `remote_${shortHash(normalizedRemote)}`,
      displayName,
      source: "git-remote",
      normalizedRemote,
      commonDir: null,
      workspacePath: repoRoot ?? envPath,
    };
  }

  if (envPath) {
    return {
      projectKey: `dir_${shortHash(envPath)}`,
      displayName,
      source: "explicit-directory",
      normalizedRemote: null,
      commonDir: null,
      workspacePath: envPath,
    };
  }

  return {
    projectKey: `proj_${shortHash(input.bbProjectId)}`,
    displayName,
    source: "bb-project-fallback",
    normalizedRemote: null,
    commonDir: null,
    workspacePath: null,
  };
}
