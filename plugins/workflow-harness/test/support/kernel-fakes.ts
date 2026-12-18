import { createHash } from "node:crypto";
import { canonicalJsonStringify } from "../../lib/graph-ir.ts";
import { globMatches } from "../../lib/scope-glob.ts";
import type {
  ClockPort,
  HashPort,
  KernelPorts,
  ResolvedSkill,
  SkillResolutionRequest,
  ThreadHandle,
  ThreadSpawnRequest,
  ThreadSnapshot,
  WorkflowArtifactRecord,
  WorkflowHostPort,
  WorkflowNodeExecutionRecord,
  WorkflowRunRecord,
  WorkflowSkillPort,
  WorkflowStorePort,
  WorkflowThreadPort,
  WorkflowWorktreeRecord,
} from "../../kernel/ports.ts";
import { NULL_LOGGER } from "../../kernel/ports.ts";

/**
 * In-memory ports for the kernel tests.
 *
 * Everything is deterministic and instant: a virtual clock, a nonce counter, a
 * git-free host that records every call, and threads that either settle inline
 * (fan-out seats) or stay open for an explicit submission (agents). Host calls
 * are logged so a test can prove ordering, not just the final state.
 */

export interface MemoryStore extends WorkflowStorePort {
  readonly runs: Map<string, WorkflowRunRecord>;
  readonly executions: Map<string, WorkflowNodeExecutionRecord>;
  readonly artifacts: Map<string, WorkflowArtifactRecord>;
  readonly events: Map<string, { event: import("../../kernel/ports.ts").WorkflowEventRecord; seq: number }>;
  readonly worktrees: Map<string, WorkflowWorktreeRecord>;
  readonly configs: Map<string, unknown>;
  /** Write log, e.g. `putWorktree:wt_x:creating`, for ordering assertions. */
  readonly writes: string[];
}

export function createMemoryStore(): MemoryStore {
  const runs = new Map<string, WorkflowRunRecord>();
  const executions = new Map<string, WorkflowNodeExecutionRecord>();
  const artifacts = new Map<string, WorkflowArtifactRecord>();
  const events = new Map<string, { event: import("../../kernel/ports.ts").WorkflowEventRecord; seq: number }>();
  const worktrees = new Map<string, WorkflowWorktreeRecord>();
  const configs = new Map<string, unknown>();
  const writes: string[] = [];
  let seq = 0;

  const store: MemoryStore = {
    runs, executions, artifacts, events, worktrees, configs, writes,
    async getRun(runId) { return runs.get(runId) ?? null; },
    async listRuns() { return [...runs.values()]; },
    async putRun(run) { runs.set(run.id, run); writes.push(`putRun:${run.id}:${run.status}`); },
    async listNodeExecutions(runId) {
      return [...executions.values()].filter((record) => record.runId === runId);
    },
    async insertNodeExecution(record) {
      if (executions.has(record.id)) throw new Error(`duplicate execution id ${record.id}`);
  const clash = [...executions.values()].some((current) => {
    if (current.runId !== record.runId || current.nodeId !== record.nodeId) return false;
    if (record.parentExecId === null) {
      return current.parentExecId === null && current.visitIndex === record.visitIndex &&
        current.attempt === record.attempt;
    }
    // Live-seat uniqueness: a stale seat is audit history and never blocks its
    // cascade replacement (#P0-3), matching the partial index in migrations.
    return current.parentExecId === record.parentExecId && current.itemKey === record.itemKey &&
      current.status !== "stale";
  });
      if (clash) throw new Error(`duplicate attempt ${record.nodeId}/${record.visitIndex}/${record.attempt}`);
      executions.set(record.id, record);
      writes.push(`insertNodeExecution:${record.id}`);
    },
    async putNodeExecution(record) {
      executions.set(record.id, record);
      writes.push(`putNodeExecution:${record.id}:${record.status}`);
    },
    async listArtifacts(runId) {
      return [...artifacts.values()].filter((artifact) => artifact.runId === runId);
    },
    async putArtifact(record) {
      artifacts.set(record.id, record);
      writes.push(`putArtifact:${record.id}`);
    },
    async appendEvent(event) {
      const key = `${event.runId}\u0000${event.eventKey}`;
      if (events.has(key)) return false;
      seq += 1;
      events.set(key, { event, seq });
      writes.push(`event:${event.eventKey}`);
      return true;
    },
    async listEvents(runId) {
      return [...events.values()]
        .filter((entry) => entry.event.runId === runId)
        .sort((left, right) => left.seq - right.seq)
        .map((entry) => entry.event);
    },
    async listWorktrees(runId) {
      return [...worktrees.values()].filter((record) => record.runId === runId);
    },
    async putWorktree(record) {
      worktrees.set(record.id, record);
      writes.push(`putWorktree:${record.id}:${record.state}`);
    },
    async getConfig(key) { return configs.get(key) ?? null; },
    async setConfig(key, value) {
      if (value === null) configs.delete(key); else configs.set(key, value);
    },
    async listConfigKeys() { return [...configs.keys()]; },
    transaction<T>(fn: () => T): T {
      const snapshot = {
        runs: new Map(runs), executions: new Map(executions), artifacts: new Map(artifacts),
        events: new Map(events), worktrees: new Map(worktrees), configs: new Map(configs),
        writes: [...writes],
      };
      const restore = () => {
        const reset = <K, V>(target: Map<K, V>, source: Map<K, V>) => {
          target.clear();
          for (const [key, value] of source) target.set(key, value);
        };
        reset(runs, snapshot.runs); reset(executions, snapshot.executions);
        reset(artifacts, snapshot.artifacts); reset(events, snapshot.events);
        reset(worktrees, snapshot.worktrees); reset(configs, snapshot.configs);
        writes.length = 0; writes.push(...snapshot.writes);
      };
      let result: T;
      try { result = fn(); } catch (error) { restore(); throw error; }
      if (typeof result === "object" && result !== null &&
        typeof (result as { then?: unknown }).then === "function") {
        return (result as unknown as Promise<unknown>).then(
          (value) => value,
          (error: unknown) => { restore(); throw error; },
        ) as T;
      }
      return result;
    },
  };
  return store;
}

export interface VirtualClock extends ClockPort {
  advance(ms: number): void;
}

export function createVirtualClock(start = 1_700_000_000_000): VirtualClock {
  let now = start;
  return {
    nowMs: () => now,
    nowIso: () => new Date(now).toISOString(),
    sleep: async () => undefined,
    advance: (ms) => { now += ms; },
  };
}

export function createHashPort(): HashPort {
  let nonce = 0;
  return {
    sha256Hex: (value) => createHash("sha256").update(value).digest("hex"),
    randomNonce: () => `nonce_${++nonce}`,
  };
}

export interface FakeHostState {
  treeDigest: string;
  gateExitCode: number;
  filesChanged: string[];
  antiGoodhartOk: boolean;
  scopedFiles: Map<string, string>;
  registry: Map<string, { path: string; branch: string; state: WorkflowWorktreeRecord["state"] }>;
  calls: string[];
  commits: string[];
  merges: { selectionKey: string; worktreePath: string }[];
  probes: { worktreePath: string | null; probeKey: string; command: string }[];
  cleaned: string[];
  failCreateWorktreeBranches: Set<string>;
  onCaptureScoped: ((captureIndex: number, state: FakeHostState) => void) | null;
  captureCount: number;
  detectedGates: { tier: "fast" | "milestone" | "holdout"; commands: string[]; source: string }[];
}

export interface FakeHost extends WorkflowHostPort {
  readonly state: FakeHostState;
  fingerprintStamp(workspaceMode: string): import("../../lib/domain-types.ts").TreeFingerprint;
}

function digest(seed: string): string {
  return createHash("sha256").update(seed).digest("hex");
}

export function createFakeHost(clock: ClockPort, repoPath = "/repos/acme-app"): FakeHost {
  const state: FakeHostState = {
    treeDigest: "tree-0", gateExitCode: 0, filesChanged: [], antiGoodhartOk: true,
    scopedFiles: new Map(), registry: new Map(), calls: [], commits: [], merges: [],
    probes: [], cleaned: [], failCreateWorktreeBranches: new Set(), onCaptureScoped: null,
    captureCount: 0, detectedGates: [],
  };

  const fingerprintStamp = (workspaceMode: string) => ({
    algorithm: "sha256" as const,
    statusDigest: digest(`${state.treeDigest}|status|${workspaceMode}`),
    ignoredDigest: digest(`${state.treeDigest}|ignored`),
    untrackedDigest: digest(`${state.treeDigest}|untracked`),
    gitMetaDigest: digest(`${state.treeDigest}|git-meta`),
    entryCount: state.treeDigest.length,
    capturedAt: clock.nowMs(),
  });

  const port: FakeHost = {
    state,
    fingerprintStamp,
    async inspectWorkspace() {
      state.calls.push("inspectWorkspace");
      return {
        path: repoPath, exists: true, isGitRepo: true, repositoryRoot: repoPath,
        commonDir: `${repoPath}/.git`, branch: "main", headSha: "head-0",
        remoteUrl: null, dirtyPaths: [], hasUnmergedPaths: false,
      };
    },
    async captureWorkspaceFingerprint(input) {
      state.calls.push(`captureWorkspaceFingerprint:${input.workspaceMode}`);
      return fingerprintStamp(input.workspaceMode);
    },
    async captureScopedFileHashes(input) {
      state.captureCount += 1;
      state.calls.push(`captureScopedFileHashes:${input.scopes.join(",")}`);
      state.onCaptureScoped?.(state.captureCount, state);
      const files = [...state.scopedFiles.entries()]
        .filter(([path]) => input.scopes.some((scope) => globMatches(scope, path)))
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([path, sha256]) => ({ path, sha256, sizeBytes: 8 }));
      return { files, digest: digest(canonicalJsonStringify(files)) };
    },
    async readDiff(input) {
      state.calls.push(`readDiff:${typeof input.base === "string" ? input.base : input.base.kind}`);
      return {
        stat: state.filesChanged.map((file) => ` ${file} | 1 +`).join("\n"),
        patch: state.filesChanged.map((file) => `diff --git a/${file} b/${file}`).join("\n"),
        filesChanged: [...state.filesChanged], truncated: false,
      };
    },
    async createCheckpoint() {
      state.calls.push("createCheckpoint");
      return { sha: `checkpoint-${state.calls.length}` };
    },
    async rollbackCheckpoint() {
      state.calls.push("rollbackCheckpoint");
      return { headSha: "head-rolled-back" };
    },
    async localCommitOnly(input) {
      state.calls.push("localCommitOnly");
      state.commits.push(input.message);
      return { sha: `commit-${state.commits.length}` };
    },
    async createWorktree(input) {
      state.calls.push(`createWorktree:${input.branch}:${input.seedMode}`);
      if ([...state.failCreateWorktreeBranches].some((token) => input.branch.includes(token))) {
        throw new Error(`simulated worktree failure for ${input.branch}`);
      }
      const path = `${repoPath}/.bb/worktrees/${input.branch}`;
      state.registry.set(path, { path, branch: input.branch, state: "active" });
      return { worktreePath: path, branch: input.branch, headSha: `wt-head-${input.branch}` };
    },
    async prepareAndReverseMerge() {
      state.calls.push("prepareAndReverseMerge");
      return { ok: true, conflicts: [], headSha: "head-0" };
    },
    async mergeWorktree(input) {
      state.calls.push(`mergeWorktree:${input.selectionKey}`);
      state.merges.push({ selectionKey: input.selectionKey, worktreePath: input.worktreePath });
      state.registry.delete(input.worktreePath);
      return { merged: true, headSha: `merge-${input.selectionKey}`, conflicts: [] };
    },
    async cleanupWorktree(input) {
      state.calls.push(`cleanupWorktree:${input.worktreePath}`);
      state.cleaned.push(input.worktreePath);
      state.registry.delete(input.worktreePath);
      return { cleaned: true, branchDeleted: input.deleteBranch };
    },
    async listPluginWorktrees() {
      return { worktrees: [...state.registry.values()].map((entry) => ({
        path: entry.path, branch: entry.branch, state: entry.state,
      })) };
    },
    async detectProjectGates(input) {
      state.calls.push(`detectProjectGates:${input.repoPath}`);
      return { gates: state.detectedGates };
    },
    async evaluateAntiGoodhart() {
      state.calls.push("evaluateAntiGoodhart");
      return state.antiGoodhartOk
        ? { ok: true, violations: [], scannedFiles: state.filesChanged.length }
        : { ok: false, scannedFiles: 1, violations: [{ path: "src/x.ts", ruleId: "AG01", severity: "P1", message: "out of scope" }] };
    },
    async executeProjectGates(input) {
      state.calls.push(`executeProjectGates:${input.tier}`);
      return {
        ledger: {
          checkKey: `${input.tier}-${state.calls.length}`, kind: input.tier,
          command: input.commands.join(" && "),
          commandSetHash: digest(canonicalJsonStringify(input.commands.map((command) => command.trim()))),
          treeFingerprint: fingerprintStamp("shared_checkout"),
          exitCode: state.gateExitCode, durationMs: 7, timedOut: false,
          executedAt: clock.nowMs(),
        },
        outputTail: "ok",
      };
    },
    async executeReadOnlyProbes(input) {
      for (const probe of input.probes) {
        state.calls.push(`executeReadOnlyProbes:${input.worktreePath ?? "main"}:${probe.probeKey}`);
        state.probes.push({ worktreePath: input.worktreePath ?? null, probeKey: probe.probeKey, command: probe.command });
      }
      return {
        probes: input.probes.map((probe) => ({
          probeKey: probe.probeKey, exitCode: 0, durationMs: 3, timedOut: false,
          outputDigest: digest(probe.command), outputTail: "pass",
        })),
      };
    },
    async hostJobStart() {
      state.calls.push("hostJobStart");
      return { jobId: "job-1" };
    },
    async hostJobPoll() {
      return {
        jobId: "job-1", status: "succeeded", exitCode: 0, outputTail: "done",
        startedAt: clock.nowMs(), finishedAt: clock.nowMs(),
      };
    },
    async hostJobCancel() { return { cancelled: true }; },
    async openspecOp(input) {
      state.calls.push(`openspecOp:${input.op}`);
      return { ok: true, op: input.op, archivedPath: null };
    },
    async readRepoPresets() {
      return { presets: [] };
    },
    async writeRepoPreset(input) {
      return { path: `${repoPath}/.bb/workflows/${input.id}.json`, created: true };
    },
    async deleteRepoPreset() {
      return { deleted: true };
    },
  };
  return port;
}

export interface FakeThreads extends WorkflowThreadPort {
  readonly spawns: ThreadSpawnRequest[];
  readonly sent: { threadId: string; prompt: string }[];
  readonly stopped: string[];
  readonly status: Map<string, ThreadSnapshot["status"]>;
  /** Return a string to settle a spawned seat inline (fan-out seats). */
  inlineOutput: ((request: ThreadSpawnRequest) => string | undefined) | null;
  humanAnswers: { answered: boolean; answers: Record<string, unknown> };
}

export function createFakeThreads(): FakeThreads {
  const spawns: ThreadSpawnRequest[] = [];
  const sent: { threadId: string; prompt: string }[] = [];
  const stopped: string[] = [];
  const status = new Map<string, ThreadSnapshot["status"]>();
  let counter = 0;
  const port: FakeThreads = {
    spawns, sent, stopped, status, inlineOutput: null,
    humanAnswers: { answered: false, answers: {} },
    async spawn(request): Promise<ThreadHandle> {
      counter += 1;
      const threadId = `thr_${counter}`;
      spawns.push(request);
      status.set(threadId, "idle");
      const output = port.inlineOutput?.(request);
      return output === undefined
        ? { threadId, providerId: request.providerId, model: request.model }
        : { threadId, providerId: request.providerId, model: request.model, output };
    },
    async send(threadId, prompt) {
      sent.push({ threadId, prompt });
      status.set(threadId, "idle");
    },
    async get(threadId) {
      const current = status.get(threadId);
      if (!current) return { threadId, status: "missing", output: null };
      return { threadId, status: current, output: null };
    },
    async stop(threadId) {
      stopped.push(threadId);
      status.set(threadId, "missing");
    },
    async output(threadId) { return status.has(threadId) ? "done" : ""; },
    async requestHumanInput() {
      return { answered: port.humanAnswers.answered, answers: port.humanAnswers.answers };
    },
  };
  return port;
}

export function createFakeSkills(): WorkflowSkillPort {
  return {
    async resolveSkills(request: SkillResolutionRequest): Promise<readonly ResolvedSkill[]> {
      return request.names.map((name) => ({
        name, path: `/skills/${name}/SKILL.md`, body: `${name}: follow the run instructions.`,
      }));
    },
  };
}

export interface TestPorts {
  readonly ports: KernelPorts;
  readonly store: MemoryStore;
  readonly host: FakeHost;
  readonly threads: FakeThreads;
  readonly clock: VirtualClock;
  readonly hash: HashPort;
}

export function createTestPorts(repoPath = "/repos/acme-app"): TestPorts {
  const store = createMemoryStore();
  const clock = createVirtualClock();
  const hash = createHashPort();
  const host = createFakeHost(clock, repoPath);
  const threads = createFakeThreads();
  const ports: KernelPorts = {
    store, host, threads, skills: createFakeSkills(), clock, hash, logger: NULL_LOGGER,
  };
  return { ports, store, host, threads, clock, hash };
}
