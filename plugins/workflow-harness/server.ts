import type { BbPluginApi, PluginAgentConfiguration, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { canonicalJsonStringify } from "./lib/canonical-json.ts";
import { SKELETON_PRESET_IDS, WorkflowSpecSchema, compileWorkflowSpec, type SkeletonId } from "./lib/compile-spec.ts";
import { DEFAULT_CAPABILITY_PROFILES, DEFAULT_PROFILE_IDS } from "./lib/default-profiles.ts";
import {
  DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, ProjectPolicySchema, mergePoliciesMonotonic,
  validateGraphAgainstPolicy, type EffectivePolicy, type GlobalPolicy, type PolicyViolation,
  type ProjectPolicy,
} from "./lib/policy.ts";
import type { PresetScope } from "./lib/domain-types.ts";
import { createWorkflowEngine, type WorkflowEngine } from "./kernel/engine.ts";
import type {
  ClockPort, HashPort, KernelPorts, LoggerPort, WorkflowHostPort, WorkflowNodeExecutionRecord,
  WorkflowRunRecord, WorkflowSkillPort, WorkflowThreadPort,
} from "./kernel/ports.ts";
import {
  createClockPort, createHashPort, createHostPort, createLoggerPort, createSkillPort,
  createSpawnNonceRegistry, createThreadPort, type SpawnNonceBinding, type SpawnNonceRegistry,
} from "./server/bb-adapters.ts";
import { createWorkflowActionExecutor } from "./server/agent-tools.ts";
import { readBbCatalog, type BbCatalogInput } from "./server/bb-catalog.ts";
import {
  toPolicySnapshot, WorkflowActionError, type ActionCallerContext,
  type CreateRunFromPresetInput, type WorkflowActionRuntime,
} from "./server/action-router.ts";
import { registerWorkflowCli } from "./server/cli-register.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "./server/migrations.ts";
import { createPresetStore, type PresetStore } from "./server/preset-store.ts";
import { createNodePackStore, type NodePackStore } from "./server/node-pack-store.ts";
import { createWorkflowMentionProvider } from "./server/mention-provider.ts";
import { resolveRunTarget, type ResolvedRunTarget } from "./server/run-target.ts";
import type { NodePackRunRequest } from "./server/node-pack-actions.ts";
import {
  assertNodePackAtomicSkills,
  compileLiftedNodeToGraph,
  compileNodePackToGraph,
  type WorkflowNodePack,
} from "./lib/node-pack.ts";
import type { WorkflowGraph } from "./lib/graph-ir.ts";
import { createWorkflowSqliteStore, type SqlDatabaseLike, type WorkflowSqliteStore } from "./server/store-sqlite.ts";
/** Server entry: store, presets, adapters, engine, actions, events. */
export interface CreateWorkflowServerRuntimeOptions {
  readonly bb: BbPluginApi; readonly db?: SqlDatabaseLike; readonly dataDir?: string;
  readonly host?: WorkflowHostPort; readonly threads?: WorkflowThreadPort;
  readonly skills?: WorkflowSkillPort; readonly clock?: ClockPort; readonly hash?: HashPort;
  readonly logger?: LoggerPort; readonly startupReconcileDelayMs?: number;
  readonly defaultHostId?: string; readonly registerSurfaces?: boolean;
}
export interface WorkflowServerRuntime extends WorkflowActionRuntime {
  readonly engine: WorkflowEngine; readonly presetStore: PresetStore;
  readonly nodePackStore: NodePackStore;
  readonly ports: KernelPorts; readonly spawnNonces: SpawnNonceRegistry;
  executeAction(actionName: string, input: unknown, caller: ActionCallerContext): Promise<unknown>;
  handleThreadSettled(input: { readonly threadId: string; readonly output: unknown; readonly nonce?: string }): Promise<void>;
  handleThreadFailed(input: { readonly threadId: string; readonly error?: string }): Promise<void>;
  configureAgent(ctx: PluginAgentConfigurationContext): PluginAgentConfiguration;
  issueSpawnNonce(binding: SpawnNonceBinding, nonce?: string): string;
  dispose(): void;
}
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set(["running", "awaiting_human", "blocked", "paused"]);
const TOMBSTONE_KEY = "managed_threads.tombstones";
const MAX_TRACKED = 2_000;
const READONLY_TOOLS = ["wh_status"] as const;
const MANAGED_TOOLS = ["wh_status", "wh_submit_node", "wh_request_gate"] as const;
function seedDefaults(store: WorkflowSqliteStore): void {
  if (store.getConfigSync("policy:global") === null) store.setConfigSync("policy:global", DEFAULT_GLOBAL_POLICY);
  for (const profile of DEFAULT_CAPABILITY_PROFILES) {
    if (store.getConfigSync(`profile:${profile.id}`) === null) store.setConfigSync(`profile:${profile.id}`, profile);
  }
  if (!Array.isArray(store.getConfigSync("broker.profile_ids"))) store.setConfigSync("broker.profile_ids", [...DEFAULT_PROFILE_IDS]);
}
function executionForBinding(store: WorkflowSqliteStore, binding: SpawnNonceBinding): WorkflowNodeExecutionRecord | null {
  const run = store.getRunSync(binding.runId);
  return run ? store.listNodeExecutionsSync(run.id).find((record) => record.id === binding.nodeExecId) ?? null : null;
}
export function createWorkflowServerRuntime(options: CreateWorkflowServerRuntimeOptions): WorkflowServerRuntime {
  const { bb } = options;
  const db = options.db ?? (bb.storage.database() as unknown as SqlDatabaseLike);
  bb.storage.migrate(db as never, [...WORKFLOW_HARNESS_MIGRATIONS]);
  const store = createWorkflowSqliteStore(db);
  const dataDir = options.dataDir ?? bb.storage.experimental_directory();
  let hostId = options.defaultHostId ?? "host_unresolved";
  let hostResolved = options.defaultHostId !== undefined;
  const spawnNonces = createSpawnNonceRegistry();
  const host = options.host ?? createHostPort(bb, { getHostId: () => hostId });
  const threads = options.threads ?? createThreadPort(bb, { spawnNonces, getHostId: () => hostId });
  const skills = options.skills ?? createSkillPort(bb);
  const clock = options.clock ?? createClockPort();
  const hash = options.hash ?? createHashPort();
  const logger = options.logger ?? createLoggerPort(bb);
  const ports: KernelPorts = { store, host, threads, skills, clock, hash, logger };
  const engine = createWorkflowEngine(ports);
  const presetStore = createPresetStore({ dataDir, host, nowMs: () => clock.nowMs() });
  const nodePackStore = createNodePackStore({ dataDir, host, nowMs: () => clock.nowMs() });
  seedDefaults(store);
  let lastProjectKey: string | null = null;
  let lastRepoPath: string | null = null;
  const tombstones = new Set<string>(
    Array.isArray(store.getConfigSync(TOMBSTONE_KEY))
      ? (store.getConfigSync(TOMBSTONE_KEY) as unknown[]).filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const descendants = new Set<string>();
  const spawnAuthorizedThreads = new Map<string, SpawnNonceBinding>();
  function getGlobalPolicy(): GlobalPolicy {
    const parsed = GlobalPolicySchema.safeParse(store.getConfigSync("policy:global"));
    return parsed.success ? parsed.data : DEFAULT_GLOBAL_POLICY;
  }
  function getProjectPolicy(projectId: string): ProjectPolicy | null {
    const parsed = ProjectPolicySchema.safeParse(store.getConfigSync(`policy:project:${projectId}`));
    return parsed.success ? parsed.data : null;
  }
  function getEffectivePolicy(projectId?: string | null): EffectivePolicy {
    return mergePoliciesMonotonic(getGlobalPolicy(), projectId ? getProjectPolicy(projectId) : null);
  }
  function prune(set: Set<string>): void {
    while (set.size > MAX_TRACKED) { const oldest = set.values().next().value; if (oldest === undefined) break; set.delete(oldest); }
  }
  function markTombstone(threadId: string): void {
    if (tombstones.has(threadId)) return;
    tombstones.add(threadId);
    prune(tombstones);
    try { store.setConfigSync(TOMBSTONE_KEY, [...tombstones].slice(-MAX_TRACKED)); } catch { /* auth stays closed */ }
  }
  function markDescendant(threadId: string): void {
    if (!descendants.has(threadId)) descendants.add(threadId);
    prune(descendants);
  }
  /** Resolve the workspace host; `host_unresolved` is a sentinel, not a host id. */
  async function resolveHostId(preferred?: string | null): Promise<string> {
    if (preferred) {
      hostId = preferred;
      hostResolved = true;
      return hostId;
    }
    if (hostResolved) return hostId;
    try {
      type HostRow = { readonly id: string; readonly lifecycle?: { readonly phase?: string } };
      const sdk = (bb as unknown as { sdk?: { hosts?: { list?: () => Promise<readonly HostRow[]> } } }).sdk;
      const hosts = (await sdk?.hosts?.list?.()) ?? [];
      const active = hosts.find((host) => host.lifecycle?.phase === "active") ?? hosts[0];
      if (active) {
        hostId = active.id;
        hostResolved = true;
      }
    } catch { /* discovery is best effort; the sentinel stays until a run names a host */ }
    return hostId;
  }
  function findActiveExecutionByThread(threadId: string): { readonly run: WorkflowRunRecord; readonly record: WorkflowNodeExecutionRecord } | null {
    for (const run of store.listRunsSync()) {
      if (!ACTIVE_RUN_STATUSES.has(run.status)) continue;
      for (const record of store.listNodeExecutionsSync(run.id)) if (record.threadId === threadId && (record.status === "running" || record.status === "awaiting_human")) return { run, record };
    }
    return null;
  }
  function findOpenRunningExecutionByThread(threadId: string): { readonly run: WorkflowRunRecord; readonly record: WorkflowNodeExecutionRecord } | null {
    for (const run of store.listRunsSync()) {
      for (const record of store.listNodeExecutionsSync(run.id)) {
        if (record.threadId === threadId && record.status === "running") return { run, record };
      }
    }
    return null;
  }
  function findAnyExecutionByThread(threadId: string): { readonly run: WorkflowRunRecord; readonly record: WorkflowNodeExecutionRecord } | null {
    for (const run of store.listRunsSync()) for (const record of store.listNodeExecutionsSync(run.id)) if (record.threadId === threadId) return { run, record };
    return null;
  }
  function findRunByThread(threadId: string): WorkflowRunRecord | null {
    return findActiveExecutionByThread(threadId)?.run ?? findAnyExecutionByThread(threadId)?.run ?? null;
  }
  function isManagedOrDescendant(threadId: string | null | undefined): boolean {
    if (!threadId) return false;
    if (tombstones.has(threadId) || descendants.has(threadId)) return true;
    return Boolean(findAnyExecutionByThread(threadId));
  }
  function configureAgent(ctx: PluginAgentConfigurationContext): PluginAgentConfiguration {
    if (ctx.origin?.kind === "fork") return { tools: [...READONLY_TOOLS], skills: [] };
    const meta = ctx.pluginMetadata ?? {};
    const metaManaged = meta["managed"] === true;
    const metaRunId = typeof meta["runId"] === "string" ? meta["runId"] : null;
    const metaNodeExecId = typeof meta["nodeExecId"] === "string" ? meta["nodeExecId"] : null;
    const metaVisitIndex = typeof meta["visitIndex"] === "number" && Number.isInteger(meta["visitIndex"]) ? meta["visitIndex"] : null;
    const metaAttempt = typeof meta["attempt"] === "number" && Number.isInteger(meta["attempt"]) ? meta["attempt"] : null;
    const metaNonce = typeof meta["spawnNonce"] === "string" ? meta["spawnNonce"] : null;
    if (findActiveExecutionByThread(ctx.thread.id)) return { tools: [...MANAGED_TOOLS], skills: [] };
    const prior = spawnAuthorizedThreads.get(ctx.thread.id);
    if (prior && metaRunId === prior.runId && metaNodeExecId === prior.nodeExecId &&
      metaVisitIndex === prior.visitIndex && metaAttempt === prior.attempt) {
      const record = executionForBinding(store, prior);
      if (record && (record.status === "running" || record.status === "awaiting_human")) return { tools: [...MANAGED_TOOLS], skills: [] };
    }
    if (metaManaged && metaRunId && metaNodeExecId && metaVisitIndex !== null && metaAttempt !== null && metaNonce) {
      const binding: SpawnNonceBinding = { runId: metaRunId, nodeExecId: metaNodeExecId, visitIndex: metaVisitIndex, attempt: metaAttempt };
      if (spawnNonces.consume(metaNonce, binding) && store.getRunSync(metaRunId)) {
        spawnAuthorizedThreads.set(ctx.thread.id, binding);
        while (spawnAuthorizedThreads.size > MAX_TRACKED) {
        const oldest = spawnAuthorizedThreads.keys().next().value;
        if (oldest === undefined) break;
        spawnAuthorizedThreads.delete(oldest);
        }
        return { tools: [...MANAGED_TOOLS], skills: [] };
      }
    }
    if (metaManaged || tombstones.has(ctx.thread.id) ||
      isManagedOrDescendant(ctx.thread.parentThreadId) || isManagedOrDescendant(ctx.thread.sourceThreadId)) {
      if (ctx.thread.parentThreadId && isManagedOrDescendant(ctx.thread.parentThreadId)) markDescendant(ctx.thread.id);
      else if (ctx.thread.sourceThreadId && isManagedOrDescendant(ctx.thread.sourceThreadId)) markDescendant(ctx.thread.id);
      markTombstone(ctx.thread.id);
      return { tools: [...READONLY_TOOLS], skills: [] };
    }
    return { tools: ["wh_call"], skills: ["workflow-harness"] };
  }
  function notify(runId?: string | null): void {
    try { bb.realtime?.publish("workflow-harness", { kind: "state_changed", runId: runId ?? null, at: clock.nowMs() }); } catch { /* ephemeral only */ }
  }
  async function getRunOrThrow(runId: string): Promise<WorkflowRunRecord> {
    const run = await store.getRun(runId);
    if (!run) throw new WorkflowActionError("RUN_NOT_FOUND", runId);
    return run;
  }
  async function driveRun(runId: string) {
    if (!(await store.getRun(runId))) return null;
    const result = await engine.stepRun(runId);
    notify(runId);
    return result;
  }
  /** Freeze one graph into an unapproved run, after the full policy proof. */
  async function persistDraftRun(input: {
    readonly graph: WorkflowGraph; readonly title: string;
    readonly presetId: string | null; readonly presetScope: PresetScope;
    readonly projectId: string; readonly projectKey: string;
    readonly target: ResolvedRunTarget; readonly originThreadId: string | null;
    readonly runInput: Readonly<Record<string, unknown>>; readonly runId?: string;
    /** A dynamic draft records its violations instead of refusing to exist. */
    readonly enforcePolicy?: boolean;
  }): Promise<{
    runId: string; graphHash: string; run: WorkflowRunRecord;
    violations: readonly PolicyViolation[];
  }> {
    const policy = toPolicySnapshot(getEffectivePolicy(input.projectId));
    const validation = validateGraphAgainstPolicy(input.graph, policy);
    if (input.enforcePolicy !== false && !validation.ok) throw new WorkflowActionError("POLICY_VIOLATION", validation.violations.map((violation) => `${violation.code}: ${violation.message}`).join("; "));
    if (!input.target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const now = clock.nowMs();
    const runId = input.runId ?? `run_${hash.randomNonce().slice(0, 12)}`;
    const run: WorkflowRunRecord = {
      id: runId, projectId: input.projectId, projectKey: input.projectKey, hostId: input.target.hostId,
      environmentId: input.target.environmentId, environmentPath: input.target.environmentPath,
      baseBranch: input.target.baseBranch, originThreadId: input.originThreadId,
      title: input.title, presetId: input.presetId, presetScope: input.presetScope,
      graphVersion: 1, graphHash: hash.sha256Hex(canonicalJsonStringify(input.graph)),
      graph: input.graph, policy, runInput: input.runInput,
      status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
      activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
      createdAt: now, updatedAt: now };
    await store.putRun(run);
    hostId = run.hostId;
    lastProjectKey = input.projectKey;
    lastRepoPath = run.environmentPath;
    notify(runId);
    return { runId, graphHash: run.graphHash, run, violations: validation.violations };
  }
  async function createRunFromPreset(input: CreateRunFromPresetInput) {
    const projectId = input.projectId ?? input.projectKey;
    if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
    const projectKey = input.projectKey ?? projectId;
    const target = await resolveRunTarget(bb, {
      projectId, ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.environmentPath === undefined ? {} : { environmentPath: input.environmentPath }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, () => resolveHostId());
    if (!target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const preset = await presetStore.getPreset(input.presetId, {
      ...(input.presetScope === undefined ? {} : { scope: input.presetScope }),
      projectKey, repoPath: target.environmentPath });
    if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", input.presetId);
    return persistDraftRun({
      graph: preset.graph, title: input.title ?? preset.title,
      presetId: preset.id, presetScope: preset.scope, projectId, projectKey, target,
      originThreadId: input.originThreadId ?? null, runInput: input.runInput ?? {},
      ...(input.runId === undefined ? {} : { runId: input.runId }) });
  }
  /**
   * One node in, one frozen one-node graph out: a stored pack or a node lifted
   * from a preset. The same static policy proof and `ui_only` locks apply, so a
   * single-node run can never bypass a project wall.
   */
  async function runNodePack(input: NodePackRunRequest) {
    const projectId = input.projectId;
    if (!projectId) throw new WorkflowActionError("PROJECT_ID_REQUIRED");
    const projectKey = input.projectKey ?? projectId;
    const target = await resolveRunTarget(bb, {
      projectId, ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      ...(input.environmentPath === undefined ? {} : { environmentPath: input.environmentPath }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, () => resolveHostId());
    if (!target.environmentPath) throw new WorkflowActionError("ENVIRONMENT_PATH_REQUIRED");
    const lookup = { projectKey, repoPath: target.environmentPath };
    let graph: WorkflowGraph;
    let title: string;
    if (input.fromPreset) {
      const preset = await presetStore.getPreset(input.fromPreset.presetId, {
        ...(input.fromPreset.presetScope === undefined ? {} : { scope: input.fromPreset.presetScope }),
        ...lookup });
      if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", input.fromPreset.presetId);
      const node = preset.graph.nodes.find((entry) => entry.id === input.fromPreset?.nodeId);
      if (!node) throw new WorkflowActionError("PRESET_NODE_NOT_FOUND", input.fromPreset.nodeId);
      if (node.kind !== "agent" && node.kind !== "fanout") throw new WorkflowActionError("NODE_PACK_NODE_NOT_RUNNABLE", `${node.id} is a ${node.kind}`);
      assertNodePackAtomicSkills(node);
      graph = compileLiftedNodeToGraph(preset, node);
      title = graph.title;
    } else {
      const pack = await nodePackStore.getNodePack(String(input.id), {
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...lookup });
      if (!pack) throw new WorkflowActionError("NODE_PACK_NOT_FOUND", String(input.id));
      assertNodePackAtomicSkills(pack.node);
      const document: WorkflowNodePack = {
        schemaVersion: 1, id: pack.id, title: pack.title,
        ...(pack.description === undefined ? {} : { description: pack.description }),
        executionMode: pack.executionMode, node: pack.node };
      graph = compileNodePackToGraph(document);
      title = pack.title;
    }
    const runInput = {
      ...(input.runInput ?? {}),
      ...(input.task === undefined ? {} : { task: input.task }) };
    return persistDraftRun({
      graph, title: input.title ?? title, presetId: null, presetScope: "dynamic",
      projectId, projectKey, target,
      originThreadId: input.originThreadId ?? null, runInput });
  }
  async function createDynamicRun(input: {
    readonly projectId: string; readonly environmentPath: string; readonly baseBranch?: string;
    readonly request: string; readonly skeletonId?: SkeletonId;
    readonly originThreadId?: string | null;
  }) {
    const presetId = SKELETON_PRESET_IDS[input.skeletonId ?? "tdd_fix"];
    const preset = await presetStore.getPreset(presetId);
    if (!preset) throw new WorkflowActionError("PRESET_NOT_FOUND", presetId);
    const short = input.request.length > 80 ? `${input.request.slice(0, 77)}...` : input.request;
    const spec = WorkflowSpecSchema.parse({ ...preset.spec, title: `Synthesized: ${short}` });
    const graph = compileWorkflowSpec(spec);
    const target = await resolveRunTarget(bb, {
      projectId: input.projectId, environmentPath: input.environmentPath,
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
    }, () => resolveHostId());
    const created = await persistDraftRun({
      graph, title: spec.title, presetId: null, presetScope: "dynamic",
      projectId: input.projectId, projectKey: input.projectId, target,
      originThreadId: input.originThreadId ?? null,
      runInput: { request: input.request }, enforcePolicy: false });
    return { runId: created.runId, graph, graphHash: created.graphHash, violations: created.violations };
  }
  async function promoteRunToPreset(input: {
    readonly runId: string; readonly id: string; readonly scope: PresetScope;
    readonly title: string; readonly description?: string;
    readonly projectKey?: string; readonly repoPath?: string;
  }) {
    const run = await getRunOrThrow(input.runId);
    const saved = await presetStore.promoteRunToPreset(run, {
      id: input.id, scope: input.scope, title: input.title,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.projectKey === undefined ? {} : { projectKey: input.projectKey }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
    });
    notify(run.id);
    return saved;
  }
  async function handleThreadSettled(input: { readonly threadId: string; readonly output: unknown; readonly nonce?: string }): Promise<void> {
    const located = findOpenRunningExecutionByThread(input.threadId);
    const nonce = input.nonce ?? located?.record.spawnNonce ?? undefined;
    await engine.onThreadSettled({ threadId: input.threadId, output: input.output, ...(nonce === undefined ? {} : { nonce }) });
    if (located) await driveRun(located.run.id);
    notify(located?.run.id ?? null);
  }
  async function handleThreadFailed(input: { readonly threadId: string; readonly error?: string }): Promise<void> {
    const failed = await engine.failExecutionByThread({
      threadId: input.threadId,
      ...(input.error === undefined ? {} : { error: input.error }),
    });
    if (!failed) return;
    await driveRun(failed.runId);
    notify(failed.runId);
  }
  const baseRuntime: WorkflowActionRuntime = {
    store, engine, presetStore, nodePackStore, ports, spawnNonces,
    getGlobalPolicy, getProjectPolicy, getEffectivePolicy,
    readCatalog: (input: BbCatalogInput) => readBbCatalog(bb, ports, input),
    activateHost: (preferred: string | null | undefined) => resolveHostId(preferred),
    createRunFromPreset, runNodePack, createDynamicRun, promoteRunToPreset, driveRun, notify,
    findRunByThread, getRunOrThrow,
    getDefaultProjectKey: () => lastProjectKey,
    getDefaultRepoPath: () => lastRepoPath };
  const executor = createWorkflowActionExecutor(baseRuntime);
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  const runtime: WorkflowServerRuntime = {
    ...baseRuntime,
    executeAction: executor.executeAction,
    handleThreadSettled, handleThreadFailed, configureAgent,
    issueSpawnNonce: (binding, nonce) => spawnNonces.issue(binding, nonce),
    dispose() {
      if (reconcileTimer !== null) { clearTimeout(reconcileTimer); reconcileTimer = null; }
    } };
  if (options.registerSurfaces !== false) {
    void resolveHostId();
    bb.agents.configure(configureAgent);
    executor.registerRpc(bb);
    executor.registerTools(bb);
    registerWorkflowCli(bb, runtime);
    const fail = (label: string) => (error: unknown) => logger.error(`workflow-harness ${label} handler failed`, { error: String(error) });
    bb.events.on("thread.idle", (event) => { void handleThreadSettled({ threadId: event.thread.id, output: event.lastAssistantText ?? null }).catch(fail("thread.idle")); });
    bb.events.on("thread.failed", (event) => { void handleThreadFailed({ threadId: event.thread.id, ...(event.error === null ? {} : { error: event.error }) }).catch(fail("thread.failed")); });
    bb.events.on("turn.failed", (event) => { void handleThreadFailed({ threadId: event.threadId, error: event.errorInfo?.providerCode ?? "turn_failed" }).catch(fail("turn.failed")); });
    if (typeof bb.ui?.registerMentionProvider === "function") {
      bb.ui.registerMentionProvider(createWorkflowMentionProvider({
        bb, nodePackStore, presetStore, skills,
        getDefaultProjectKey: () => lastProjectKey }));
    }
    bb.onDispose(() => runtime.dispose());
  }
  const reconcileDelay = options.startupReconcileDelayMs ?? 3_000;
  if (reconcileDelay > 0) {
    reconcileTimer = setTimeout(() => {
      void engine.reconcileOnStartup().then(async (report) => {
        logger.info("workflow-harness startup reconcile", { ...report });
        for (const run of store.listRunsSync()) {
        if (run.status !== "running") continue;
          try {
        await engine.stepRun(run.id);
        } catch (error) {
        logger.error("workflow-harness startup drive failed", { runId: run.id, error: String(error) });
        }
        notify(run.id);
        }
        notify();
      }).catch((error: unknown) => logger.error("workflow-harness startup reconcile failed", { error: String(error) }));
    }, reconcileDelay);
    (reconcileTimer as { unref?: () => void }).unref?.();
  }
  return runtime;
}
export default function register(bb: BbPluginApi): void {
  createWorkflowServerRuntime({ bb });
  bb.log.info("Workflow Harness loaded (M1): graph kernel, SQLite store, 4-tier presets, RPC/CLI/tools");
}
