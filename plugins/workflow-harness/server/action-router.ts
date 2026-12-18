import { z } from "zod";
import type { BbPluginApi, ExperimentalPluginRpcHandlerContext, PluginAgentToolContext } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS, WORKFLOW_ACTION_NAMES, toRpcMethodName, workflowHarnessRpcContract, type WorkflowActionName } from "../lib/contracts.ts";
import type { WorkflowSpec } from "../lib/compile-spec.ts";
import { CapabilityProfileSchema, type CapabilityProfile, type GateTier, type PresetScope, type WritablePresetScope } from "../lib/domain-types.ts";
import {
  nodeSkills, nodeWorkspaceMode, type WorkflowGraph,
} from "../lib/graph-ir.ts";
import type { SliceRewriteNotice } from "../lib/graph-slice.ts";
import { mergePoliciesMonotonic, validateGraphAgainstPolicy, type EffectivePolicy, type GlobalPolicy, type ProjectPolicy } from "../lib/policy.ts";
import type { PolicyViolation } from "../lib/policy-types.ts";
import { COOLDOWN_CONFIG_KEY, CooldownRecordSchema } from "../kernel/broker.ts";
import type { StepResult, WorkflowEngine } from "../kernel/engine.ts";
import type { KernelPorts, WorkflowArtifactRecord, WorkflowNodeExecutionRecord, WorkflowRunRecord } from "../kernel/ports.ts";
import type { BbCatalogInput, BbCatalogResult } from "./bb-catalog.ts";
import type { SpawnNonceRegistry } from "./bb-adapters.ts";
import type { NodePackStore } from "./node-pack-store.ts";
import type { NodePackRunRequest } from "./node-pack-actions.ts";
import { executeNodePackAction } from "./node-pack-actions.ts";
import { maybe } from "./action-errors.ts";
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
import { WorkflowActionError } from "./action-errors.ts";
export { WorkflowActionError };
export interface ActionCallerContext {
  readonly kind: "rpc" | "cli" | "agent_tool" | "internal"; readonly callerVerifiedUi: boolean;
  readonly threadId?: string | null; readonly projectId?: string | null;
  readonly projectKey?: string | null; readonly cwd?: string | null; readonly repoPath?: string | null;
}
export interface CreateRunFromPresetInput {
  readonly presetId: string; readonly presetScope?: PresetScope;
  readonly projectId?: string; readonly projectKey?: string; readonly hostId?: string;
  readonly environmentId?: string | null; readonly environmentPath?: string; readonly repoPath?: string;
  readonly baseBranch?: string; readonly startFromNodeId?: string; readonly diffBaseRef?: string;
  readonly originThreadId?: string | null;
  readonly title?: string; readonly runInput?: Readonly<Record<string, unknown>>; readonly runId?: string;
}
export type { NodePackRunRequest } from "./node-pack-actions.ts";
export interface WorkflowActionRuntime {
  readonly store: WorkflowSqliteStore; readonly engine: WorkflowEngine;
  readonly presetStore: PresetStore; readonly nodePackStore: NodePackStore;
  readonly ports: KernelPorts; readonly spawnNonces: SpawnNonceRegistry;
  getGlobalPolicy(): GlobalPolicy;
  getProjectPolicy(projectId: string): ProjectPolicy | null;
  getEffectivePolicy(projectId?: string | null): EffectivePolicy;
  /** Live BB discovery for the pickers; absent in minimal harnesses. */
  readCatalog?(input: BbCatalogInput): Promise<BbCatalogResult>;
  /** Resolve the active BB host, or switch to `hostId` when the caller names one. */
  activateHost?(hostId?: string | null): Promise<string>;
  createRunFromPreset(input: CreateRunFromPresetInput): Promise<{
    readonly runId: string; readonly graphHash: string; readonly run: WorkflowRunRecord;
    readonly rewrites?: readonly SliceRewriteNotice[]; readonly requiresDiffBase?: boolean;
    readonly missingGateTiers?: readonly GateTier[];
  }>;
  /** Compile one node into a one-node graph, prove it against policy, and freeze it. */
  runNodePack(input: NodePackRunRequest): Promise<{ readonly runId: string; readonly graphHash: string; readonly run: WorkflowRunRecord }>;
  createDynamicRun(input: {
    readonly projectId: string; readonly environmentPath: string;
    readonly projectKey?: string | undefined; readonly hostId?: string | undefined;
    readonly environmentId?: string | null | undefined; readonly baseBranch?: string | undefined;
    readonly request: string; readonly spec?: WorkflowSpec;
    readonly basePresetId?: string; readonly basePresetScope?: PresetScope;
    readonly startFromNodeId?: string; readonly diffBaseRef?: string;
    readonly originThreadId?: string | null; readonly title?: string | undefined;
    readonly runInput?: Readonly<Record<string, unknown>> | undefined;
  }): Promise<{
    readonly runId: string; readonly graph: WorkflowGraph; readonly graphHash: string;
    readonly violations: readonly PolicyViolation[]; readonly rewrites?: readonly SliceRewriteNotice[];
    readonly missingGateTiers?: readonly GateTier[];
  }>;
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
      ...(effective.gates.holdout ? { holdout: [...effective.gates.holdout] } : {}) } };
}
export function toRunSummary(run: WorkflowRunRecord) {
  return { runId: run.id, title: run.title, status: run.status, presetId: run.presetId,
    presetScope: run.presetScope, graphHash: run.graphHash, graphVersion: run.graphVersion,
    graph: run.graph, originThreadId: run.originThreadId, environmentPath: run.environmentPath,
    projectId: run.projectId, baseBranch: run.baseBranch, baseSha: run.baseSha,
    runInput: run.runInput, createdAt: run.createdAt, updatedAt: run.updatedAt };
}
function outputSummaryOf(output: unknown): string | null {
  if (output === null || output === undefined) return null;
  if (typeof output === "string") return output.slice(0, 4000);
  try { return JSON.stringify(output).slice(0, 4000); } catch { return String(output).slice(0, 4000); }
}
export function toNodeSummary(record: WorkflowNodeExecutionRecord) {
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
  if (actionName.startsWith("node_pack.")) {
    const located = await executeNodePackAction(runtime, actionName, input, {
      threadId: caller.threadId ?? null, projectId: caller.projectId ?? null,
      ...maybe(caller.projectKey ?? runtime.getDefaultProjectKey?.() ?? caller.projectId ?? undefined, "projectKey"),
      ...maybe(caller.repoPath ?? caller.cwd ?? runtime.getDefaultRepoPath?.() ?? undefined, "repoPath") });
    if (located !== null) return located;
    throw new WorkflowActionError("UNHANDLED_ACTION", actionName);
  }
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
      return { presets: resolved.filter((preset) => scope === undefined || preset.scope === scope).slice(0, 256).map((preset) => ({
        id: preset.id, title: preset.title, ...maybe(preset.description, "description"), scope: preset.scope,
        nodeCount: preset.graph.nodes.length,
        // Capped and summary-only: the composer cascades on this with no hover read.
        nodes: preset.graph.nodes.slice(0, 64).map((node) => ({
          id: node.id, label: node.label, ...maybe(node.description, "description"), kind: node.kind,
          profile: node.kind === "agent" ? node.profile : node.kind === "fanout" ? node.child.profile : null,
          workspaceMode: nodeWorkspaceMode(node), skillCount: nodeSkills(node).length, skills: [...nodeSkills(node)] })) })) };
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
      const effective = runtime.getEffectivePolicy(
        (input["projectId"] as string | undefined) ?? caller.projectId ?? null,
      );
      const result = validateGraphAgainstPolicy(input["graph"] as WorkflowGraph, toPolicySnapshot(effective));
      return { ok: result.ok, violations: result.violations.map(violationSummary), warnings: effective.relaxationWarnings.map((warning) => warning.message) };
    }
    case "run.synthesize": {
      const projectId = (input["projectId"] as string | undefined) ?? caller.projectId ?? inputProjectKey ?? presetProjectKey;
      if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
      const targetPath = (input["environmentPath"] as string | undefined) ?? inputRepoPath ?? repoPath;
      if (!targetPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
      const result = await runtime.createDynamicRun({
        projectId, environmentPath: targetPath,
        ...maybe(input["projectKey"] as string | undefined, "projectKey"),
        ...maybe(input["hostId"] as string | undefined, "hostId"),
        ...maybe(input["environmentId"] as string | null | undefined, "environmentId"),
        ...maybe(input["baseBranch"] as string | undefined, "baseBranch"),
        request: String(input["request"]),
        ...maybe(input["spec"] as WorkflowSpec | undefined, "spec"),
        ...maybe(input["basePresetId"] as string | undefined, "basePresetId"),
        ...maybe(input["basePresetScope"] as PresetScope | undefined, "basePresetScope"),
        ...maybe(input["startFromNodeId"] as string | undefined, "startFromNodeId"),
        ...maybe(input["diffBaseRef"] as string | undefined, "diffBaseRef"),
        ...maybe(input["runInput"] as Readonly<Record<string, unknown>> | undefined, "runInput"),
        ...maybe(input["title"] as string | undefined, "title"),
        originThreadId: input["originThreadId"] !== undefined
          ? input["originThreadId"] as string | null : caller.threadId ?? null,
      });
      runtime.notify(result.runId);
      return {
        runId: result.runId, graph: result.graph, graphHash: result.graphHash,
        violations: result.violations.map(violationSummary),
        ...maybe(result.rewrites, "rewrites"),
        ...maybe(result.missingGateTiers?.length ? result.missingGateTiers : undefined, "missingGateTiers"),
      };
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
        ...maybe(input["startFromNodeId"] as string | undefined, "startFromNodeId"),
        ...maybe(input["diffBaseRef"] as string | undefined, "diffBaseRef"),
        originThreadId: input["originThreadId"] !== undefined ? input["originThreadId"] as string | null : caller.threadId ?? null,
        ...maybe(input["title"] as string | undefined, "title"),
        runInput: (input["runInput"] as Readonly<Record<string, unknown>> | undefined) ?? {},
      });
      runtime.notify(result.runId);
      return {
        runId: result.runId, graphHash: result.graphHash, status: result.run.status, graph: result.run.graph,
        ...maybe(result.rewrites, "rewrites"),
        ...maybe(result.requiresDiffBase, "requiresDiffBase"),
        ...maybe(result.missingGateTiers?.length ? result.missingGateTiers : undefined, "missingGateTiers"),
      };
    }
    case "run.approve_graph": {
      // A draft may predate the project's gate configuration. Refresh the frozen
      // policy snapshot while the run is still awaiting approval, so newly
      // configured gates take effect on the graph being approved (#P0-5).
      const draft = await runtime.getRunOrThrow(runId);
      if (draft.status === "awaiting_graph_approval") {
        await store.putRun({
          ...draft, policy: toPolicySnapshot(runtime.getEffectivePolicy(draft.projectId)),
          updatedAt: clock.nowMs() });
      }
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
    case "policy.update": {
      const nextGlobal = input["global"] as GlobalPolicy | undefined;
      const verifiedUi = caller.callerVerifiedUi &&
        (caller.kind === "rpc" || caller.kind === "internal");
      if (nextGlobal !== undefined && (input["scope"] === undefined || input["scope"] === "global")) {
        if (!verifiedUi) {
          throw new WorkflowActionError("FORBIDDEN_GLOBAL_POLICY_UPDATE",
        "updating global policy requires a verified client caller");
        }
        store.setConfigSync("policy:global", nextGlobal);
        runtime.notify();
        return { effective: mergePoliciesMonotonic(nextGlobal, null) };
      }
      const projectId = String(input["projectId"]);
      const project = input["project"] as ProjectPolicy;
      const effective = mergePoliciesMonotonic(runtime.getGlobalPolicy(), project);
      const loosens = project.allowRelaxation === true ||
        effective.relaxationWarnings.length > 0;
      if (loosens && !verifiedUi) {
        throw new WorkflowActionError("FORBIDDEN_POLICY_RELAXATION",
        "loosening policy requires a verified client caller");
      }
      store.setConfigSync(`policy:project:${projectId}`, project);
      runtime.notify();
      return { effective };
    }
    case "catalog.list": {
      if (!runtime.readCatalog) throw new WorkflowActionError("CATALOG_UNAVAILABLE");
      // `null` resolves the active host, so a cold CLI/RPC read never sees the
      // `host_unresolved` sentinel.
      await runtime.activateHost?.(typeof input["hostId"] === "string" ? input["hostId"] : null);
      return runtime.readCatalog(input as BbCatalogInput);
    }
    case "policy.detect_gates": {
      await runtime.activateHost?.(typeof input["hostId"] === "string" ? input["hostId"] : null);
      const detected = await runtime.ports.host.detectProjectGates({ repoPath: String(input["repoPath"]) });
      const tierOf = (tier: "fast" | "milestone" | "holdout") => [
        ...new Set(detected.gates.filter((gate) => gate.tier === tier).flatMap((gate) => [...gate.commands])),
      ].slice(0, 32);
      return { fast: tierOf("fast"), milestone: tierOf("milestone"), holdout: tierOf("holdout"), detectedFrom: [...new Set(detected.gates.map((gate) => gate.source))].slice(0, 16) };
    }
    default: throw new WorkflowActionError("UNHANDLED_ACTION", actionName);
  }
}
export function registerWorkflowRpc(bb: BbPluginApi, execute: (actionName: string, input: unknown, caller: ActionCallerContext) => Promise<unknown>): void {
  const handlers: Record<string, (input: unknown, context: ExperimentalPluginRpcHandlerContext) => Promise<unknown>> = {};
  for (const actionName of WORKFLOW_ACTION_NAMES) {
    handlers[toRpcMethodName(actionName)] = (input, context) => execute(actionName, input, rpcCallerContext(context));
  }
  bb.rpc.register(workflowHarnessRpcContract, handlers as never);
}
