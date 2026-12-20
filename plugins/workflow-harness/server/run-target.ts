import type { BbPluginApi } from "@get-bb/plugin-sdk";

/**
 * Resolve the host, environment, path, and base branch a run executes in.
 *
 * Every SDK area is optional and every failure is soft, so a harness without a
 * live BB discovery still resolves from whatever the caller named explicitly.
 */

export interface RunTargetInput {
  readonly projectId: string; readonly hostId?: string; readonly environmentId?: string | null;
  readonly environmentPath?: string; readonly repoPath?: string; readonly baseBranch?: string;
}

export interface ResolvedRunTarget {
  readonly hostId: string; readonly environmentId: string;
  readonly environmentPath: string | null; readonly baseBranch: string;
}

export interface ThreadEnvironmentInfo {
  readonly projectId?: string; readonly hostId?: string; readonly environmentId?: string;
  readonly repoPath?: string; readonly baseBranch?: string;
}

type EnvLike = { readonly id: string; readonly hostId: string; readonly path?: string | null; readonly baseBranch?: string | null; readonly status?: string | null; };
type DiscoverySdk = {
  threads?: { get?: (args: { threadId: string }) => Promise<{ projectId?: string | null; environmentId?: string | null }> };
  environments?: {
    get?: (args: { environmentId: string }) => Promise<EnvLike>;
    list?: (args: { projectId: string; limit: number }) => Promise<readonly EnvLike[]>;
  };
  projects?: { get?: (args: { projectId: string }) => Promise<{ sources?: readonly { readonly hostId: string; readonly path: string; readonly isDefault?: boolean }[] }> };
};
const sdkOf = (bb: BbPluginApi): DiscoverySdk | undefined => (bb as unknown as { readonly sdk?: DiscoverySdk }).sdk;

export async function resolveThreadEnvironment(bb: BbPluginApi, threadId?: string | null): Promise<ThreadEnvironmentInfo> {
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
      ...(projectId ? { projectId } : {}), ...(env.hostId ? { hostId: env.hostId } : {}),
      environmentId, ...(env.path ? { repoPath: env.path } : {}), ...(env.baseBranch ? { baseBranch: env.baseBranch } : {}),
    };
  } catch { return {}; }
}

export async function resolveEnvironmentIdForRepo(bb: BbPluginApi, projectId: string, repoPath: string): Promise<string> {
  const sdk = sdkOf(bb);
  if (!projectId || !repoPath || !sdk?.environments?.list) return "";
  try {
    const exact = (await sdk.environments.list({ projectId, limit: 50 })).filter((env) => env.path === repoPath);
    return (exact.find((env) => !env.status || env.status === "ready") ?? exact[0])?.id ?? "";
  } catch { return ""; }
}

export async function resolveRunTarget(
  bb: BbPluginApi,
  input: RunTargetInput,
  resolveHostId: () => Promise<string>,
): Promise<ResolvedRunTarget> {
  let resolvedHostId: string | null = input.hostId ?? null;
  let resolvedEnvironmentId: string | null = input.environmentId ?? null;
  let resolvedPath: string | null = input.environmentPath ?? input.repoPath ?? null;
  let resolvedBaseBranch: string | null = input.baseBranch ?? null;
  const sdk = sdkOf(bb);
  if (resolvedEnvironmentId) {
    try {
      const env = await sdk?.environments?.get?.({ environmentId: resolvedEnvironmentId });
      if (env) {
        resolvedHostId ??= env.hostId;
        resolvedPath ??= env.path ?? null;
        resolvedBaseBranch ??= env.baseBranch ?? null;
      }
    } catch { /* fall through to list/project resolution */ }
  }
  if ((!resolvedHostId || !resolvedPath || !resolvedEnvironmentId) && sdk?.environments?.list) {
    try {
      const listed = await sdk.environments.list({ projectId: input.projectId, limit: 50 });
      const ready = listed.filter(
        (env) => (env.status === undefined || env.status === null || env.status === "ready") && env.path,
      );
      let match: EnvLike | undefined;
      if (resolvedPath) {
        const exact = ready.filter((env) => env.path === resolvedPath);
        const scoped = resolvedHostId ? exact.filter((env) => env.hostId === resolvedHostId) : exact;
        match = new Set(scoped.map((env) => env.hostId)).size <= 1 ? scoped[0] : undefined;
      } else if (resolvedHostId) {
        match = ready.find((env) => env.hostId === resolvedHostId);
      } else {
        match = new Set(ready.map((env) => env.hostId)).size <= 1 ? ready[0] : undefined;
      }
      if (match) {
        resolvedHostId ??= match.hostId;
        resolvedEnvironmentId ??= match.id;
        resolvedPath ??= match.path ?? null;
        resolvedBaseBranch ??= match.baseBranch ?? null;
      }
    } catch { /* sdk may be unavailable in harness tests */ }
  }
  if ((!resolvedHostId || !resolvedPath) && sdk?.projects?.get) {
    try {
      const project = await sdk.projects.get({ projectId: input.projectId });
      const source = project.sources?.find((entry) => entry.isDefault) ?? project.sources?.[0];
      if (source) {
        resolvedHostId ??= source.hostId;
        resolvedPath ??= source.path;
      }
    } catch { /* sdk may be unavailable in harness tests */ }
  }
  return {
    hostId: resolvedHostId ?? (await resolveHostId()),
    environmentId: resolvedEnvironmentId ?? "",
    environmentPath: resolvedPath,
    baseBranch: resolvedBaseBranch ?? "main",
  };
}
