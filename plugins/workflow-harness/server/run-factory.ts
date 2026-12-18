import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { WorkflowSpecSchema, compileWorkflowSpec, type WorkflowSpec } from "../lib/compile-spec.ts";
import type { PresetScope, GateTier } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { sliceGraphFromEntry, type SliceRewriteNotice } from "../lib/graph-slice.ts";
import {
  assertNodePackAtomicSkills, compileLiftedNodeToGraph, compileNodePackToGraph,
  type WorkflowNodePack,
} from "../lib/node-pack.ts";
import type { EffectivePolicy, PolicyViolation } from "../lib/policy.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import {
  toPolicySnapshot, WorkflowActionError, type CreateRunFromPresetInput, type NodePackRunRequest,
} from "./action-router.ts";
import type { NodePackStore } from "./node-pack-store.ts";
import type { PresetStore } from "./preset-store.ts";
import { resolveRunTarget, type ResolvedRunTarget } from "./run-target.ts";

/** Run draft factories for presets, single-node packs, and AI-synthesized specs. */
export interface RunFactoryDeps {
  readonly bb: BbPluginApi;
  readonly presetStore: PresetStore;
  readonly nodePackStore: NodePackStore;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly resolveHostId: () => Promise<string>;
  readonly persistDraftRun: (input: {
    readonly graph: WorkflowGraph; readonly title: string;
    readonly presetId: string | null; readonly presetScope: PresetScope;
    readonly projectId: string; readonly projectKey: string;
    readonly target: ResolvedRunTarget; readonly originThreadId: string | null;
    readonly runInput: Readonly<Record<string, unknown>>; readonly runId?: string;
    readonly enforcePolicy?: boolean;
  }) => Promise<{ runId: string; graphHash: string; run: WorkflowRunRecord; violations: readonly PolicyViolation[]; missingGateTiers: readonly GateTier[] }>;
}

function applyMidGraphSlice(input: {
  readonly baseGraph: WorkflowGraph; readonly startFromNodeId?: string;
  readonly policy: ReturnType<typeof toPolicySnapshot>;
  readonly runInput: Record<string, unknown>;
}): { graph: WorkflowGraph; rewrites?: readonly SliceRewriteNotice[]; requiresDiffBase?: boolean } {
  if (!input.startFromNodeId || input.startFromNodeId === input.baseGraph.entryNodeId) {
    return { graph: input.baseGraph };
  }
  const sliced = sliceGraphFromEntry(input.baseGraph, input.startFromNodeId, input.policy);
  if (!sliced.ok) throw new WorkflowActionError("INVALID_ENTRY_NODE", `${sliced.reason}: ${sliced.message}`);
  input.runInput["_midGraph"] = true;
  input.runInput["_startFromNodeId"] = input.startFromNodeId;
  input.runInput["_prunedCount"] = sliced.prunedNodeIds.length;
  if (sliced.rewrites.length > 0) input.runInput["_sliceRewrites"] = sliced.rewrites;
  return { graph: sliced.graph, rewrites: sliced.rewrites, requiresDiffBase: sliced.requiresDiffBase };
}

export function createRunFactories(deps: RunFactoryDeps) {
  async function createRunFromPreset(input: CreateRunFromPresetInput) {
    const projectId = input.projectId ?? input.projectKey;
    if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
    const projectKey = input.projectKey ?? projectId;
    const target = await resolveRunTarget(deps.bb, {
      projectId, ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.environmentPath === undefined ? {} : { environmentPath: input.environmentPath }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, deps.resolveHostId);
    if (!target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const preset = await deps.presetStore.getPreset(input.presetId, {
      ...(input.presetScope === undefined ? {} : { scope: input.presetScope }),
      projectKey, repoPath: target.environmentPath });
    if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", input.presetId);
    const runInput: Record<string, unknown> = { ...(input.runInput ?? {}) };
    if (input.diffBaseRef) runInput["diffBaseRef"] = input.diffBaseRef;
    const sliced = applyMidGraphSlice({
      baseGraph: preset.graph, ...(input.startFromNodeId ? { startFromNodeId: input.startFromNodeId } : {}),
      policy: toPolicySnapshot(deps.getEffectivePolicy(projectId)), runInput,
    });
    const startNode = input.startFromNodeId ? preset.graph.nodes.find((n) => n.id === input.startFromNodeId) : undefined;
    const title = input.title ?? (startNode && input.startFromNodeId !== preset.graph.entryNodeId
      ? `${preset.title} · 从 ${startNode.label} 起`.slice(0, 160) : preset.title);
    const created = await deps.persistDraftRun({
      graph: sliced.graph, title, presetId: preset.id, presetScope: preset.scope,
      projectId, projectKey, target, originThreadId: input.originThreadId ?? null, runInput,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
    });
    return {
      ...created,
      ...(sliced.rewrites === undefined ? {} : { rewrites: sliced.rewrites }),
      ...(sliced.requiresDiffBase === undefined ? {} : { requiresDiffBase: sliced.requiresDiffBase }),
      ...(created.missingGateTiers.length === 0 ? {} : { missingGateTiers: created.missingGateTiers }),
    };
  }

  async function runNodePack(input: NodePackRunRequest) {
    const projectId = input.projectId;
    if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
    const projectKey = input.projectKey ?? projectId;
    const target = await resolveRunTarget(deps.bb, {
      projectId, ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.environmentPath === undefined ? {} : { environmentPath: input.environmentPath }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, deps.resolveHostId);
    if (!target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const lookup = { projectKey, repoPath: target.environmentPath };
    let graph: WorkflowGraph;
    let title: string;
    if (input.fromPreset) {
      const preset = await deps.presetStore.getPreset(input.fromPreset.presetId, {
        ...(input.fromPreset.presetScope === undefined ? {} : { scope: input.fromPreset.presetScope }), ...lookup });
      if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", input.fromPreset.presetId);
      const node = preset.graph.nodes.find((entry) => entry.id === input.fromPreset?.nodeId);
      if (!node) throw new WorkflowActionError("PRESET_NODE_NOT_FOUND", input.fromPreset.nodeId);
      if (node.kind !== "agent" && node.kind !== "fanout") throw new WorkflowActionError("NODE_PACK_NODE_NOT_RUNNABLE", `${node.id} is a ${node.kind}`);
      assertNodePackAtomicSkills(node);
      graph = compileLiftedNodeToGraph(preset, node);
      title = graph.title;
    } else {
      const pack = await deps.nodePackStore.getNodePack(String(input.id), {
        ...(input.scope === undefined ? {} : { scope: input.scope }), ...lookup });
      if (!pack) throw new WorkflowActionError("NODE_PACK_NOT_FOUND", String(input.id));
      assertNodePackAtomicSkills(pack.node);
      const doc: WorkflowNodePack = {
        schemaVersion: 1, id: pack.id, title: pack.title,
        ...(pack.description === undefined ? {} : { description: pack.description }),
        executionMode: pack.executionMode, node: pack.node,
      };
      graph = compileNodePackToGraph(doc);
      title = pack.title;
    }
    const runInput = { ...(input.runInput ?? {}), ...(input.task === undefined ? {} : { task: input.task }) };
    return deps.persistDraftRun({
      graph, title: input.title ?? title, presetId: null, presetScope: "dynamic",
      projectId, projectKey, target, originThreadId: input.originThreadId ?? null, runInput,
    });
  }

  async function createDynamicRun(input: {
    readonly projectId: string; readonly environmentPath: string;
    readonly projectKey?: string | undefined; readonly hostId?: string | undefined;
    readonly environmentId?: string | null | undefined; readonly baseBranch?: string | undefined;
    readonly request: string; readonly spec?: WorkflowSpec;
    readonly basePresetId?: string; readonly basePresetScope?: PresetScope;
    readonly startFromNodeId?: string; readonly diffBaseRef?: string;
    readonly originThreadId?: string | null; readonly title?: string | undefined;
    readonly runInput?: Readonly<Record<string, unknown>> | undefined;
  }) {
    const target = await resolveRunTarget(deps.bb, {
      projectId: input.projectId, environmentPath: input.environmentPath,
      ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, deps.resolveHostId);
    if (!target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const short = input.request.length > 80 ? `${input.request.slice(0, 77)}...` : input.request;
    let baseGraph: WorkflowGraph;
    let title: string;
    if (input.spec) {
      baseGraph = compileWorkflowSpec(WorkflowSpecSchema.parse(input.spec));
      title = baseGraph.title;
    } else if (input.basePresetId) {
      const preset = await deps.presetStore.getPreset(input.basePresetId, {
        ...(input.basePresetScope === undefined ? {} : { scope: input.basePresetScope }),
        projectKey: input.projectId, repoPath: target.environmentPath });
      if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", input.basePresetId);
      baseGraph = preset.graph;
      title = `${preset.title}: ${short}`.slice(0, 160);
    } else {
      const all = await deps.presetStore.listResolvedPresets(input.projectId, target.environmentPath);
      const picked = all.find((entry) => entry.id === "poteto-engineering") ?? all[0];
      if (!picked) throw new WorkflowActionError("PRESET_NOT_FOUND", "default");
      baseGraph = picked.graph;
      title = `Synthesized: ${short}`.slice(0, 160);
    }
    const runInput: Record<string, unknown> = {
      ...(input.runInput ?? {}), task: input.request, request: input.request };
    if (input.diffBaseRef) runInput["diffBaseRef"] = input.diffBaseRef;
    const sliced = applyMidGraphSlice({
      baseGraph, ...(input.startFromNodeId ? { startFromNodeId: input.startFromNodeId } : {}),
      policy: toPolicySnapshot(deps.getEffectivePolicy(input.projectId)), runInput,
    });
    const created = await deps.persistDraftRun({
      graph: sliced.graph, title: input.title ?? title, presetId: null, presetScope: "dynamic",
      projectId: input.projectId, projectKey: input.projectKey ?? input.projectId, target,
      originThreadId: input.originThreadId ?? null, runInput, enforcePolicy: false,
    });
    return {
      runId: created.runId, graph: sliced.graph, graphHash: created.graphHash, violations: created.violations,
      ...(sliced.rewrites === undefined ? {} : { rewrites: sliced.rewrites }),
      ...(created.missingGateTiers.length === 0 ? {} : { missingGateTiers: created.missingGateTiers }),
    };
  }

  return { createRunFromPreset, runNodePack, createDynamicRun };
}
