import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { executeAction, WorkflowActionError, type ActionCallerContext, type WorkflowActionRuntime } from "./action-router.ts";
import { formatPlaybooks, formatSkillPacks, spillPayload, type OutputFormat } from "./agent-format.ts";
import { resolveRunTarget, resolveThreadEnvironment } from "./run-target.ts";

/** Thread-scoped target binding for agent tools (never reads cross-thread lastRepoPath). */

export const toolErrorText = (error: unknown): string =>
  error instanceof WorkflowActionError
    ? `Error (${error.code}): ${error.message}`
    : `Error: ${error instanceof Error ? error.message : String(error)}`;

export async function resolveImplicitTarget(
  bb: BbPluginApi,
  runtime: WorkflowActionRuntime,
  ctx: { readonly threadId?: string | null; readonly projectId?: string | null },
  override: { readonly projectId?: string | undefined; readonly repoPath?: string | undefined; readonly sessionId?: string | undefined },
) {
  const threadEnv = await resolveThreadEnvironment(bb, ctx.threadId);
  const projectId = override.projectId ?? ctx.projectId ?? threadEnv.projectId ?? undefined;
  if (override.sessionId && !override.repoPath) return projectId ? { projectId, projectKey: projectId } : {};
  const keepThreadEnv = !override.repoPath || Boolean(threadEnv.repoPath && override.repoPath === threadEnv.repoPath);
  let repoPath = override.repoPath ?? threadEnv.repoPath ?? undefined;
  let environmentId = keepThreadEnv ? threadEnv.environmentId : undefined;
  let hostId = keepThreadEnv ? threadEnv.hostId : undefined;
  let baseBranch = keepThreadEnv ? threadEnv.baseBranch : undefined;
  if (!repoPath && projectId) {
    try {
      const target = await resolveRunTarget(
        bb,
        {
          projectId,
          ...(hostId ? { hostId } : {}),
          ...(environmentId ? { environmentId } : {}),
        },
        () => runtime.hosts.resolveDefaultHostId(),
      );
      repoPath = target.environmentPath ?? repoPath;
      environmentId = environmentId ?? (target.environmentId || undefined);
      hostId = hostId ?? (target.hostId || undefined);
      baseBranch = baseBranch ?? (target.baseBranch || undefined);
    } catch (error) {
      if (error instanceof WorkflowActionError) throw error;
    }
  }
  return {
    ...(projectId ? { projectId, projectKey: projectId } : {}),
    ...(hostId ? { hostId } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(repoPath ? { repoPath } : {}),
    ...(baseBranch ? { baseBranch } : {}),
  };
}

export async function formatResourceCatalog(
  runtime: WorkflowActionRuntime,
  kind: "playbooks" | "packs",
  target: {
    readonly projectKey?: string | undefined; readonly repoPath?: string | undefined;
    readonly hostId?: string | undefined;
  },
  query: string | undefined,
  format: OutputFormat,
  caller: ActionCallerContext,
  dataDir: string,
): Promise<string> {
  const needle = query?.toLowerCase();
  const baseArgs = {
    ...(target.projectKey ? { projectKey: target.projectKey } : {}),
    ...(target.repoPath ? { repoPath: target.repoPath } : {}),
    ...(target.hostId ? { hostId: target.hostId } : {}),
  };
  const isPb = kind === "playbooks";
  const listed = await executeAction(runtime, isPb ? "playbook.list" : "skill_pack.list", baseArgs, caller) as Record<string, { id: string; title: string; scope: string }[]>;
  const items = listed[isPb ? "playbooks" : "packs"] ?? [];
  const filtered = needle ? items.filter((p) => p.id.toLowerCase().includes(needle) || p.title.toLowerCase().includes(needle)) : items;
  if (format === "detailed" && filtered.length > 0) {
    const exact = query ? filtered.filter((p) => p.id === query) : [];
    const targetItems = exact.length > 0 ? exact : filtered;
    const specs = await Promise.all(targetItems.map((p) => executeAction(runtime, isPb ? "playbook.get" : "skill_pack.get", { id: p.id, scope: p.scope, ...baseArgs }, caller)));
    return spillPayload(specs, dataDir, isPb ? "playbooks" : "skill-packs");
  }
  return isPb ? formatPlaybooks({ playbooks: filtered } as never) : formatSkillPacks({ packs: filtered } as never);
}
