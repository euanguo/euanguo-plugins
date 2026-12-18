import { z } from "zod";
import type { BbPluginApi, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import type { GateTier } from "../lib/domain-types.ts";
import { PresetScopeSchema, RunStatusSchema } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { missingGateTiersForGraph } from "../lib/policy.ts";
import type { WorkflowNodeExecutionRecord } from "../kernel/ports.ts";
import { canOpenDispute, parseFindingState } from "../kernel/reducers/finding-reducer.ts";
import { agentToolCallerContext, executeAction, registerWorkflowRpc, WorkflowActionError, type ActionCallerContext, type WorkflowActionRuntime } from "./action-router.ts";
import * as fmt from "./agent-format.ts";

/** Three task-level operator tools plus the managed-worker trio. */
type Out<A extends keyof typeof WORKFLOW_ACTIONS> = z.infer<(typeof WORKFLOW_ACTIONS)[A]["output"]>;
type Exec = (actionName: string, input: unknown, caller: ActionCallerContext) => Promise<unknown>;
const Format = z.enum(["concise", "detailed"]).optional();
const Section = z.enum(["projects", "providers", "skills", "openspec"]);
const WhInspectInput = z.strictObject({
  target: z.enum(["runs", "run", "presets", "preset", "packs", "pack", "catalog", "artifacts", "artifact", "policy", "profiles"]),
  id: z.string().min(1).optional(), runId: z.string().min(1).optional(), scope: PresetScopeSchema.optional(), status: RunStatusSchema.optional(),
  sections: z.array(Section).min(1).max(4).optional(), query: z.string().trim().min(1).max(120).optional(), limit: z.number().int().min(1).max(50).optional(),
  format: Format, projectId: z.string().min(1).optional(), repoPath: z.string().min(1).optional() });
const WhLaunchInput = z.strictObject({
  mode: z.enum(["preset", "synthesize", "node_pack"]), task: z.string().trim().min(1).max(20_000),
  presetId: z.string().min(1).optional(), presetScope: PresetScopeSchema.optional(), startFromNodeId: z.string().min(1).optional(), diffBaseRef: z.string().min(1).optional(),
  changeId: z.string().min(1).optional(), priorContext: z.string().max(12_000).optional(), packId: z.string().min(1).optional(), nodeId: z.string().min(1).optional(),
  spec: z.record(z.string(), z.unknown()).optional(), title: z.string().trim().min(1).max(160).optional(), runInput: z.record(z.string(), z.unknown()).optional(),
  projectId: z.string().min(1).optional(), repoPath: z.string().min(1).optional(), environmentId: z.string().min(1).optional(), baseBranch: z.string().min(1).optional() });
const GatePatch = z.strictObject({
  fast: z.array(z.string().trim().min(1).max(1000)).max(32).optional(), milestone: z.array(z.string().trim().min(1).max(1000)).max(32).optional(),
  holdout: z.array(z.string().trim().min(1).max(1000)).max(32).optional() });
const WhControlInput = z.strictObject({
  action: z.enum(["start", "pause", "resume", "cancel", "retry_node", "rollback", "detect_gates", "set_project_gates", "save_preset", "delete_preset", "validate_graph", "save_pack", "delete_pack", "pin_artifact", "upsert_profile", "reset_cooldown"]),
  runId: z.string().min(1).optional(), nodeId: z.string().min(1).optional(), visitIndex: z.number().int().nonnegative().optional(), targetSha: z.string().min(1).optional(),
  reason: z.string().max(2000).optional(), id: z.string().min(1).optional(), title: z.string().min(1).max(160).optional(), description: z.string().max(2000).optional(),
  scope: z.enum(["global", "project_external", "project_repo"]).optional(), spec: z.record(z.string(), z.unknown()).optional(), graph: z.record(z.string(), z.unknown()).optional(),
  node: z.record(z.string(), z.unknown()).optional(), executionMode: z.enum(["inline", "harness_run"]).optional(), overwrite: z.boolean().optional(),
  artifactId: z.string().min(1).optional(), pinned: z.boolean().optional(), profile: z.record(z.string(), z.unknown()).optional(), profileId: z.string().min(1).optional(),
  poolKey: z.string().min(1).max(120).optional(), gates: GatePatch.optional(), projectId: z.string().min(1).optional(), repoPath: z.string().min(1).optional() });
const WhStatusInput = z.object({ runId: z.string().min(1).optional(), format: Format });

type CallerWorkspace = { readonly projectId?: string; readonly repoPath?: string };
interface CallerSdk {
  readonly threads?: { readonly get?: (args: { threadId: string }) => Promise<{ readonly environmentId?: string | null } | null> };
  readonly environments?: {
    readonly get?: (args: { environmentId: string }) => Promise<{ readonly path?: string | null } | null>;
    readonly list?: (args: { readonly projectId?: string; readonly limit: number }) => Promise<readonly { readonly id: string; readonly path?: string | null; readonly status?: string | null }[]>;
  };
  readonly projects?: { readonly get?: (args: { projectId: string }) => Promise<{ readonly sources?: readonly { readonly path: string; readonly isDefault?: boolean }[] } | null> };
}
/** Best-effort caller context binding: no opaque IDs required in normal usage. */
export async function resolveCallerWorkspace(bb: BbPluginApi, runtime: WorkflowActionRuntime, ctx: PluginAgentToolContext, overrides: { readonly projectId?: string; readonly repoPath?: string }): Promise<CallerWorkspace> {
  const projectId = overrides.projectId ?? (ctx.projectId || undefined) ?? runtime.getDefaultProjectKey?.() ?? undefined;
  let repoPath = overrides.repoPath;
  if (!repoPath) {
    try {
      const sdk = (bb as unknown as { readonly sdk?: CallerSdk }).sdk;
      let environmentId: string | null | undefined;
      try { environmentId = (await sdk?.threads?.get?.({ threadId: ctx.threadId }))?.environmentId; } catch { /* no thread env */ }
      const list = (args: { readonly projectId?: string; readonly limit: number }) => sdk?.environments?.list?.(args).catch(() => undefined);
      if (environmentId) {
        try { repoPath = (await sdk?.environments?.get?.({ environmentId }))?.path ?? undefined; } catch { /* fall through */ }
        if (!repoPath) repoPath = (await list(projectId === undefined ? { limit: 100 } : { projectId, limit: 100 }))?.find((env) => env.id === environmentId)?.path ?? undefined;
      }
      if (!repoPath && projectId) repoPath = (await list({ projectId, limit: 50 }))?.find((env) => (env.status == null || env.status === "ready") && typeof env.path === "string" && env.path.length > 0)?.path ?? undefined;
      if (!repoPath && projectId) {
        try { const project = await sdk?.projects?.get?.({ projectId }); repoPath = (project?.sources?.find((entry) => entry.isDefault) ?? project?.sources?.[0])?.path; } catch { /* fall through */ }
      }
    } catch { /* fall through */ }
    repoPath = repoPath ?? runtime.getDefaultRepoPath?.() ?? undefined;
  }
  return { ...(projectId === undefined ? {} : { projectId }), ...(repoPath === undefined ? {} : { repoPath }) };
}

const opt = (key: string, value: unknown): Record<string, unknown> => (value === undefined ? {} : { [key]: value });
const capResult = (text: string, isError = false): PluginAgentToolResult => ({ content: [{ type: "text", text: fmt.capText(text) }], ...(isError ? { isError: true } : {}) });
const okText = (text: string) => capResult(text);
const errText = (text: string) => capResult(text, true);
const legacyOk = (value: unknown): PluginAgentToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const legacyError = (code: string, message: string): PluginAgentToolResult => ({ content: [{ type: "text", text: JSON.stringify({ ok: false, code, message: message || code }) }], isError: true });
const stripCode = (code: string, message: string): string => (message.startsWith(`${code}: `) ? message.slice(code.length + 2) : message);
const errorText = (code: string, message: string, hint?: string): string => `Error (${code}): ${stripCode(code, message)}${hint ? `\nHint: ${hint}` : ""}`;
const zodText = (error: z.ZodError): string => errorText("INVALID_INPUT", error.issues.map((issue) => `${issue.path.map(String).join(".") || "params"}: ${issue.message}`).join("; "), "fix the named field; unknown fields are rejected and required fields must be present");
const missing = (field: string, hint: string) => errText(errorText("INVALID_INPUT", `missing required field "${field}"`, hint));
const callerContext = (ctx: PluginAgentToolContext, ws: CallerWorkspace): ActionCallerContext => ({
  ...agentToolCallerContext(ctx), projectId: ws.projectId ?? ctx.projectId ?? null, projectKey: ws.projectId ?? ctx.projectId ?? null, repoPath: ws.repoPath ?? null });
const act = async <A extends keyof typeof WORKFLOW_ACTIONS>(execute: Exec, action: A, input: unknown, caller: ActionCallerContext): Promise<Out<A>> => (await execute(action, input, caller)) as Out<A>;
const matches = (needle: string | undefined, values: readonly unknown[]): boolean => needle === undefined || values.some((value) => String(value ?? "").toLowerCase().includes(needle));

async function hintFor(code: string, runtime: WorkflowActionRuntime, ws: CallerWorkspace): Promise<string | undefined> {
  if (code === "PRESET_NOT_FOUND" || code === "NODE_PACK_NOT_FOUND") {
    const ids = code === "PRESET_NOT_FOUND"
      ? (await runtime.presetStore.listResolvedPresets(ws.projectId, ws.repoPath).catch(() => [])).map((entry) => entry.id)
      : (await runtime.nodePackStore.listResolvedNodePacks(ws.projectId, ws.repoPath).catch(() => [])).map((entry) => entry.id);
    const label = code === "PRESET_NOT_FOUND" ? "presets" : "packs";
    return ids.length > 0 ? `available ${label}: ${ids.join(", ")} — retry with one of these ids or wh_inspect(target="${label}")` : `no ${label} resolved for this project; call wh_inspect(target="${label}")`;
  }
  const hints: Record<string, string> = {
    RUN_NOT_FOUND: `call wh_inspect(target="runs") to find a runId`, ARTIFACT_NOT_FOUND: `call wh_inspect(target="artifacts", runId="...") to list artifact ids`,
    PRESET_NODE_NOT_FOUND: `call wh_inspect(target="preset", id="...") to list available node ids`, INVALID_INPUT: `fix the named field and pass only supported options; use wh_inspect to discover valid ids`,
    FORBIDDEN_POLICY_RELAXATION: `agent tools may only add/tighten project gates; loosening caps, allowRelaxation, protectedGlobs, or uiOnlyGateKinds is UI-only`,
    FORBIDDEN_GLOBAL_POLICY_UPDATE: `global policy is UI-only; ask the human to change it in BB Settings`, UI_ONLY_REQUIRES_CLIENT: `human decisions are UI-only in the BB canvas`,
    POLICY_VIOLATION: `fix the listed policy violations or add missing gate commands with wh_control(action="set_project_gates")`, PROJECT_ID_REQUIRED: `pass projectId or call from a project-bound thread`,
    ENVIRONMENT_PATH_REQUIRED: `pass repoPath or call from a workspace-bound thread`, CLASS_B_SKILL_IN_NODE_PACK: `leaf nodes may only mount atomic skills` };
  return hints[code];
}
async function actionErrorResult(error: unknown, runtime: WorkflowActionRuntime, ws: CallerWorkspace): Promise<PluginAgentToolResult> {
  if (error instanceof z.ZodError) return errText(zodText(error));
  let code = "TOOL_ERROR";
  let message = error instanceof Error ? error.message : String(error);
  if (error instanceof WorkflowActionError) { code = error.code; message = stripCode(code, error.message); }
  else { const match = /^([A-Z][A-Z0-9_]{2,63}): ([\s\S]*)$/u.exec(message); if (match?.[1]) { code = match[1]; message = match[2] ?? message; } }
  return errText(errorText(code, message, await hintFor(code, runtime, ws)));
}
function formatLaunch(run: { readonly id: string; readonly status: string; readonly title: string }, graph: WorkflowGraph, violations: number, missingGateTiers: readonly GateTier[]): string {
  return [`created: ${run.id} [${run.status}]`, `title: ${run.title}`, `entry: ${graph.entryNodeId} | nodes: ${graph.nodes.length} | violations: ${violations}`,
    ...(missingGateTiers.length > 0 ? [`warn: missing project gates [${missingGateTiers.join(", ")}] — run wh_control(action="detect_gates") or click auto-detect in UI before approval`] : []),
    `next: human must approve in BB UI canvas`].join("\n");
}

export function registerWorkflowTools(bb: BbPluginApi, runtime: WorkflowActionRuntime, execute: Exec): void {
  const dataDir = () => runtime.getDataDir?.();
  const prepare = async (ctx: PluginAgentToolContext, p: { readonly projectId?: string | undefined; readonly repoPath?: string | undefined }) => {
    const ws = await resolveCallerWorkspace(bb, runtime, ctx, { ...opt("projectId", p.projectId), ...opt("repoPath", p.repoPath) } as { projectId?: string; repoPath?: string });
    return { ws, caller: callerContext(ctx, ws) };
  };

  bb.agents.registerTool({
    name: "wh_inspect",
    description: "Inspect runs, presets, single-node packs, live BB catalog (providers/models/skills/OpenSpec), artifacts, policy, or profiles. Compact TOON/line text by default; format='detailed' returns full data (spilled to file if >4KB).",
    parameters: WhInspectInput,
    async execute(params, ctx) {
      const parsed = WhInspectInput.safeParse(params);
      if (!parsed.success) return errText(zodText(parsed.error));
      const p = parsed.data;
      const format = p.format ?? "concise";
      const { ws, caller } = await prepare(ctx, p);
      try {
        switch (p.target) {
          case "runs": {
            const result = await act(execute, "run.list", { ...opt("projectId", ws.projectId), ...opt("status", p.status), limit: 100 }, caller);
            const filtered = result.runs.filter((run) => matches(p.query?.toLowerCase(), [run.runId, run.title, run.presetId ?? "dynamic", run.status]));
            return okText(fmt.formatRuns(filtered.slice(0, p.limit ?? 15), filtered.length, format, dataDir()));
          }
          case "run": {
            const runId = p.id ?? p.runId ?? runtime.findRunByThread(ctx.threadId)?.id;
            if (!runId) return missing("runId", `call wh_inspect(target="runs") or pass runId/id`);
            return okText(fmt.formatRun(await act(execute, "run.status", { runId }, caller), format, dataDir()));
          }
          case "presets": {
            const result = await act(execute, "preset.list", opt("scope", p.scope), caller);
            const needle = p.query?.toLowerCase();
            return okText(fmt.formatPresets(result.presets.filter((preset) => matches(needle, [preset.id, preset.title, preset.description, ...preset.nodes.flatMap((node) => [node.id, node.label])])), format, dataDir()));
          }
          case "preset": {
            if (!p.id) return missing("id", `call wh_inspect(target="presets") to list preset ids`);
            return okText(fmt.formatPreset((await act(execute, "preset.get", { id: p.id, ...opt("scope", p.scope) }, caller)).preset, format, dataDir()));
          }
          case "packs": {
            const result = await act(execute, "node_pack.list", p.scope && p.scope !== "dynamic" ? { scope: p.scope } : {}, caller);
            const needle = p.query?.toLowerCase();
            return okText(fmt.formatPacks(result.packs.filter((pack) => matches(needle, [pack.id, pack.title, pack.description, ...pack.skills])), format, dataDir()));
          }
          case "pack": {
            if (!p.id) return missing("id", `call wh_inspect(target="packs") to list pack ids`);
            return okText(fmt.formatPack((await act(execute, "node_pack.get", { id: p.id, ...(p.scope && p.scope !== "dynamic" ? { scope: p.scope } : {}) }, caller)).pack, format, dataDir()));
          }
          case "catalog": {
            const result = await act(execute, "catalog.list", { ...opt("projectId", ws.projectId), ...opt("repoPath", ws.repoPath), ...opt("sections", p.sections), ...opt("skillQuery", p.query), compact: format !== "detailed" }, caller);
            return okText(fmt.formatCatalog(result, { ...opt("sections", p.sections), format, ...opt("projectId", ws.projectId), ...opt("dataDir", dataDir()) } as Parameters<typeof fmt.formatCatalog>[1]));
          }
          case "artifacts": {
            const runId = p.runId ?? p.id ?? runtime.findRunByThread(ctx.threadId)?.id;
            if (!runId) return missing("runId", `pass runId or call wh_inspect(target="runs")`);
            return okText(fmt.formatArtifacts((await act(execute, "artifact.list", { runId }, caller)).artifacts, format, dataDir()));
          }
          case "artifact": {
            const runId = p.runId ?? runtime.findRunByThread(ctx.threadId)?.id;
            if (!runId) return missing("runId", `pass runId for the artifact's run`);
            if (!p.id) return missing("id", `pass id as the artifactId; list ids with wh_inspect(target="artifacts", runId="...")`);
            return okText(fmt.formatArtifact((await act(execute, "artifact.read", { runId, artifactId: p.id }, caller)).artifact, dataDir()));
          }
          case "policy": return okText(fmt.formatPolicy(await act(execute, "policy.get", opt("projectId", ws.projectId), caller), ws.projectId));
          case "profiles": return okText(fmt.formatProfiles(await act(execute, "profile.list", {}, caller)));
        }
      } catch (error) { return actionErrorResult(error, runtime, ws); }
    },
  });

  bb.agents.registerTool({
    name: "wh_launch",
    description: "Draft a workflow run awaiting human UI approval: preset (full or mid-graph via startFromNodeId), custom WorkflowSpec (synthesize), or single-node pack. Current project, workspace, and thread bind automatically.",
    parameters: WhLaunchInput,
    async execute(params, ctx) {
      const parsed = WhLaunchInput.safeParse(params);
      if (!parsed.success) return errText(zodText(parsed.error));
      const p = parsed.data;
      const { ws, caller } = await prepare(ctx, p);
      try {
        const runInput: Record<string, unknown> = { ...(p.runInput ?? {}), task: p.task };
        if (p.changeId !== undefined) runInput["changeId"] = p.changeId;
        if (p.priorContext !== undefined) runInput["priorContext"] = p.priorContext;
        const target = { ...opt("projectId", ws.projectId), ...opt("projectKey", ws.projectId), ...opt("repoPath", ws.repoPath), ...opt("environmentId", p.environmentId), ...opt("baseBranch", p.baseBranch), ...opt("title", p.title), runInput };
        type LaunchResult = { readonly runId: string; readonly graph?: WorkflowGraph; readonly violations?: readonly unknown[]; readonly missingGateTiers?: readonly GateTier[] };
        let result: LaunchResult;
        if (p.mode === "preset") {
          if (!p.presetId) return missing("presetId", `preset mode requires presetId; call wh_inspect(target="presets") to list available presets`);
          result = await act(execute, "run.create", { ...target, presetId: p.presetId, ...opt("presetScope", p.presetScope), ...opt("startFromNodeId", p.startFromNodeId), ...opt("diffBaseRef", p.diffBaseRef) }, caller) as LaunchResult;
        } else if (p.mode === "synthesize") {
          result = await act(execute, "run.synthesize", { ...target, request: p.task, ...opt("spec", p.spec), ...opt("basePresetId", p.presetId), ...opt("basePresetScope", p.presetScope), ...opt("startFromNodeId", p.startFromNodeId), ...opt("diffBaseRef", p.diffBaseRef) }, caller) as LaunchResult;
        } else {
          if (!p.packId && !(p.presetId && p.nodeId)) return missing("packId", `node_pack mode requires packId (stored pack) or presetId + nodeId (lifted node); list options with wh_inspect(target="packs") or wh_inspect(target="preset", id="...")`);
          const input: Record<string, unknown> = { ...opt("projectId", ws.projectId), ...opt("projectKey", ws.projectId), ...opt("repoPath", ws.repoPath), ...opt("environmentId", p.environmentId), ...opt("baseBranch", p.baseBranch), ...opt("title", p.title), task: p.task, runInput };
          if (p.packId) { input["id"] = p.packId; if (p.presetScope && p.presetScope !== "dynamic") input["scope"] = p.presetScope; }
          else input["fromPreset"] = { presetId: p.presetId, ...opt("presetScope", p.presetScope), nodeId: p.nodeId };
          result = await act(execute, "node_pack.run", input, caller) as LaunchResult;
        }
        const run = await runtime.getRunOrThrow(result.runId);
        const graph = result.graph ?? run.graph;
        return okText(formatLaunch(run, graph, result.violations?.length ?? 0, result.missingGateTiers ?? missingGateTiersForGraph(graph, run.policy)));
      } catch (error) { return actionErrorResult(error, runtime, ws); }
    },
  });

  bb.agents.registerTool({
    name: "wh_control",
    description: "Control a run (start/pause/resume/cancel/retry_node/rollback), detect or populate project gates, validate graphs, or manage writable presets/packs/profiles. Approvals, P0 waivers, and policy relaxation are UI-only.",
    parameters: WhControlInput,
    async execute(params, ctx) {
      const parsed = WhControlInput.safeParse(params);
      if (!parsed.success) return errText(zodText(parsed.error));
      const p = parsed.data;
      const { ws, caller } = await prepare(ctx, p);
      try {
        switch (p.action) {
          case "start": case "pause": case "resume": case "cancel": {
            if (!p.runId) return missing("runId", `call wh_inspect(target="runs") to find a runId`);
            const names = { start: "run.start", pause: "run.pause", resume: "run.resume", cancel: "run.cancel" } as const;
            return okText(`run ${p.runId}: ${(await act(execute, names[p.action], { runId: p.runId, ...(p.action === "pause" || p.action === "cancel" ? opt("reason", p.reason) : {}) }, caller)).status}`);
          }
          case "retry_node": {
            if (!p.runId) return missing("runId", `call wh_inspect(target="runs") to find a runId`);
            if (!p.nodeId) return missing("nodeId", `call wh_inspect(target="run", id="${p.runId}") to see node ids`);
            const result = await act(execute, "run.retry_node", { runId: p.runId, nodeId: p.nodeId, ...opt("visitIndex", p.visitIndex), ...opt("reason", p.reason) }, caller);
            return okText(`run ${p.runId}: retry_node ${result.accepted ? "accepted" : "rejected"}${result.nodeExecId ? ` (${result.nodeExecId})` : ""}`);
          }
          case "rollback": {
            if (!p.runId) return missing("runId", `call wh_inspect(target="runs") to find a runId`);
            const result = await act(execute, "run.rollback", { runId: p.runId, ...opt("targetSha", p.targetSha) }, caller);
            return okText(`run ${p.runId}: ${result.status}${result.headSha ? ` @ ${result.headSha.slice(0, 8)}` : ""}`);
          }
          case "detect_gates": {
            const repoPath = p.repoPath ?? ws.repoPath;
            if (!repoPath) return missing("repoPath", `pass repoPath="/path/to/repo" or call from a workspace-bound thread`);
            const result = await act(execute, "policy.detect_gates", { repoPath }, caller);
            return okText(`gates_detected: fast=[${result.fast.join(", ")}] | milestone=[${result.milestone.join(", ")}] | holdout=[${result.holdout.join(", ")}] | from=[${result.detectedFrom.join(", ")}]`);
          }
          case "set_project_gates": {
            if (!p.gates) return missing("gates", `pass gates={fast?, milestone?, holdout?} with command arrays; caps/protectedGlobs/uiOnlyGateKinds are never modified`);
            const projectId = ws.projectId;
            if (!projectId) return missing("projectId", `pass projectId or call from a project-bound thread`);
            const bundle = await act(execute, "policy.get", { projectId }, caller);
            const existingProject = (bundle.project ?? {}) as Record<string, unknown>;
            const existingGates = (existingProject["gates"] ?? {}) as Record<string, readonly string[] | undefined>;
            const provided: Record<string, string[]> = {};
            for (const tier of ["fast", "milestone", "holdout"] as const) {
              const value = p.gates[tier];
              if (value === undefined) continue;
              if (value.length === 0 && (existingGates[tier] ?? bundle.effective.gates[tier] ?? []).length > 0) return errText(errorText("FORBIDDEN_POLICY_RELAXATION", `cannot clear configured ${tier} gate commands from an agent tool`, `agent tools can only add or tighten project gates; edit policy in the BB UI`));
              provided[tier] = value;
            }
            if (Object.keys(provided).length === 0) return missing("gates", `pass at least one of fast, milestone, or holdout`);
            const gates = (await act(execute, "policy.update", { projectId, project: { ...existingProject, gates: { ...existingGates, ...provided } } }, caller)).effective.gates;
            return okText(`project_gates_set: fast=[${(gates.fast ?? []).join(", ")}] | milestone=[${(gates.milestone ?? []).join(", ")}] | holdout=[${(gates.holdout ?? []).join(", ")}]`);
          }
          case "save_preset": {
            if (!p.id) return missing("id", `pass a preset id matching ^[a-z][a-z0-9_-]{0,47}$`);
            if (!p.title) return missing("title", `pass a title`);
            if (!p.scope) return missing("scope", `scope must be one of global, project_external, project_repo`);
            if (!p.spec) return missing("spec", `pass a WorkflowSpec object`);
            const result = await act(execute, "preset.save", { id: p.id, title: p.title, scope: p.scope, spec: p.spec, ...opt("description", p.description), ...opt("overwrite", p.overwrite) }, caller);
            return okText(`preset_saved: ${result.id} [${result.scope}]`);
          }
          case "delete_preset": {
            if (!p.id) return missing("id", `pass the preset id`);
            if (!p.scope) return missing("scope", `scope must be one of global, project_external, project_repo`);
            return okText(`preset_deleted: ${p.id} [${p.scope}] (deleted=${(await act(execute, "preset.delete", { id: p.id, scope: p.scope }, caller)).deleted})`);
          }
          case "validate_graph": {
            if (!p.graph) return missing("graph", `pass a WorkflowGraph object`);
            const result = await act(execute, "preset.validate", { graph: p.graph, ...opt("projectId", ws.projectId) }, caller);
            if (result.ok) return okText(`graph_valid: ok (0 violations)${result.warnings.length > 0 ? `\nwarnings(${result.warnings.length}): ${result.warnings.join("; ")}` : ""}`);
            return okText([`graph_invalid: ${result.violations.length} violation(s)`, ...result.violations.slice(0, 10).map((violation) => `  - ${violation.code}: ${violation.message}`), `next: fix and re-run wh_control(action="validate_graph")`].join("\n"));
          }
          case "save_pack": {
            if (!p.id) return missing("id", `pass a pack id matching ^[a-z][a-z0-9_-]{0,47}$`);
            if (!p.title) return missing("title", `pass a title`);
            if (!p.scope) return missing("scope", `scope must be one of global, project_external, project_repo`);
            if (!p.executionMode) return missing("executionMode", `executionMode must be inline or harness_run`);
            if (!p.node) return missing("node", `pass a NodePack node object`);
            const result = await act(execute, "node_pack.save", { id: p.id, title: p.title, scope: p.scope, executionMode: p.executionMode, node: p.node, ...opt("description", p.description), ...opt("overwrite", p.overwrite) }, caller);
            return okText(`pack_saved: ${result.id} [${result.scope}]`);
          }
          case "delete_pack": {
            if (!p.id) return missing("id", `pass the pack id`);
            if (!p.scope) return missing("scope", `scope must be one of global, project_external, project_repo`);
            return okText(`pack_deleted: ${p.id} [${p.scope}] (deleted=${(await act(execute, "node_pack.delete", { id: p.id, scope: p.scope }, caller)).deleted})`);
          }
          case "pin_artifact": {
            if (!p.runId) return missing("runId", `call wh_inspect(target="runs") to find a runId`);
            if (!p.artifactId) return missing("artifactId", `call wh_inspect(target="artifacts", runId="${p.runId}") to list artifact ids`);
            const result = await act(execute, "artifact.pin", { runId: p.runId, artifactId: p.artifactId, pinned: p.pinned ?? true }, caller);
            return okText(`artifact ${result.artifactId}: ${result.status}`);
          }
          case "upsert_profile": {
            if (!p.profile) return missing("profile", `pass a full CapabilityProfile object`);
            return okText(`profile_saved: ${(await act(execute, "profile.upsert", { profile: p.profile }, caller)).id}`);
          }
          case "reset_cooldown": {
            if (!p.profileId) return missing("profileId", `call wh_inspect(target="profiles") to list profile ids`);
            return okText(`cooldown_cleared: ${(await act(execute, "profile.reset_cooldown", { profileId: p.profileId, ...opt("poolKey", p.poolKey) }, caller)).cleared}`);
          }
        }
      } catch (error) { return actionErrorResult(error, runtime, ws); }
    },
  });

  bb.agents.registerTool({
    name: "wh_status", experimental_alwaysListed: true,
    description: "Inspect the Workflow Harness run bound to this thread (or a named runId).",
    parameters: WhStatusInput,
    async execute(params, ctx) {
      const parsed = WhStatusInput.safeParse(params);
      if (!parsed.success) return errText(zodText(parsed.error));
      const { ws, caller } = await prepare(ctx, {});
      try {
        const runId = parsed.data.runId ?? runtime.findRunByThread(ctx.threadId)?.id;
        if (!runId) return errText(errorText("NO_BOUND_RUN", "no run is bound to this thread", `pass runId or call wh_inspect(target="runs")`));
        return okText(fmt.formatRun(await act(execute, "run.status", { runId }, caller), parsed.data.format ?? "concise", dataDir()));
      } catch (error) { return actionErrorResult(error, runtime, ws); }
    },
  });

  bb.agents.registerTool({
    name: "wh_submit_node",
    description: "Submit the output for your bound node execution. Requires the exact nodeExecId, visitIndex, attempt, and fence from your prompt.",
    parameters: z.object({ nodeExecId: z.string().min(1), visitIndex: z.number().int().nonnegative(), attempt: z.number().int().nonnegative(), fence: z.number().int().nonnegative(), output: z.unknown() }),
    async execute(params, ctx) {
      try {
        let record: WorkflowNodeExecutionRecord | null = null;
        for (const run of runtime.store.listRunsSync()) { const found = runtime.store.listNodeExecutionsSync(run.id).find((entry) => entry.id === params.nodeExecId); if (found) { record = found; break; } }
        if (!record) return legacyError("UNKNOWN_EXECUTION", params.nodeExecId);
        if (record.threadId !== ctx.threadId) return legacyError("THREAD_MISMATCH", "this execution belongs to another thread");
        const result = await runtime.engine.submitNodeOutput({ runId: record.runId, nodeExecId: record.id, visitIndex: params.visitIndex, attempt: params.attempt, fence: params.fence, output: params.output });
        if (result.accepted || result.status === "failed") await runtime.driveRun(record.runId);
        runtime.notify(record.runId);
        return legacyOk(result);
      } catch (error) { return legacyError(error instanceof WorkflowActionError ? error.code : "TOOL_ERROR", error instanceof Error ? error.message : String(error)); }
    },
  });

  bb.agents.registerTool({
    name: "wh_request_gate",
    description: "Request a human gate decision (clarification, dispute, or approval) for a run. Disputes open at most once per finding artifact.",
    parameters: z.object({ runId: z.string().min(1).optional(), nodeId: z.string().min(1), visitIndex: z.number().int().nonnegative().optional(), gateKind: z.enum(["clarification", "dispute", "approval"]), payload: z.record(z.string(), z.unknown()).optional() }),
    async execute(params, ctx) {
      try {
        const run = params.runId ? await runtime.getRunOrThrow(params.runId) : runtime.findRunByThread(ctx.threadId);
        if (!run) return legacyError("RUN_NOT_FOUND", params.runId ?? ctx.threadId);
        if (!runtime.store.listNodeExecutionsSync(run.id).some((record) => record.threadId === ctx.threadId && (record.status === "running" || record.status === "awaiting_human"))) return legacyError("THREAD_RUN_MISMATCH", "this thread does not own an active execution of the target run");
        const now = runtime.ports.clock.nowMs();
        const payload = params.payload ?? {};
        if (params.gateKind === "dispute") {
          const targetArtifactId = typeof payload["targetArtifactId"] === "string" ? payload["targetArtifactId"] : null;
          if (!targetArtifactId) return legacyError("DISPUTE_TARGET_REQUIRED", "targetArtifactId is required");
          const artifact = (await runtime.store.listArtifacts(run.id)).find((entry) => entry.id === targetArtifactId && entry.kind === "finding");
          if (!artifact) return legacyError("UNKNOWN_FINDING", targetArtifactId);
          const finding = parseFindingState(artifact.payload);
          if (!finding || !canOpenDispute(finding)) return legacyError("DISPUTE_LIMIT", "dispute limit reached");
          await runtime.store.putArtifact({ ...artifact, status: "open", updatedAt: now, payload: { ...finding, disputeCount: finding.disputeCount + 1, status: "open", updatedAt: now } });
          await runtime.store.appendEvent({ runId: run.id, nodeExecId: artifact.nodeExecId, eventKey: `dispute:${artifact.id}:${finding.disputeCount + 1}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: "dispute", nodeId: params.nodeId, targetArtifactId }, createdAt: now });
          runtime.notify(run.id);
          return legacyOk({ recorded: true, runId: run.id, gateKind: "dispute", artifactId: artifact.id });
        }
        const artifactId = `${run.id}:gate_request:${params.gateKind}:${params.nodeId}:${now}`;
        await runtime.store.putArtifact({ id: artifactId, runId: run.id, nodeExecId: null, kind: "gate_request", artifactKey: `request:${params.nodeId}:${params.gateKind}:${now}`, status: "open",
          payload: { gateKind: params.gateKind, nodeId: params.nodeId, ...(params.visitIndex === undefined ? {} : { visitIndex: params.visitIndex }), payload, requestedByThreadId: ctx.threadId, requestedAt: now }, createdAt: now, updatedAt: now });
        await runtime.store.appendEvent({ runId: run.id, nodeExecId: null, eventKey: `gate_request:${params.gateKind}:${params.nodeId}:${now}`, eventType: "gate_requested", actor: `thread:${ctx.threadId}`, payload: { gateKind: params.gateKind, nodeId: params.nodeId }, createdAt: now });
        runtime.notify(run.id);
        return legacyOk({ recorded: true, runId: run.id, gateKind: params.gateKind, artifactId });
      } catch (error) { return legacyError(error instanceof WorkflowActionError ? error.code : "TOOL_ERROR", error instanceof Error ? error.message : String(error)); }
    },
  });
}

export function createWorkflowActionExecutor(runtime: WorkflowActionRuntime) {
  const execute: Exec = (actionName, input, caller) => executeAction(runtime, actionName, input, caller);
  return { executeAction: execute, registerRpc(bb: BbPluginApi): void { registerWorkflowRpc(bb, execute); }, registerTools(bb: BbPluginApi): void { registerWorkflowTools(bb, runtime, execute); } };
}
