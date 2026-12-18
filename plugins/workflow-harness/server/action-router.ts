import { z } from "zod";
import type { BbPluginApi, ExperimentalPluginRpcHandlerContext, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS, WORKFLOW_ACTION_NAMES, toRpcMethodName, workflowHarnessRpcContract, type WorkflowActionName } from "../lib/contracts.ts";
import type { SkeletonId } from "../lib/compile-spec.ts";
import { CapabilityProfileSchema, type CapabilityProfile, type PresetScope, type WritablePresetScope } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { mergePoliciesMonotonic, validateGraphAgainstPolicy, type EffectivePolicy, type GlobalPolicy, type ProjectPolicy } from "../lib/policy.ts";
import type { PolicyViolation } from "../lib/policy-types.ts";
import { COOLDOWN_CONFIG_KEY, CooldownRecordSchema } from "../kernel/broker.ts";
import type { StepResult, WorkflowEngine } from "../kernel/engine.ts";
import type { KernelPorts, WorkflowArtifactRecord, WorkflowNodeExecutionRecord, WorkflowRunRecord } from "../kernel/ports.ts";
import { canOpenDispute, parseFindingState } from "../kernel/reducers/finding-reducer.ts";
import { importSpecHarnessAssets } from "./migrate-spec-harness.ts";
import type { SpawnNonceRegistry } from "./bb-adapters.ts";
import type { PresetStore } from "./preset-store.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";
/**
 * Single-source action dispatcher derived from WORKFLOW_ACTIONS.
 *
 * One implementation serves BB RPC, `bb workflow-harness` CLI, and agent tools.
 * `callerVerifiedUi` is true only for an RPC handler whose
 * ExperimentalPluginRpcHandlerContext names a client caller; CLI mutations from
 * inside a managed thread are refused before input parsing (K-05).
 */
export class WorkflowActionError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = "WorkflowActionError";
    this.code = code;
  }
}
export interface ActionCallerContext {
  readonly kind: "rpc" | "cli" | "agent_tool" | "internal"; readonly callerVerifiedUi: boolean;
  readonly threadId?: string | null; readonly projectId?: string | null;
  readonly projectKey?: string | null; readonly cwd?: string | null; readonly repoPath?: string | null;
}
export interface CreateRunFromPresetInput {
  readonly presetId: string; readonly presetScope?: PresetScope;
  readonly projectId?: string; readonly projectKey?: string; readonly hostId?: string;
  readonly environmentId?: string | null; readonly environmentPath?: string; readonly repoPath?: string;
  readonly baseBranch?: string; readonly originThreadId?: string | null;
  readonly title?: string; readonly runInput?: Readonly<Record<string, unknown>>; readonly runId?: string;
}
export interface WorkflowActionRuntime {
  readonly store: WorkflowSqliteStore; readonly engine: WorkflowEngine;
  readonly presetStore: PresetStore; readonly ports: KernelPorts; readonly spawnNonces: SpawnNonceRegistry;
  getGlobalPolicy(): GlobalPolicy;
  getProjectPolicy(projectId: string): ProjectPolicy | null;
  getEffectivePolicy(projectId?: string | null): EffectivePolicy;
  createRunFromPreset(input: CreateRunFromPresetInput): Promise<{ readonly runId: string; readonly graphHash: string; readonly run: WorkflowRunRecord }>;
  createDynamicRun(input: {
    readonly projectId: string; readonly environmentPath: string; readonly baseBranch?: string;
    readonly request: string; readonly skeletonId?: SkeletonId;
    readonly originThreadId?: string | null;
  }): Promise<{ readonly runId: string; readonly graph: WorkflowGraph; readonly graphHash: string; readonly violations: readonly PolicyViolation[] }>;
  promoteRunToPreset(input: {
    readonly runId: string; readonly id: string; readonly scope: PresetScope;
    readonly title: string; readonly description?: string;
    readonly projectKey?: string; readonly repoPath?: string;
  }): Promise<{ readonly id: string; readonly scope: PresetScope; readonly savedAt: number }>;
  driveRun(runId: string): Promise<StepResult | null>;
  notify(runId?: string | null): void;
  findRunByThread(threadId: string): WorkflowRunRecord | null;
  getRunOrThrow(runId: string): Promise<WorkflowRunRecord>;
  getDefaultProjectKey?(): string | null;
  getDefaultRepoPath?(): string | null;
}
/** Only a verified client RPC context may claim a human-UI decision. */
export function isVerifiedClientRpc(context: ExperimentalPluginRpcHandlerContext | null | undefined): boolean {
  const caller = (context as { readonly experimental_caller?: unknown } | null | undefined)?.experimental_caller;
  if (caller === "client") return true;
  return typeof caller === "object" && caller !== null && (caller as { readonly kind?: unknown }).kind === "client";
}
export function rpcCallerContext(context?: ExperimentalPluginRpcHandlerContext | null): ActionCallerContext {
  return { kind: "rpc", callerVerifiedUi: isVerifiedClientRpc(context) };
}
export function cliCallerContext(context?: { readonly cwd?: string; readonly threadId?: string; readonly projectId?: string } | null): ActionCallerContext {
  return { kind: "cli", callerVerifiedUi: false, threadId: context?.threadId ?? null, projectId: context?.projectId ?? null, cwd: context?.cwd ?? null };
}
export function agentToolCallerContext(context: PluginAgentToolContext): ActionCallerContext {
  return { kind: "agent_tool", callerVerifiedUi: false, threadId: context.threadId, projectId: context.projectId };
}
export function toPolicySnapshot(effective: EffectivePolicy): GlobalPolicy {
  return {
    maxTotalNodes: effective.maxTotalNodes, maxFanoutWidth: effective.maxFanoutWidth,
    maxLoopVisits: effective.maxLoopVisits, maxCostUsd: effective.maxCostUsd,
    maxActiveDurationMin: effective.maxActiveDurationMin,
    protectedGlobs: [...effective.protectedGlobs], uiOnlyGateKinds: [...effective.uiOnlyGateKinds],
    gates: {
      ...(effective.gates.fast ? { fast: [...effective.gates.fast] } : {}),
      ...(effective.gates.milestone ? { milestone: [...effective.gates.milestone] } : {}),
      ...(effective.gates.holdout ? { holdout: [...effective.gates.holdout] } : {}),
    },
  };
}
function maybe<T>(value: T | undefined, key: string): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}
function toRunSummary(run: WorkflowRunRecord) {
  return { runId: run.id, title: run.title, status: run.status, presetId: run.presetId,
    presetScope: run.presetScope, graphHash: run.graphHash, graphVersion: run.graphVersion,
    graph: run.graph, originThreadId: run.originThreadId, environmentPath: run.environmentPath,
    runInput: run.runInput, createdAt: run.createdAt, updatedAt: run.updatedAt };
}
function outputSummaryOf(output: unknown): string | null {
  if (output === null || output === undefined) return null;
  if (typeof output === "string") return output.slice(0, 4000);
  try { return JSON.stringify(output).slice(0, 4000); } catch { return String(output).slice(0, 4000); }
}
function toNodeSummary(record: WorkflowNodeExecutionRecord) {
  return { execId: record.id, nodeId: record.nodeId, status: record.status, visitIndex: record.visitIndex,
    attempt: record.attempt, parentExecId: record.parentExecId, itemKey: record.itemKey,
    threadId: record.threadId === null ? null : record.threadId.slice(0, 120),
    providerId: record.providerId, model: record.model, vendorFamily: record.vendorFamily,
    quotaPoolKey: record.quotaPoolKey, fence: record.fence,
    error: record.error === null ? null : record.error.slice(0, 4000),
    outputSummary: outputSummaryOf(record.output),
    startedAt: record.startedAt, finishedAt: record.finishedAt };
}
function toArtifactSummary(record: WorkflowArtifactRecord) {
  return { artifactId: record.id, runId: record.runId, ...(record.nodeExecId === null ? {} : { nodeExecId: record.nodeExecId }), kind: record.kind, artifactKey: record.artifactKey, status: record.status, createdAt: record.createdAt, updatedAt: record.updatedAt };
}
function profileIds(runtime: WorkflowActionRuntime): readonly string[] {
  const raw = runtime.store.getConfigSync("broker.profile_ids");
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
}
function parseProfile(value: unknown): CapabilityProfile | null {
  const parsed = CapabilityProfileSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
function violationSummary(violation: PolicyViolation) {
  return { code: violation.code, message: violation.message, ...maybe(violation.nodeIds ? [...violation.nodeIds] : undefined, "nodeIds") };
}
export async function executeAction(runtime: WorkflowActionRuntime, actionName: string, rawInput: unknown, caller: ActionCallerContext): Promise<unknown> {
  const action = WORKFLOW_ACTIONS[actionName as WorkflowActionName];
  if (!action) throw new WorkflowActionError("UNKNOWN_ACTION", actionName);
  if (caller.kind === "cli" && caller.threadId && action.access !== "read") {
    throw new WorkflowActionError("FORBIDDEN_AGENT_CLI_MUTATION", `${actionName} is refused inside a managed thread (use the agent tools or the UI)`);
  }
  if (action.access === "ui_only_human" && !(caller.callerVerifiedUi && (caller.kind === "rpc" || caller.kind === "internal"))) {
    throw new WorkflowActionError("UI_ONLY_REQUIRES_CLIENT", `${actionName} requires a verified client caller`);
  }
  const parsed = action.input.safeParse(rawInput);
  if (!parsed.success) {
    throw new WorkflowActionError("INVALID_INPUT", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  const input = parsed.data as Record<string, unknown>;
  const { store, engine, presetStore, clock } = { store: runtime.store, engine: runtime.engine, presetStore: runtime.presetStore, clock: runtime.ports.clock };
  const runId = typeof input["runId"] === "string" ? input["runId"] : "";
  const projectKey = caller.projectKey ?? runtime.getDefaultProjectKey?.() ?? caller.projectId ?? null;
  const repoPath = caller.repoPath ?? caller.cwd ?? runtime.getDefaultRepoPath?.() ?? null;
  const inputProjectKey = typeof input["projectKey"] === "string" ? input["projectKey"] : null;
  const inputRepoPath = typeof input["repoPath"] === "string" ? input["repoPath"] : null;
  const presetProjectKey = inputProjectKey ?? projectKey ?? undefined;
  const presetRepoPath = inputRepoPath ?? repoPath ?? undefined;
  const presetLocation = { ...maybe(presetProjectKey, "projectKey"), ...maybe(presetRepoPath, "repoPath") };
  switch (actionName as WorkflowActionName) {
    case "preset.list": {
      const resolved = await presetStore.listResolvedPresets(presetProjectKey, presetRepoPath);
      const scope = input["scope"] as PresetScope | undefined;
      return { presets: resolved.filter((preset) => scope === undefined || preset.scope === scope).slice(0, 256).map((preset) => ({ id: preset.id, title: preset.title, ...maybe(preset.description, "description"), scope: preset.scope })) };
    }
    case "preset.get": {
      const preset = await presetStore.getPreset(String(input["id"]), { ...maybe(input["scope"] as PresetScope | undefined, "scope"), ...presetLocation });
      if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", String(input["id"]));
      return { preset: { id: preset.id, title: preset.title, ...maybe(preset.description, "description"), scope: preset.scope, spec: preset.spec, graph: preset.graph } };
    }
    case "preset.save": {
      const saved = await presetStore.savePreset({ id: String(input["id"]), title: String(input["title"]), ...maybe(input["description"] as string | undefined, "description"), scope: input["scope"] as PresetScope, spec: input["spec"] as never, ...maybe(input["overwrite"] as boolean | undefined, "overwrite"), ...presetLocation });
      runtime.notify();
      return { id: saved.id, scope: saved.scope as WritablePresetScope, savedAt: saved.savedAt };
    }
    case "preset.delete": {
      const deleted = await presetStore.deletePreset({ id: String(input["id"]), scope: input["scope"] as PresetScope, ...presetLocation });
      runtime.notify();
      return deleted;
    }
    case "preset.validate": {
      const effective = runtime.getEffectivePolicy(caller.projectId ?? null);
      const result = validateGraphAgainstPolicy(input["graph"] as WorkflowGraph, toPolicySnapshot(effective));
      return { ok: result.ok, violations: result.violations.map(violationSummary), warnings: effective.relaxationWarnings.map((warning) => warning.message) };
    }
    case "run.synthesize": {
      const result = await runtime.createDynamicRun({
        projectId: String(input["projectId"]), environmentPath: String(input["environmentPath"]),
        ...maybe(input["baseBranch"] as string | undefined, "baseBranch"), request: String(input["request"]),
        ...maybe(input["skeletonId"] as SkeletonId | undefined, "skeletonId"),
        originThreadId: caller.threadId ?? null,
      });
      runtime.notify(result.runId);
      return { runId: result.runId, graph: result.graph, graphHash: result.graphHash, violations: result.violations.map(violationSummary) };
    }
    case "run.create": {
      const projectId = (input["projectId"] as string | undefined) ?? caller.projectId ?? inputProjectKey ?? presetProjectKey;
      if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
      const targetPath = (input["environmentPath"] as string | undefined) ?? inputRepoPath ?? repoPath;
      if (!targetPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
      const result = await runtime.createRunFromPreset({
        presetId: String(input["presetId"]), ...maybe(input["presetScope"] as PresetScope | undefined, "presetScope"),
        projectId, projectKey: inputProjectKey ?? projectId,
        ...maybe(input["hostId"] as string | undefined, "hostId"),
        ...maybe(input["environmentId"] as string | undefined, "environmentId"),
        environmentPath: targetPath, ...maybe(input["baseBranch"] as string | undefined, "baseBranch"),
        originThreadId: input["originThreadId"] !== undefined ? input["originThreadId"] as string | null : caller.threadId ?? null,
        ...maybe(input["title"] as string | undefined, "title"),
        runInput: (input["runInput"] as Readonly<Record<string, unknown>> | undefined) ?? {},
      });
      runtime.notify(result.runId);
      return { runId: result.runId, graphHash: result.graphHash, status: result.run.status, graph: result.run.graph };
    }
    case "run.approve_graph": {
      const result = await engine.approveGraph({
        runId, graphHash: String(input["graphHash"]),
        ...maybe(input["editedGraph"] as WorkflowGraph | undefined, "editedGraph"), callerVerifiedUi: caller.callerVerifiedUi,
      });
      runtime.notify(runId);
      return { status: result.status };
    }
    case "run.start": {
      await engine.startRun({ runId });
      await runtime.driveRun(runId);
      const run = await runtime.getRunOrThrow(runId);
      runtime.notify(runId);
      return { runId: run.id, status: run.status };
    }
    case "run.status": {
      const run = await runtime.getRunOrThrow(runId);
      return { run: toRunSummary(run), nodes: (await store.listNodeExecutions(runId)).slice(0, 256).map(toNodeSummary) };
    }
    case "run.list": {
      const runs = (await store.listRuns())
        .filter((run) => input["projectId"] === undefined || run.projectId === input["projectId"])
        .filter((run) => input["status"] === undefined || run.status === input["status"])
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, typeof input["limit"] === "number" ? input["limit"] : 50);
      return { runs: runs.map(toRunSummary) };
    }
    case "run.pause": {
      const result = await engine.pauseRun({ runId, ...maybe(input["reason"] as string | undefined, "reason") });
      runtime.notify(runId);
      return { status: result.status };
    }
    case "run.resume": {
      await engine.resumeRun(runId);
      await runtime.driveRun(runId);
      const run = await runtime.getRunOrThrow(runId);
      runtime.notify(runId);
      return { status: run.status };
    }
    case "run.cancel": {
      const result = await engine.cancelRun({ runId, ...maybe(input["reason"] as string | undefined, "reason") });
      runtime.notify(runId);
      return { status: result.status };
    }
    case "run.retry_node": {
      const result = await engine.retryNode({ runId, nodeId: String(input["nodeId"]), ...maybe(input["visitIndex"] as number | undefined, "visitIndex"), ...maybe(input["reason"] as string | undefined, "reason") });
      if (result.accepted) await runtime.driveRun(runId);
      runtime.notify(runId);
      return { accepted: result.accepted, nodeExecId: result.nodeExecId };
    }
    case "run.rollback": {
      const result = await engine.rollbackRun({ runId, ...maybe(input["targetSha"] as string | undefined, "targetSha") });
      runtime.notify(runId);
      return { status: result.status, headSha: result.headSha };
    }
    case "gate.approve": case "gate.reject": case "gate.answer": {
      const decision = actionName === "gate.approve" ? "approve" : actionName === "gate.reject" ? "reject" : "answer";
      const result = await engine.resolveGate({
        runId, nodeId: String(input["nodeId"]), ...maybe(input["visitIndex"] as number | undefined, "visitIndex"), decision,
        ...maybe(input["answers"] as Record<string, unknown> | undefined, "answers"),
        ...maybe(input["note"] as string | undefined, "note"), callerVerifiedUi: caller.callerVerifiedUi,
      });
      if (!result.accepted) throw new WorkflowActionError(result.code, result.error);
      await runtime.driveRun(runId);
      const run = await runtime.getRunOrThrow(runId);
      runtime.notify(runId);
      return { gateId: result.nodeExecId, status: run.status };
    }
    case "artifact.list": {
      const artifacts = (await store.listArtifacts(runId))
        .filter((artifact) => input["kind"] === undefined || artifact.kind === input["kind"])
        .filter((artifact) => input["status"] === undefined || artifact.status === input["status"]);
      return { artifacts: artifacts.slice(0, 1000).map(toArtifactSummary) };
    }
    case "artifact.read": {
      const artifact = (await store.listArtifacts(runId)).find((entry) => entry.id === input["artifactId"]);
      if (!artifact) throw new WorkflowActionError("ARTIFACT_NOT_FOUND", String(input["artifactId"]));
      return { artifact: { ...toArtifactSummary(artifact), payload: artifact.payload } };
    }
    case "artifact.pin": {
      const artifact = (await store.listArtifacts(runId)).find((entry) => entry.id === input["artifactId"]);
      if (!artifact) throw new WorkflowActionError("ARTIFACT_NOT_FOUND", String(input["artifactId"]));
      const pinned = input["pinned"] === true;
      const status = pinned ? "pinned" : artifact.status === "pinned" ? "open" : artifact.status;
      await store.putArtifact({ ...artifact, status, updatedAt: clock.nowMs() });
      runtime.notify(runId);
      return { artifactId: artifact.id, status };
    }
    case "artifact.waive": {
      const result = await engine.waiveArtifact({ runId, artifactId: String(input["artifactId"]), callerVerifiedUi: caller.callerVerifiedUi, reason: String(input["reason"]) });
      if (!result.accepted) throw new WorkflowActionError(result.code, result.error);
      const artifact = (await store.listArtifacts(runId)).find((entry) => entry.id === input["artifactId"]);
      await runtime.driveRun(runId);
      runtime.notify(runId);
      return { artifactId: String(input["artifactId"]), status: artifact?.status ?? "waived" };
    }
    case "profile.list": {
      const profiles = profileIds(runtime).map((id) => parseProfile(store.getConfigSync(`profile:${id}`))).filter((profile): profile is CapabilityProfile => profile !== null);
      return { profiles: profiles.slice(0, 64) };
    }
    case "profile.upsert": {
      const profile = input["profile"] as CapabilityProfile;
      store.setConfigSync(`profile:${profile.id}`, profile);
      const ids = profileIds(runtime);
      if (!ids.includes(profile.id)) store.setConfigSync("broker.profile_ids", [...ids, profile.id]);
      runtime.notify();
      return { id: profile.id };
    }
    case "profile.reset_cooldown": {
      const profile = parseProfile(store.getConfigSync(`profile:${String(input["profileId"])}`));
      const poolKey = input["poolKey"] as string | undefined;
      const parsedCooldowns = z.array(CooldownRecordSchema).safeParse(store.getConfigSync(COOLDOWN_CONFIG_KEY));
      const cooldowns = parsedCooldowns.success ? parsedCooldowns.data : [];
      const kept = cooldowns.filter((record) => {
        if (poolKey !== undefined) return record.quotaPoolKey !== poolKey;
        if (profile === null) return true;
        if (profile.quotaPoolKey && record.quotaPoolKey === profile.quotaPoolKey) return false;
        return !profile.modelCascade.some((candidate) => candidate.providerId === record.providerId && candidate.model === record.model);
      });
      const cleared = kept.length !== cooldowns.length;
      if (cleared) store.setConfigSync(COOLDOWN_CONFIG_KEY, kept);
      runtime.notify();
      return { cleared };
    }
    case "policy.get": {
      const projectId = (input["projectId"] as string | undefined) ?? caller.projectId ?? "default";
      const global = runtime.getGlobalPolicy();
      const project = runtime.getProjectPolicy(projectId);
      return { global, project, effective: mergePoliciesMonotonic(global, project) };
    }
    case "policy.update": {      const projectId = String(input["projectId"]);
      const project = input["project"] as ProjectPolicy;
      const global = runtime.getGlobalPolicy();
      const effective = mergePoliciesMonotonic(global, project);
      const loosens = project.allowRelaxation === true ||
        effective.relaxationWarnings.length > 0;
      const verifiedUi = caller.callerVerifiedUi &&
        (caller.kind === "rpc" || caller.kind === "internal");
      if (loosens && !verifiedUi) {
        throw new WorkflowActionError("FORBIDDEN_POLICY_RELAXATION",
          "loosening policy requires a verified client caller");
      }
      store.setConfigSync(`policy:project:${projectId}`, project);
      runtime.notify();
      return { effective };
    }
    case "migration.import_spec_harness": {
      const dryRun = input["dryRun"] !== false;
      if (!dryRun && !(caller.callerVerifiedUi || (caller.kind === "cli" && !caller.threadId))) {
        throw new WorkflowActionError("FORBIDDEN_MIGRATION_WRITE", "a real import requires a verified client or an explicit CLI run outside a thread");
      }
      const result = importSpecHarnessAssets({ store }, {
        ...maybe(input["specHarnessDbPath"] as string | undefined, "specHarnessDbPath"),
        ...maybe(input["projectKey"] as string | undefined, "projectKey"), dryRun });
      if (!dryRun) runtime.notify();
      return result;
    }
    default: throw new WorkflowActionError("UNHANDLED_ACTION", actionName);
  }
}
const TOOL_TEXT_LIMIT = 12_000;
function boundToolText(value: unknown): string {
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value); } catch { text = String(value); }
  return text.length <= TOOL_TEXT_LIMIT ? text : `${text.slice(0, TOOL_TEXT_LIMIT - 24)}\n… [truncated]`;
}
function toolOk(value: unknown): PluginAgentToolResult { return { content: [{ type: "text", text: boundToolText(value) }] }; }
function toolError(code: string, message?: string): PluginAgentToolResult {
  return { content: [{ type: "text", text: boundToolText({ ok: false, code, message: message ?? code }) }], isError: true };
}
function toolErrorFrom(error: unknown): PluginAgentToolResult {
  if (error instanceof WorkflowActionError) return toolError(error.code, error.message);
  return toolError("TOOL_ERROR", error instanceof Error ? error.message : String(error));
}
export function registerWorkflowRpc(bb: BbPluginApi, execute: (actionName: string, input: unknown, caller: ActionCallerContext) => Promise<unknown>): void {
  const handlers: Record<string, (input: unknown, context: ExperimentalPluginRpcHandlerContext) => Promise<unknown>> = {};
  for (const actionName of WORKFLOW_ACTION_NAMES) {
    handlers[toRpcMethodName(actionName)] = (input, context) => execute(actionName, input, rpcCallerContext(context));
  }
  bb.rpc.register(workflowHarnessRpcContract, handlers as never);
}
export function registerWorkflowTools(bb: BbPluginApi, runtime: WorkflowActionRuntime, execute: (actionName: string, input: unknown, caller: ActionCallerContext) => Promise<unknown>): void {
  bb.agents.registerTool({
    name: "wh_call",
    description: "Universal Workflow Harness operator tool for read/operator actions (presets, runs, artifacts, policies, profiles). ui_only_human decisions are refused; use the BB UI for waivers and sign-off.",
    parameters: z.object({ action: z.string().min(1), params: z.record(z.string(), z.unknown()).optional() }),
    async execute(params, ctx) {
      try {
        const action = WORKFLOW_ACTIONS[params.action as WorkflowActionName];
        if (!action) return toolError("UNKNOWN_ACTION", params.action);
        if (action.access === "ui_only_human") return toolError("UI_ONLY_REQUIRES_CLIENT", `${params.action} must be decided in the BB UI`);
        return toolOk(await execute(params.action, params.params ?? {}, agentToolCallerContext(ctx)));
      } catch (error) { return toolErrorFrom(error); }
    },
  });
  bb.agents.registerTool({
    name: "wh_status",
    experimental_alwaysListed: true,
    description: "Inspect the Workflow Harness run bound to this thread (or a named runId).",
    parameters: z.object({ runId: z.string().min(1).optional() }),
    async execute(params, ctx) {
      try {
        const run = params.runId ? await runtime.getRunOrThrow(params.runId) : runtime.findRunByThread(ctx.threadId);
        if (!run) return toolOk({ ok: false, code: "NO_BOUND_RUN" });
        const executions = await runtime.store.listNodeExecutions(run.id);
        return toolOk({ ok: true, run: toRunSummary(run), nodes: executions.slice(-64).map(toNodeSummary) });
      } catch (error) { return toolErrorFrom(error); }
    },
  });
  bb.agents.registerTool({
    name: "wh_submit_node",
    description: "Submit the output for your bound node execution. Requires the exact nodeExecId, visitIndex, attempt, and fence from your prompt.",
    parameters: z.object({ nodeExecId: z.string().min(1), visitIndex: z.number().int().nonnegative(), attempt: z.number().int().nonnegative(), fence: z.number().int().nonnegative(), output: z.unknown() }),
    async execute(params, ctx) {
      try {
        let record: WorkflowNodeExecutionRecord | null = null;
        for (const run of runtime.store.listRunsSync()) {
          const found = runtime.store.listNodeExecutionsSync(run.id).find((entry) => entry.id === params.nodeExecId);
          if (found) { record = found; break; }
        }
        if (!record) return toolError("UNKNOWN_EXECUTION", params.nodeExecId);
        if (record.threadId !== ctx.threadId) return toolError("THREAD_MISMATCH", "this execution belongs to another thread");
        const result = await runtime.engine.submitNodeOutput({ runId: record.runId, nodeExecId: record.id, visitIndex: params.visitIndex, attempt: params.attempt, fence: params.fence, output: params.output });
        if (result.accepted) await runtime.driveRun(record.runId);
        runtime.notify(record.runId);
        return toolOk(result);
      } catch (error) { return toolErrorFrom(error); }
    },
  });
  bb.agents.registerTool({
    name: "wh_request_gate",
    description: "Request a human gate decision (clarification, dispute, or approval) for a run. Disputes open at most once per finding artifact.",
    parameters: z.object({ runId: z.string().min(1).optional(), nodeId: z.string().min(1), visitIndex: z.number().int().nonnegative().optional(), gateKind: z.enum(["clarification", "dispute", "approval"]), payload: z.record(z.string(), z.unknown()).optional() }),
    async execute(params, ctx) {
      try {
        const run = params.runId ? await runtime.getRunOrThrow(params.runId) : runtime.findRunByThread(ctx.threadId);
        if (!run) return toolError("RUN_NOT_FOUND", params.runId ?? ctx.threadId);
        const ownsActiveExecution = runtime.store.listNodeExecutionsSync(run.id).some((record) =>
          record.threadId === ctx.threadId && (record.status === "running" || record.status === "awaiting_human"));
        if (!ownsActiveExecution) return toolError("THREAD_RUN_MISMATCH", "this thread does not own an active execution of the target run");
        const now = runtime.ports.clock.nowMs();
        const payload = params.payload ?? {};
        if (params.gateKind === "dispute") {
          const targetArtifactId = typeof payload["targetArtifactId"] === "string" ? payload["targetArtifactId"] : null;
          if (!targetArtifactId) return toolError("DISPUTE_TARGET_REQUIRED");
          const artifact = (await runtime.store.listArtifacts(run.id)).find((entry) => entry.id === targetArtifactId && entry.kind === "finding");
          if (!artifact) return toolError("UNKNOWN_FINDING", targetArtifactId);
          const finding = parseFindingState(artifact.payload);
          if (!finding || !canOpenDispute(finding)) return toolError("DISPUTE_LIMIT");
          await runtime.store.putArtifact({ ...artifact, status: "open", updatedAt: now, payload: { ...finding, disputeCount: finding.disputeCount + 1, status: "open", updatedAt: now } });
          await runtime.store.appendEvent({ runId: run.id, nodeExecId: artifact.nodeExecId, eventKey: `dispute:${artifact.id}:${finding.disputeCount + 1}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: "dispute", nodeId: params.nodeId, targetArtifactId }, createdAt: now });
          runtime.notify(run.id);
          return toolOk({ recorded: true, runId: run.id, gateKind: "dispute", artifactId: artifact.id });
        }
        const artifactId = `${run.id}:gate_request:${params.gateKind}:${params.nodeId}:${now}`;
        await runtime.store.putArtifact({
          id: artifactId, runId: run.id, nodeExecId: null, kind: "gate_request",
          artifactKey: `request:${params.nodeId}:${params.gateKind}:${now}`, status: "open",
          payload: { gateKind: params.gateKind, nodeId: params.nodeId, ...(params.visitIndex === undefined ? {} : { visitIndex: params.visitIndex }), payload, requestedByThreadId: ctx.threadId, requestedAt: now },
          createdAt: now, updatedAt: now,
        });
        await runtime.store.appendEvent({ runId: run.id, nodeExecId: null, eventKey: `gate_request:${params.gateKind}:${params.nodeId}:${now}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: params.gateKind, nodeId: params.nodeId }, createdAt: now });
        runtime.notify(run.id);
        return toolOk({ recorded: true, runId: run.id, gateKind: params.gateKind, artifactId });
      } catch (error) { return toolErrorFrom(error); }
    },
  });
}
export function createWorkflowActionExecutor(runtime: WorkflowActionRuntime) {
  const execute = (actionName: string, input: unknown, caller: ActionCallerContext): Promise<unknown> => executeAction(runtime, actionName, input, caller);
  return {
    executeAction: execute,
    registerRpc(bb: BbPluginApi): void { registerWorkflowRpc(bb, execute); },
    registerTools(bb: BbPluginApi): void { registerWorkflowTools(bb, runtime, execute); },
  };
}
