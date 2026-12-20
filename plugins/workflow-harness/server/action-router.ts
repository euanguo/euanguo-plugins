import type { PluginCliContext } from "@get-bb/plugin-sdk";
import { COOLDOWN_CONFIG_KEY, CooldownRecordSchema } from "../kernel/model-cascade.ts";
import { WORKFLOW_ACTIONS, type WorkflowActionName } from "../lib/contracts.ts";
import {
  DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, mergePoliciesMonotonic,
  ProjectPolicySchema, type EffectivePolicy, type GlobalPolicy, type ProjectPolicy,
} from "../lib/policy-schema.ts";
import { WorkflowActionError, toActionError } from "./action-errors.ts";
import type { BbCatalogInput, BbCatalogResult } from "./bb-catalog.ts";
import type { GateService } from "./gate-service.ts";
import type { PlaybookStore } from "./playbook-store.ts";
import type { WorkflowHostRouter } from "./ports.ts";
import type { ReviewService } from "./review-service.ts";
import type { SessionService } from "./session-service.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";
import type { WorkspaceService } from "./workspace-service.ts";

/** Single-source action router with strict verified-UI guards. */

export { WorkflowActionError } from "./action-errors.ts";

export interface ActionCallerContext {
  readonly kind: "rpc" | "cli" | "agent";
  readonly verifiedUiClient: boolean;
  readonly threadId?: string | null;
  readonly projectId?: string | null;
}

export function rpcCallerContext(verifiedUiClient: boolean): ActionCallerContext {
  return { kind: "rpc", verifiedUiClient };
}

export function cliCallerContext(ctx: Pick<PluginCliContext, "threadId">): ActionCallerContext {
  return { kind: "cli", verifiedUiClient: false, threadId: ctx.threadId ?? null };
}

export function agentCallerContext(ctx: { readonly threadId?: string | null; readonly projectId?: string | null }): ActionCallerContext {
  return { kind: "agent", verifiedUiClient: false, threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null };
}

export interface WorkflowActionRuntime {
  readonly store: WorkflowSqliteStore;
  readonly sessions: SessionService;
  readonly gates: GateService;
  readonly reviews: ReviewService;
  readonly workspace: WorkspaceService;
  readonly playbookStore: PlaybookStore;
  readonly skillPackStore: SkillPackStore;
  readonly hosts: WorkflowHostRouter;
  readonly getGlobalPolicy: () => GlobalPolicy;
  readonly getProjectPolicy: (projectId: string) => ProjectPolicy | null;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly readCatalog: (input: BbCatalogInput) => Promise<BbCatalogResult>;
  readonly getDataDir: () => string;
  readonly notify: (sessionId?: string | null) => void;
}

interface ActionHandlerContext {
  readonly input: Record<string, unknown>;
  readonly caller: ActionCallerContext;
  readonly projectKey: string | undefined;
  readonly repoPath: string | undefined;
  readonly hostId: string | undefined;
  readonly callerTarget: { readonly projectId?: string; readonly threadId?: string };
}

type ActionHandler = (runtime: WorkflowActionRuntime, ctx: ActionHandlerContext) => unknown | Promise<unknown>;

function assertUiOnlyAllowed(actionName: WorkflowActionName, caller: ActionCallerContext): void {
  const spec = WORKFLOW_ACTIONS[actionName];
  if (spec.access === "ui_only_human" && !caller.verifiedUiClient) {
    throw new WorkflowActionError(
      "UI_ONLY_ACTION",
      `action "${actionName}" requires a verified BB UI client`,
    );
  }
}

function locationFrom(ctx: ActionHandlerContext) {
  return {
    ...(ctx.projectKey ? { projectKey: ctx.projectKey } : {}),
    ...(ctx.repoPath ? { repoPath: ctx.repoPath } : {}),
    ...(ctx.hostId ? { hostId: ctx.hostId } : {}),
  };
}

const ACTION_HANDLERS: Record<WorkflowActionName, ActionHandler> = {
  "session.start": (runtime, { input, callerTarget }) =>
    runtime.sessions.start({ ...input, ...callerTarget } as never),
  "session.status": (runtime, { input, caller }) =>
    runtime.sessions.status({
      ...(input["sessionId"] ? { sessionId: String(input["sessionId"]) } : {}),
      ...(input["threadId"] ? { threadId: String(input["threadId"]) } : caller.threadId ? { threadId: caller.threadId } : {}),
      ...(input["repoPath"] ? { repoPath: String(input["repoPath"]) } : {}),
      ...(input["includeDescendants"] === false ? { includeDescendants: false } : {}),
    }),
  "session.list": (runtime, { input }) => runtime.sessions.list(input as never),
  "session.advance": (runtime, { input, caller }) =>
    runtime.sessions.advance(input as never, caller.verifiedUiClient ? "ui_human" : caller.kind),
  "session.decision": (runtime, { input, caller }) =>
    runtime.sessions.decision(input as never, caller.verifiedUiClient ? "ui_human" : caller.kind),
  "session.rebind": (runtime, { input, caller }) =>
    runtime.sessions.rebind(input as never, caller.threadId ?? null),
  "session.finish": (runtime, { input, caller }) =>
    runtime.sessions.finish(input as never, caller.verifiedUiClient ? "ui_human" : caller.kind),
  "session.approve_signoff": (runtime, { input, caller }) =>
    runtime.sessions.approveSignoff(input as never, caller.verifiedUiClient),
  "gate.run": (runtime, { input, callerTarget }) =>
    runtime.gates.run({ ...input, ...callerTarget } as never),
  "gate.status": (runtime, { input }) => runtime.gates.status(input as never),
  "gate.cancel": (runtime, { input }) => runtime.gates.cancel(input as never),
  "gate.detect": (runtime, { input }) => runtime.gates.detect(input as never),
  "review.start": (runtime, { input, callerTarget }) =>
    runtime.reviews.start({ ...input, ...callerTarget } as never),
  "review.status": (runtime, { input }) => runtime.reviews.status(input as never),
  "review.cancel": (runtime, { input }) => runtime.reviews.cancel(input as never),
  "review.findings": (runtime, { input }) => runtime.reviews.findings(input as never),
  "review.dispute": (runtime, { input }) => runtime.reviews.dispute(input as never),
  "review.waive": (runtime, { input, caller }) =>
    runtime.reviews.waive(input as never, caller.verifiedUiClient),
  "workspace.checkpoint": (runtime, { input, callerTarget }) =>
    runtime.workspace.checkpoint({ ...input, ...callerTarget } as never),
  "workspace.rollback": (runtime, { input }) => runtime.workspace.rollback(input as never),
  "workspace.worktree_create": (runtime, { input, callerTarget }) =>
    runtime.workspace.worktreeCreate({ ...input, ...callerTarget } as never),
  "workspace.worktree_merge": (runtime, { input }) => runtime.workspace.worktreeMerge(input as never),
  "workspace.worktree_cleanup": (runtime, { input }) => runtime.workspace.worktreeCleanup(input as never),
  "workspace.worktree_list": (runtime, { input, callerTarget }) =>
    runtime.workspace.worktreeList({ ...input, ...callerTarget } as never),
  "workspace.commit": (runtime, { input, callerTarget }) =>
    runtime.workspace.commit({ ...input, ...callerTarget } as never),
  "playbook.list": async (runtime, ctx) => {
    const items = await runtime.playbookStore.list(ctx.projectKey, ctx.repoPath, ctx.hostId);
    return {
      playbooks: items.map((p) => ({
        id: p.id, title: p.title, ...(p.description ? { description: p.description } : {}),
        scope: p.scope, phaseCount: p.spec.phases.length, phaseIds: p.spec.phases.map((ph) => ph.id),
        overriddenScopes: [...p.overriddenScopes],
      })),
    };
  },
  "playbook.get": async (runtime, ctx) => {
    const found = await runtime.playbookStore.get(String(ctx.input["id"]), {
      ...(ctx.input["scope"] ? { scope: ctx.input["scope"] as never } : {}),
      ...locationFrom(ctx),
    });
    if (!found) throw new WorkflowActionError("PLAYBOOK_NOT_FOUND", `playbook "${String(ctx.input["id"])}" does not exist`);
    return {
      playbook: {
        id: found.id, title: found.title, ...(found.description ? { description: found.description } : {}),
        scope: found.scope, phaseCount: found.spec.phases.length, phaseIds: found.spec.phases.map((ph) => ph.id),
        overriddenScopes: [...found.overriddenScopes], spec: found.spec,
        ...(found.sourcePath ? { sourcePath: found.sourcePath } : {}),
      },
    };
  },
  "playbook.save": async (runtime, ctx) => {
    const saved = await runtime.playbookStore.save({
      ...ctx.input,
      ...(ctx.projectKey ? { projectKey: ctx.projectKey } : {}),
      ...(ctx.repoPath ? { repoPath: ctx.repoPath } : {}),
    } as never);
    runtime.notify();
    return saved;
  },
  "playbook.delete": async (runtime, ctx) => {
    const deleted = await runtime.playbookStore.remove({
      ...ctx.input,
      ...(ctx.projectKey ? { projectKey: ctx.projectKey } : {}),
      ...(ctx.repoPath ? { repoPath: ctx.repoPath } : {}),
    } as never);
    runtime.notify();
    return deleted;
  },
  "skill_pack.list": async (runtime, ctx) => {
    const items = await runtime.skillPackStore.list(ctx.projectKey, ctx.repoPath, ctx.hostId);
    return {
      packs: items.map((p) => ({
        id: p.id, title: p.title, ...(p.description ? { description: p.description } : {}),
        scope: p.scope, profile: p.spec.profile, workspaceMode: p.spec.workspaceMode,
        skills: [...p.spec.skills], overriddenScopes: [...p.overriddenScopes],
      })),
    };
  },
  "skill_pack.get": async (runtime, ctx) => {
    const found = await runtime.skillPackStore.get(String(ctx.input["id"]), {
      ...(ctx.input["scope"] ? { scope: ctx.input["scope"] as never } : {}),
      ...locationFrom(ctx),
    });
    if (!found) throw new WorkflowActionError("SKILL_PACK_NOT_FOUND", `skill pack "${String(ctx.input["id"])}" does not exist`);
    return {
      pack: {
        id: found.id, title: found.title, ...(found.description ? { description: found.description } : {}),
        scope: found.scope, profile: found.spec.profile, workspaceMode: found.spec.workspaceMode,
        skills: [...found.spec.skills], overriddenScopes: [...found.overriddenScopes],
        spec: found.spec, ...(found.sourcePath ? { sourcePath: found.sourcePath } : {}),
      },
    };
  },
  "skill_pack.save": async (runtime, ctx) => {
    const saved = await runtime.skillPackStore.save({
      ...ctx.input,
      ...(ctx.projectKey ? { projectKey: ctx.projectKey } : {}),
      ...(ctx.repoPath ? { repoPath: ctx.repoPath } : {}),
    } as never);
    runtime.notify();
    return saved;
  },
  "skill_pack.delete": async (runtime, ctx) => {
    const deleted = await runtime.skillPackStore.remove({
      ...ctx.input,
      ...(ctx.projectKey ? { projectKey: ctx.projectKey } : {}),
      ...(ctx.repoPath ? { repoPath: ctx.repoPath } : {}),
    } as never);
    runtime.notify();
    return deleted;
  },
  "profile.list": (runtime) => {
    const ids = runtime.store.getConfigSync("broker.profile_ids");
    const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    const profiles = list
      .map((id) => runtime.store.getConfigSync(`profile:${id}`))
      .filter((value): value is Record<string, unknown> => value !== null && typeof value === "object");
    return { profiles };
  },
  "profile.upsert": (runtime, { input }) => {
    const profile = input["profile"] as { readonly id: string };
    runtime.store.setConfigSync(`profile:${profile.id}`, profile);
    const ids = runtime.store.getConfigSync("broker.profile_ids");
    const current = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    if (!current.includes(profile.id)) runtime.store.setConfigSync("broker.profile_ids", [...current, profile.id]);
    runtime.notify();
    return profile;
  },
  "profile.reset_cooldown": (runtime, { input }) => {
    const profile = runtime.store.getConfigSync(`profile:${String(input["profileId"])}`) as { quotaPoolKey?: string; modelCascade?: { providerId: string; model: string }[] } | null;
    const poolKey = (input["poolKey"] as string | undefined) ?? profile?.quotaPoolKey;
    const raw = runtime.store.getConfigSync(COOLDOWN_CONFIG_KEY);
    const items = Array.isArray(raw) ? raw : [];
    const kept: unknown[] = [];
    let removed = 0;
    for (const item of items) {
      const parsedItem = CooldownRecordSchema.safeParse(item);
      if (!parsedItem.success) { removed += 1; continue; }
      const rec = parsedItem.data;
      const matchPool = Boolean(poolKey && rec.quotaPoolKey === poolKey);
      const matchModel = Boolean(profile?.modelCascade?.some((c) => c.providerId === rec.providerId && c.model === rec.model));
      if (matchPool || matchModel) removed += 1;
      else kept.push(rec);
    }
    runtime.store.setConfigSync(COOLDOWN_CONFIG_KEY, kept);
    runtime.notify();
    return { cleared: removed > 0, removed };
  },
  "policy.get": (runtime, { input }) => {
    const projectId = input["projectId"] as string | undefined;
    const global = runtime.getGlobalPolicy();
    const project = projectId ? runtime.getProjectPolicy(projectId) : null;
    return { global, project, effective: mergePoliciesMonotonic(global, project) };
  },
  "policy.update": (runtime, { input, caller }) => {
    if (input["scope"] === "global") {
      if (!caller.verifiedUiClient) {
        throw new WorkflowActionError("UI_ONLY_ACTION", "updating global policy requires a verified BB UI client");
      }
      const next = GlobalPolicySchema.parse(input["global"]);
      runtime.store.setConfigSync("policy:global", next);
      runtime.notify();
      return { global: next, project: null, effective: mergePoliciesMonotonic(next, null) };
    }
    const projectId = String(input["projectId"]);
    const project = ProjectPolicySchema.parse(input["project"]);
    if (project.allowRelaxation === true && !caller.verifiedUiClient) {
      throw new WorkflowActionError("UI_ONLY_ACTION", "allowRelaxation=true requires a verified BB UI client");
    }
    const global = runtime.getGlobalPolicy() ?? DEFAULT_GLOBAL_POLICY;
    runtime.store.setConfigSync(`policy:project:${projectId}`, project);
    runtime.notify();
    return { global, project, effective: mergePoliciesMonotonic(global, project) };
  },
  "catalog.list": (runtime, { input }) => runtime.readCatalog(input as BbCatalogInput),
};

export async function executeAction(
  runtime: WorkflowActionRuntime,
  actionName: string,
  rawInput: unknown,
  caller: ActionCallerContext,
): Promise<unknown> {
  if (!(actionName in WORKFLOW_ACTIONS)) {
    throw new WorkflowActionError("UNKNOWN_ACTION", `unknown action "${actionName}"`);
  }
  const name = actionName as WorkflowActionName;
  assertUiOnlyAllowed(name, caller);
  const parsed = WORKFLOW_ACTIONS[name].input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.map(String).join(".")}: ` : "";
    throw new WorkflowActionError("INVALID_INPUT", `${where}${issue?.message ?? "invalid input"}`);
  }
  const input = parsed.data as Record<string, unknown>;
  const callerTarget = {
    ...(input["projectId"] ? { projectId: String(input["projectId"]) } : caller.projectId ? { projectId: caller.projectId } : {}),
    ...(input["threadId"] ? { threadId: String(input["threadId"]) } : caller.threadId ? { threadId: caller.threadId } : {}),
  };

  try {
    return await ACTION_HANDLERS[name](runtime, {
      input,
      caller,
      projectKey: input["projectKey"] as string | undefined,
      repoPath: input["repoPath"] as string | undefined,
      hostId: input["hostId"] as string | undefined,
      callerTarget,
    });
  } catch (error) {
    throw toActionError(error);
  }
}
