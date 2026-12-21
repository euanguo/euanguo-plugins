import type { BbPluginApi } from "@get-bb/plugin-sdk";

/**
 * Resolve host, environment, repo path, and base branch from BB thread/project
 * execution context so agents never pass opaque `proj_*`/`env_*`/`host_*` UUIDs.
 */
export interface BelayRunTargetInput {
  readonly projectId?: string | undefined;
  readonly hostId?: string | undefined;
  readonly environmentId?: string | null | undefined;
  readonly repoPath?: string | undefined;
  readonly baseBranch?: string | undefined;
}

export interface BelayRpcTarget {
  readonly projectId?: string;
  readonly hostId?: string;
  readonly environmentId?: string;
  readonly repoPath?: string;
}

export interface BelayResolvedTarget extends BelayRpcTarget {
  /** Thread environment branch — NEVER valid in a strict RPC payload (`BelayTargetFields`). */
  readonly baseBranch?: string;
}

/**
 * Drops resolver-only fields (`baseBranch`) so a `...target` spread can never inject an
 * unrecognized key into a strict RPC input.
 */
export function pickRpcTarget(target: BelayResolvedTarget): BelayRpcTarget {
  return {
    ...(target.projectId ? { projectId: target.projectId } : {}),
    ...(target.hostId ? { hostId: target.hostId } : {}),
    ...(target.environmentId ? { environmentId: target.environmentId } : {}),
    ...(target.repoPath ? { repoPath: target.repoPath } : {}),
  };
}

type EnvLike = {
  readonly id: string;
  readonly hostId?: string;
  readonly path?: string | null;
  readonly baseBranch?: string | null;
  readonly status?: string | null;
};

type DiscoverySdk = {
  threads?: {
    get?: (args: { threadId: string }) => Promise<{
      projectId?: string | null;
      environmentId?: string | null;
    }>;
  };
  environments?: {
    get?: (args: { environmentId: string }) => Promise<EnvLike>;
    list?: (args: { projectId: string; limit: number }) => Promise<readonly EnvLike[]>;
  };
  projects?: {
    get?: (args: { projectId: string }) => Promise<{
      sources?: readonly { readonly hostId: string; readonly path: string; readonly isDefault?: boolean }[];
    }>;
  };
};

function sdkOf(bb: BbPluginApi): DiscoverySdk | undefined {
  return (bb as unknown as { readonly sdk?: DiscoverySdk }).sdk;
}

export async function resolveThreadEnvironment(
  bb: BbPluginApi,
  threadId?: string | null,
): Promise<BelayResolvedTarget> {
  if (!threadId) return {};
  const sdk = sdkOf(bb);
  try {
    const thread = await sdk?.threads?.get?.({ threadId });
    if (!thread) return {};
    const projectId = thread.projectId ?? undefined;
    const environmentId = thread.environmentId ?? undefined;
    if (!environmentId) return projectId ? { projectId } : {};
    const env = await sdk?.environments?.get?.({ environmentId }).catch(() => null);
    if (!env) return { ...(projectId ? { projectId } : {}), environmentId };
    return {
      ...(projectId ? { projectId } : {}),
      ...(env.hostId ? { hostId: env.hostId } : {}),
      environmentId,
      ...(env.path ? { repoPath: env.path } : {}),
      ...(env.baseBranch ? { baseBranch: env.baseBranch } : {}),
    };
  } catch {
    return {};
  }
}

function normalizeComparePath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  return trimmed.length === 0 ? "/" : trimmed;
}

export async function isRepoPathInProjectEnvironments(
  bb: BbPluginApi,
  projectId: string,
  repoPath: string,
): Promise<boolean> {
  const sdk = sdkOf(bb);
  if (!projectId || !repoPath) return false;
  const target = normalizeComparePath(repoPath);
  if (sdk?.environments?.list) {
    try {
      const envs = await sdk.environments.list({ projectId, limit: 200 });
      if (envs.some((env) => typeof env.path === "string" && normalizeComparePath(env.path) === target)) {
        return true;
      }
    } catch {
      /* continue checking project sources */
    }
  }
  if (sdk?.projects?.get) {
    try {
      const project = await sdk.projects.get({ projectId });
      if (
        (project.sources ?? []).some(
          (src) => typeof src.path === "string" && normalizeComparePath(src.path) === target,
        )
      ) {
        return true;
      }
    } catch {
      /* fall through to fail-closed false */
    }
  }
  return false;
}

export async function resolveEnvironmentIdForRepo(
  bb: BbPluginApi,
  projectId: string,
  repoPath: string,
): Promise<string> {
  const sdk = sdkOf(bb);
  if (!projectId || !repoPath || !sdk?.environments?.list) return "";
  try {
    const exact = (await sdk.environments.list({ projectId, limit: 50 })).filter(
      (env) => env.path === repoPath,
    );
    return (exact.find((env) => !env.status || env.status === "ready") ?? exact[0])?.id ?? "";
  } catch {
    return "";
  }
}

export async function resolveRunTarget(
  bb: BbPluginApi,
  input: BelayRunTargetInput,
  resolveHostId: () => Promise<string>,
): Promise<BelayResolvedTarget> {
  let hostId: string | undefined = input.hostId;
  let environmentId: string | undefined = input.environmentId ?? undefined;
  let repoPath: string | undefined = input.repoPath;
  let baseBranch: string | undefined = input.baseBranch;
  const sdk = sdkOf(bb);

  if (environmentId) {
    try {
      const env = await sdk?.environments?.get?.({ environmentId });
      if (env) {
        hostId ??= env.hostId;
        repoPath ??= env.path ?? undefined;
        baseBranch ??= env.baseBranch ?? undefined;
      }
    } catch {
      /* soft fallback */
    }
  }

  if ((!hostId || !repoPath || !environmentId) && input.projectId && sdk?.environments?.list) {
    try {
      const listed = await sdk.environments.list({ projectId: input.projectId, limit: 50 });
      const ready = listed.filter(
        (env) => (env.status == null || env.status === "ready") && Boolean(env.path),
      );
      const match = repoPath
        ? ready.find((env) => env.path === repoPath && (!hostId || env.hostId === hostId))
        : hostId
          ? ready.find((env) => env.hostId === hostId)
          : new Set(ready.map((env) => env.hostId)).size <= 1
            ? ready[0]
            : undefined;
      if (match) {
        hostId ??= match.hostId;
        environmentId ??= match.id;
        repoPath ??= match.path ?? undefined;
        baseBranch ??= match.baseBranch ?? undefined;
      }
    } catch {
      /* soft fallback */
    }
  }

  if ((!hostId || !repoPath) && input.projectId && sdk?.projects?.get) {
    try {
      const project = await sdk.projects.get({ projectId: input.projectId });
      const source = project.sources?.find((entry) => entry.isDefault) ?? project.sources?.[0];
      if (source) {
        hostId ??= source.hostId;
        repoPath ??= source.path;
      }
    } catch {
      /* soft fallback */
    }
  }

  if (!hostId) {
    try {
      hostId = await resolveHostId();
    } catch {
      /* leave unresolved for caller to decide */
    }
  }

  return {
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(hostId ? { hostId } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(repoPath ? { repoPath } : {}),
    ...(baseBranch ? { baseBranch } : {}),
  };
}

export async function resolveImplicitTarget(
  bb: BbPluginApi,
  ctx: { readonly threadId?: string | null; readonly projectId?: string | null },
  override: {
    readonly projectId?: string | undefined;
    readonly hostId?: string | undefined;
    readonly environmentId?: string | undefined;
    readonly repoPath?: string | undefined;
  },
  resolveHostId: () => Promise<string>,
): Promise<BelayResolvedTarget> {
  const threadEnv = await resolveThreadEnvironment(bb, ctx.threadId);
  const projectId = override.projectId ?? ctx.projectId ?? threadEnv.projectId;
  const keepThreadEnv =
    !override.repoPath || Boolean(threadEnv.repoPath && override.repoPath === threadEnv.repoPath);
  const resolved = await resolveRunTarget(
    bb,
    {
      projectId,
      hostId: override.hostId ?? (keepThreadEnv ? threadEnv.hostId : undefined),
      environmentId:
        override.environmentId ?? (keepThreadEnv ? threadEnv.environmentId : undefined),
      repoPath: override.repoPath ?? threadEnv.repoPath,
      baseBranch: keepThreadEnv ? threadEnv.baseBranch : undefined,
    },
    resolveHostId,
  );
  return resolved;
}
