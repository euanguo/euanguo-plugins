import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type {
  BbPluginApi, PluginAgentConfiguration, PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { WORKFLOW_ACTIONS, WORKFLOW_ACTION_NAMES } from "../lib/contracts.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema } from "../lib/policy.ts";
import type {
  KernelPorts, ThreadHandle, ThreadSpawnRequest, WorkflowHostPort,
  WorkflowRunRecord, WorkflowThreadPort,
} from "../kernel/ports.ts";
import { NULL_LOGGER } from "../kernel/ports.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { readDiff } from "../host/git/read-diff.ts";
import { createCheckpoint, localCommitOnly, rollbackCheckpoint } from "../host/git/commit-checkpoint.ts";
import { cleanupWorktree, createWorktree, listPluginWorktrees } from "../host/worktree/lifecycle.ts";
import { mergeWorktree, prepareAndReverseMerge } from "../host/worktree/seed-and-merge.ts";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import {
  detectProjectGates, executeProjectGates, executeReadOnlyProbes, fingerprintForGate,
  toCheckLedgerEntry,
} from "../host/gates/gate-runner.ts";
import { hostJobCancel, hostJobPoll, hostJobStart } from "../host/gates/host-job-manager.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { createWorkflowSqliteStore } from "../server/store-sqlite.ts";
import {
  createWorkflowServerRuntime, type WorkflowServerRuntime,
} from "../server.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort,
  createVirtualClock,
} from "./support/kernel-fakes.ts";

/**
 * K-05/K-06 auth matrix plus real-git end-to-end runs of both flagship presets.
 *
 * The E2E cases wire the real server runtime, real SQLite store, and real host
 * physics (git, worktrees, gates, probes, commits) against throwaway repos;
 * only the model threads are faked.
 */

const roots: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function makeRepo(prefix: string, verifyScript: string): string {
  const repo = tempDir(prefix);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "harness@example.invalid");
  git(repo, "config", "user.name", "Harness Test");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 1;\n");
  writeFileSync(path.join(repo, "verify.mjs"), verifyScript);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return repo;
}

function createRealHostPort(hostDataDir: string): WorkflowHostPort {
  return {
    inspectWorkspace: async (input) => inspectWorkspace(input),
    captureWorkspaceFingerprint: async (input) => captureWorkspaceFingerprint({
      repoPath: input.repoPath, workspaceMode: input.workspaceMode,
      ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
    }),
    captureScopedFileHashes: async (input) => captureScopedFileHashes(input),
    readDiff: async (input) => readDiff({
      repoPath: input.repoPath, base: input.base, mode: input.mode,
      ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
      ...(input.scopes === undefined ? {} : { scopes: input.scopes }), hostDataDir,
    }),
    createCheckpoint: async (input) => createCheckpoint(input, { hostDataDir }),
    rollbackCheckpoint: async (input) => rollbackCheckpoint(input),
    localCommitOnly: async (input) => localCommitOnly({
      repoPath: input.repoPath, runId: input.runId, message: input.message,
      allowPaths: input.allowPaths,
      ...(input.expectedHeadSha === undefined ? {} : { expectedHeadSha: input.expectedHeadSha }),
    }),
    createWorktree: async (input) => createWorktree(input, { hostDataDir }),
    prepareAndReverseMerge: async (input) => prepareAndReverseMerge(input),
    mergeWorktree: async (input) => mergeWorktree(input),
    cleanupWorktree: async (input) => cleanupWorktree(input, { hostDataDir }),
    listPluginWorktrees: async (input) => listPluginWorktrees({
      repoPath: input.repoPath,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
    }, { hostDataDir }),
    evaluateAntiGoodhart: async (input) => evaluateAntiGoodhart({
      repoPath: input.repoPath, base: input.base, scopeGlobs: input.scopeGlobs,
      justifications: input.justifications,
      ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
      ...(input.protectedGlobs === undefined ? {} : { protectedGlobs: input.protectedGlobs }),
      hostDataDir,
    }),
    detectProjectGates: async (input) => detectProjectGates(input),
    executeProjectGates: async (input) => {
      const ledgerInput = { repoPath: input.repoPath, tier: input.tier, commands: input.commands };
      const treeFingerprint = await fingerprintForGate(ledgerInput);
      const outcome = await executeProjectGates({
        ...ledgerInput, runId: input.runId, nodeExecId: input.nodeExecId,
        timeoutSec: input.timeoutSec,
      });
      return {
        ledger: toCheckLedgerEntry(outcome, ledgerInput, treeFingerprint),
        outputTail: outcome.outputTail,
      };
    },
    executeReadOnlyProbes: async (input) => executeReadOnlyProbes({
      repoPath: input.repoPath, probes: input.probes, hostDataDir,
      ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
    }),
    hostJobStart: async (input) => hostJobStart(input, { hostDataDir }),
    hostJobPoll: async (input) => hostJobPoll(input),
    hostJobCancel: async (input) => hostJobCancel(input),
    openspecOp: async (input) => ({ ok: true, op: input.op, archivedPath: null }),
    readRepoPresets: async (input) => readRepoPresets(input),
    writeRepoPreset: async (input) => writeRepoPreset(input),
    deleteRepoPreset: async (input) => deleteRepoPreset(input),
  };
}

interface MockCliDescriptor {
  readonly name: string;
  readonly summary: string;
  readonly usage: string;
}

interface MockCliRegistration {
  readonly commands: readonly MockCliDescriptor[];
  run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
}

interface MockBbState {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  rpcHandlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>;
  cli: MockCliRegistration | null;
  configure: ((ctx: PluginAgentConfigurationContext) => PluginAgentConfiguration) | null;
  readonly tools: Map<string, { execute(params: unknown, ctx: unknown): unknown | Promise<unknown> }>;
  readonly events: Map<string, ((event: unknown) => void)[]>;
  readonly disposers: (() => void | Promise<void>)[];
  readonly pings: { channel: string; payload: unknown }[];
}

function createMockBb(dataDir: string): { bb: BbPluginApi; state: MockBbState } {
  const db = new DatabaseSync(":memory:");
  const state: MockBbState = {
    db, dataDir, rpcHandlers: {}, cli: null, configure: null,
    tools: new Map(), events: new Map(), disposers: [], pings: [],
  };
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => {
        for (const statement of statements) db.exec(statement);
      },
      experimental_directory: () => dataDir,
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish: (channel: string, payload: unknown) => { state.pings.push({ channel, payload }); } },
    rpc: {
      register: (_contract: unknown, handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>) => {
        state.rpcHandlers = handlers;
      },
    },
    cli: {
      register: (registration: MockCliRegistration) => {
        state.cli = registration;
      },
    },
    agents: {
      configure: (callback: (ctx: PluginAgentConfigurationContext) => PluginAgentConfiguration) => {
        state.configure = callback;
      },
      registerTool: (tool: { name: string; execute(params: unknown, ctx: unknown): unknown | Promise<unknown> }) => {
        state.tools.set(tool.name, tool);
      },
    },
    events: {
      on: (event: string, handler: (payload: unknown) => void) => {
        state.events.set(event, [...(state.events.get(event) ?? []), handler]);
      },
    },
    onDispose: (hook: () => void | Promise<void>) => { state.disposers.push(hook); },
  };
  return { bb: bb as unknown as BbPluginApi, state };
}

interface FakeThreadBehavior {
  onSpawn?: (request: ThreadSpawnRequest) => { readonly output?: string; readonly threadId?: string } | undefined;
  onSend?: (threadId: string, prompt: string) => void;
}

interface FakeThreadPort extends WorkflowThreadPort {
  readonly spawns: ThreadSpawnRequest[];
  readonly sent: { readonly threadId: string; readonly prompt: string }[];
  readonly stopped: string[];
}

function createFakeThreadPort(behavior: FakeThreadBehavior = {}): FakeThreadPort {
  let counter = 0;
  const spawns: ThreadSpawnRequest[] = [];
  const sent: { threadId: string; prompt: string }[] = [];
  const stopped: string[] = [];
  const outputs = new Map<string, string>();
  const statuses = new Map<string, "idle" | "running" | "error" | "missing">();
  return {
    spawns, sent, stopped,
    async spawn(request: ThreadSpawnRequest): Promise<ThreadHandle> {
      counter += 1;
      const decided = behavior.onSpawn?.(request);
      const threadId = decided?.threadId ?? `thr_sample${String(counter).padStart(4, "0")}`;
      spawns.push(request);
      statuses.set(threadId, "idle");
      if (decided?.output !== undefined) outputs.set(threadId, decided.output);
      return {
        threadId, providerId: request.providerId, model: request.model,
        ...(decided?.output === undefined ? {} : { output: decided.output }),
      };
    },
    async send(threadId: string, prompt: string): Promise<void> {
      sent.push({ threadId, prompt });
      statuses.set(threadId, "idle");
      behavior.onSend?.(threadId, prompt);
    },
    async get(threadId: string) {
      const status = statuses.get(threadId) ?? "missing";
      return { threadId, status, output: outputs.get(threadId) ?? null };
    },
    async stop(threadId: string): Promise<void> {
      stopped.push(threadId);
      statuses.set(threadId, "missing");
    },
    async output(threadId: string): Promise<string> {
      return outputs.get(threadId) ?? "";
    },
    async requestHumanInput() {
      return { answered: false, answers: {} };
    },
  };
}

const verifiedClient = {
  experimental_caller: { kind: "client" },
  experimental_user: { id: "user_sample0001" },
  experimental_signal: new AbortController().signal,
};
const pluginCaller = {
  experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
  experimental_user: { id: "user_sample0001" },
  experimental_signal: new AbortController().signal,
};
const verifiedActionCaller = { kind: "rpc" as const, callerVerifiedUi: true };

function toolText(result: unknown): string {
  if (typeof result === "string") return result;
  const record = result as { content?: { type?: string; text?: string }[] };
  return (record.content ?? []).map((part) => part.text ?? "").join("");
}
function toolJson(result: unknown): Record<string, unknown> {
  return JSON.parse(toolText(result)) as Record<string, unknown>;
}

function createE2eRuntime(
  behavior: FakeThreadBehavior,
): {
  bb: BbPluginApi; state: MockBbState; runtime: WorkflowServerRuntime;
  threads: FakeThreadPort; dataDir: string;
} {
  const dataDir = tempDir("wh-e2e-data-");
  const { bb, state } = createMockBb(dataDir);
  const threads = createFakeThreadPort(behavior);
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, host: createRealHostPort(dataDir), threads,
    skills: createFakeSkills(), startupReconcileDelayMs: 0,
    defaultHostId: "host_sample0001",
  });
  return { bb, state, runtime, threads, dataDir };
}

describe("K-05 / K-06 auth hardening", () => {
  it("rejects non-client RPC decisions and accepts a verified client", async () => {
    const dataDir = tempDir("wh-auth-data-");
    const { bb, state } = createMockBb(dataDir);
    const clock = createVirtualClock();
    const ports: KernelPorts = {
      store: createWorkflowSqliteStore(state.db as never),
      host: createFakeHost(clock), threads: createFakeThreads(),
      skills: createFakeSkills(), clock, hash: createHashPort(), logger: NULL_LOGGER,
    };
    const runtime = createWorkflowServerRuntime({
      bb, dataDir, db: state.db as never, host: ports.host, threads: ports.threads,
      skills: ports.skills, clock, hash: ports.hash, startupReconcileDelayMs: 0,
      defaultHostId: "host_sample0001",
    });
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "gate-test", title: "Gate test",
      steps: [{
        kind: "human_gate", id: "signoff", label: "Delivery sign-off",
        gateKind: "delivery_signoff", policy: "ui_only", payloadInputs: [],
      }],
    }));
    const now = clock.nowMs();
    const run: WorkflowRunRecord = {
      id: "run_auth0001", projectId: "proj_sample0001", projectKey: "acme-app",
      hostId: "host_sample0001", environmentId: "env_sample0001",
      environmentPath: "/repos/acme-app", baseBranch: "main", originThreadId: null,
      title: "Gate test", presetId: null, presetScope: "dynamic", graphVersion: 1,
      graphHash: createHashPort().sha256Hex(canonicalJsonStringify(graph)),
      graph, policy: GlobalPolicySchema.parse(DEFAULT_GLOBAL_POLICY),
      runInput: {}, status: "awaiting_human", baseSha: null, activeCheckpointSha: null,
      activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
      createdAt: now, updatedAt: now,
    };
    await runtime.store.putRun(run);
    await runtime.store.insertNodeExecution({
      id: "exec_signoff01", runId: run.id, nodeId: "signoff", parentExecId: null,
      itemKey: null, visitIndex: 0, attempt: 0, fence: 1, status: "awaiting_human",
      routeTo: null, threadId: null, spawnNonce: null, providerId: null, model: null,
      vendorFamily: null, quotaPoolKey: null, workspaceMode: null, workspacePath: null,
      allowedScope: [], beforeFingerprint: null, afterFingerprint: null,
      postSubmitHashes: null, snapshotSha: null, reuseCount: 0, output: null,
      error: null, startedAt: now, finishedAt: null,
    });
    await runtime.store.putArtifact({
      id: "artifact_p0", runId: run.id, nodeExecId: null, kind: "finding",
      artifactKey: "fnd_p0", status: "open",
      payload: {
        findingKey: "fnd_p0", chainKey: "fnd_p0", severity: "P0", status: "open",
        title: "P0 finding", detail: "critical", file: "src/app.ts", line: 1,
        proof: "proof", raisedBy: ["review"], disputeCount: 0, closedBy: null, updatedAt: now,
      },
      createdAt: now, updatedAt: now,
    });

    const waiveInput = { runId: run.id, artifactId: "artifact_p0", reason: "not now" };
    await assert.rejects(
      state.rpcHandlers["artifactWaive"]?.(waiveInput, pluginCaller) as Promise<unknown>,
      /UI_ONLY_REQUIRES_CLIENT/iu,
    );
    await assert.rejects(
      state.rpcHandlers["artifactWaive"]?.(waiveInput, { experimental_caller: "other-plugin" }) as Promise<unknown>,
      /UI_ONLY_REQUIRES_CLIENT/iu,
    );
    const waiveResult = await state.rpcHandlers["artifactWaive"]?.(waiveInput, verifiedClient);
    assert.deepEqual(waiveResult, { artifactId: "artifact_p0", status: "waived" });

    const gateInput = { runId: run.id, nodeId: "signoff", note: "ship it" };
    await assert.rejects(
      state.rpcHandlers["gateApprove"]?.(gateInput, pluginCaller) as Promise<unknown>,
      /UI_ONLY_REQUIRES_CLIENT/iu,
    );
    const gateResult = await state.rpcHandlers["gateApprove"]?.(gateInput, verifiedClient) as { gateId: string; status: string };
    assert.equal(gateResult.gateId, "exec_signoff01");
    assert.equal(gateResult.status, "succeeded");
    runtime.dispose();
    state.db.close();
  });

  it("refuses CLI mutations inside a thread and keeps read CLI commands usable", async () => {
    const dataDir = tempDir("wh-auth-data-");
    const { bb, state } = createMockBb(dataDir);
    const runtime = createWorkflowServerRuntime({
      bb, dataDir, host: createFakeHost(createVirtualClock()),
      threads: createFakeThreads(), skills: createFakeSkills(),
      clock: createVirtualClock(), hash: createHashPort(),
      startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
    });
    assert.ok(state.cli);
    const blocked = await state.cli.run(["run", "pause", "--run-id", "run_sample0001"], {
      threadId: "thr_sample0001", cwd: "/repos/acme-app",
    });
    assert.equal(blocked.exitCode, 1);
    assert.match(blocked.stderr ?? "", /FORBIDDEN_AGENT_CLI_MUTATION/iu);

    const read = await state.cli.run(["preset", "list", "--json"], {
      threadId: "thr_sample0001", cwd: "/repos/acme-app",
    });
    assert.equal(read.exitCode, 0, read.stderr);
    const parsed = JSON.parse(read.stdout ?? "{}") as { presets?: { id: string }[] };
    assert.ok(parsed.presets?.some((preset) => preset.id === "tdd-bugfix"));
    runtime.dispose();
    state.db.close();
  });

  it("registers only kebab-case CLI descriptors that BB accepts and that resolve", async () => {
    const dataDir = tempDir("wh-cli-commands-");
    const { bb, state } = createMockBb(dataDir);
    const runtime = createWorkflowServerRuntime({
      bb, dataDir, host: createFakeHost(createVirtualClock()),
      threads: createFakeThreads(), skills: createFakeSkills(),
      clock: createVirtualClock(), hash: createHashPort(),
      startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
    });
    try {
      assert.ok(state.cli);
      const commands = state.cli.commands;
      assert.ok(commands.length > 0);
      for (const command of commands) {
        // BB's host rejects the whole plugin when any name has a space or capital.
        assert.match(command.name, /^[a-z0-9-]+$/u, `BB rejects cli command name ${JSON.stringify(command.name)}`);
        assert.ok(command.summary.trim().length > 0, `missing summary for ${command.name}`);
        assert.ok(command.usage.trim().length > 0, `missing usage for ${command.name}`);
        assert.ok(command.usage.startsWith(`bb workflow-harness ${command.name}`), command.usage);
      }
      const registered = new Set(commands.map((command) => command.name));
      assert.ok(registered.has("catalog"), "the catalog read group must register");
      assert.ok(registered.has("node-pack"), "the node-pack group must register");
      assert.ok(registered.has("policy"), "the policy read/write group must register");
      for (const actionName of WORKFLOW_ACTION_NAMES) {
        const [group] = WORKFLOW_ACTIONS[actionName].cliPath.split(/\s+/u).slice(1);
        assert.ok(registered.has(group ?? ""), `cli group ${group} is not registered`);
      }
      const ctx = { threadId: "thr_sample0001", cwd: "/repos/acme-app" };
      const invocations = [
        ["call", "preset.list", "--json"],
        ["preset", "list", "--json"],
        ["profile", "list", "--json"],
        ["run", "list", "--json"],
        ["policy", "get", "--json"],
        ["artifact", "list", "--run-id", "run_sample0001", "--json"],
      ];
      for (const argv of invocations) {
        const result = await state.cli.run(argv, ctx);
        assert.doesNotMatch(result.stderr ?? "", /UNKNOWN_(?:COMMAND|ACTION)/u, `bb workflow-harness ${argv.join(" ")}`);
      }
    } finally {
      runtime.dispose();
      state.db.close();
    }
  });

  it("configures tools strictly from verified spawn nonces or registered active threads", async () => {
    const dataDir = tempDir("wh-auth-data-");
    const { bb, state } = createMockBb(dataDir);
    const runtime = createWorkflowServerRuntime({
      bb, dataDir, host: createFakeHost(createVirtualClock()),
      threads: createFakeThreads(), skills: createFakeSkills(),
      clock: createVirtualClock(), hash: createHashPort(),
      startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
    });
    const created = await runtime.createRunFromPreset({
      presetId: "tdd-bugfix", projectId: "proj_sample0001", projectKey: "acme-app",
      hostId: "host_sample0001", environmentId: "env_sample0001",
      environmentPath: "/repos/acme-app", baseBranch: "main",
    });
    await runtime.store.putRun({ ...created.run, status: "running", approvedGraphHash: created.graphHash });
    const now = Date.now();
    await runtime.store.insertNodeExecution({
      id: "exec_registered01", runId: created.runId, nodeId: "repro_and_fix",
      parentExecId: null, itemKey: null, visitIndex: 0, attempt: 0, fence: 1,
      status: "running", routeTo: null, threadId: "thr_sample0307", spawnNonce: "nonce_registered",
      providerId: "pi", model: "deepseek-v4.1-flash-free", vendorFamily: "deepseek",
      quotaPoolKey: null, workspaceMode: "scoped_inplace", workspacePath: "/repos/acme-app",
      allowedScope: ["src/**"], beforeFingerprint: null, afterFingerprint: null,
      postSubmitHashes: null, snapshotSha: null, reuseCount: 0, output: null,
      error: null, startedAt: now, finishedAt: null,
    });
    const configure = state.configure;
    assert.ok(configure);
    const context = (
      threadId: string,
      metadata: Record<string, unknown>,
      extra: Partial<{ originKind: "fork" | null; parentThreadId: string | null; sourceThreadId: string | null }> = {},
    ): PluginAgentConfigurationContext => ({
      pluginMetadata: metadata as PluginAgentConfigurationContext["pluginMetadata"],
      thread: {
        id: threadId, title: null,
        parentThreadId: extra.parentThreadId ?? null,
        sourceThreadId: extra.sourceThreadId ?? null,
      },
      project: { id: "proj_sample0001", kind: "standard", name: "acme-app", gitRemoteUrl: null },
      environment: null, host: null,
      provider: { id: "pi", model: "deepseek-v4.1-flash-free", capabilities: { supportsNativeUserQuestion: false } },
      origin: { kind: extra.originKind ?? null, pluginId: null },
    });

    const forged = configure(context("thr_sample0302", { managed: true, runId: created.runId }));
    assert.deepEqual(forged.tools, ["wh_status"]);
    assert.deepEqual(forged.skills, []);

    const registered = configure(context("thr_sample0307", {}));
    assert.deepEqual(registered.tools, ["wh_status", "wh_submit_node", "wh_request_gate"]);
    assert.deepEqual(registered.skills, []);

    runtime.issueSpawnNonce(
      { runId: created.runId, nodeExecId: "exec_nonce01", visitIndex: 0, attempt: 0 },
      "nonce_sample_valid01",
    );
    const metadata = {
      managed: true, runId: created.runId, nodeExecId: "exec_nonce01",
      visitIndex: 0, attempt: 0, spawnNonce: "nonce_sample_valid01",
    };
    const valid = configure(context("thr_sample0309", metadata));
    assert.deepEqual(valid.tools, ["wh_status", "wh_submit_node", "wh_request_gate"]);
    const replay = configure(context("thr_sample0308", metadata));
    assert.deepEqual(replay.tools, ["wh_status"]);

    const fork = configure(context("thr_sample0307", {}, { originKind: "fork" }));
    assert.deepEqual(fork.tools, ["wh_status"]);
    const descendant = configure(context("thr_sample0301", {}, { parentThreadId: "thr_sample0307" }));
    assert.deepEqual(descendant.tools, ["wh_status"]);
    const human = configure(context("thr_sample0303", {}));
    assert.deepEqual(human.tools, ["wh_inspect", "wh_launch", "wh_control"]);
    assert.deepEqual(human.skills, ["workflow-harness"]);

    const whControl = state.tools.get("wh_control");
    assert.ok(whControl);
    const blocked = await whControl.execute(
      { action: "artifact.waive", runId: created.runId, artifactId: "x", reason: "x" },
      { threadId: "thr_sample0303", projectId: "proj_sample0001", signal: new AbortController().signal },
    ) as { isError?: boolean };
    assert.equal(blocked.isError, true);
    assert.match(toolText(blocked), /INVALID_INPUT|artifact\.waive/u);

    await runtime.store.insertNodeExecution({
      id: "exec_submit01", runId: created.runId, nodeId: "repro_and_fix",
      parentExecId: null, itemKey: null, visitIndex: 1, attempt: 0, fence: 5,
      status: "running", routeTo: null, threadId: "thr_sample0310", spawnNonce: "nonce_worker",
      providerId: "pi", model: "deepseek-v4.1-flash-free", vendorFamily: "deepseek",
      quotaPoolKey: null, workspaceMode: "scoped_inplace", workspacePath: "/repos/acme-app",
      allowedScope: ["src/**"], beforeFingerprint: null, afterFingerprint: null,
      postSubmitHashes: null, snapshotSha: null, reuseCount: 0, output: null,
      error: null, startedAt: now, finishedAt: null,
    });
    const whSubmit = state.tools.get("wh_submit_node");
    assert.ok(whSubmit);
    const stale = await whSubmit.execute(
      { nodeExecId: "exec_submit01", visitIndex: 1, attempt: 0, fence: 4, output: { ok: true } },
      { threadId: "thr_sample0310", projectId: "proj_sample0001", signal: new AbortController().signal },
    );
    assert.equal(toolJson(stale)["code"], "stale_fence");
    const wrongThread = await whSubmit.execute(
      { nodeExecId: "exec_submit01", visitIndex: 1, attempt: 0, fence: 5, output: { ok: true } },
      { threadId: "thr_sample0306", projectId: "proj_sample0001", signal: new AbortController().signal },
    ) as { isError?: boolean };
    assert.equal(wrongThread.isError, true);
    assert.match(toolText(wrongThread), /THREAD_MISMATCH/iu);

    const statusTool = state.tools.get("wh_status");
    assert.ok(statusTool);
    const statusResult = await statusTool.execute(
      { runId: created.runId },
      { threadId: "thr_sample0310", projectId: "proj_sample0001", signal: new AbortController().signal },
    );
    assert.ok(toolText(statusResult).length <= 12_000);
    runtime.dispose();
    state.db.close();
  });
});

describe("real-git E2E · tdd-bugfix", () => {
  it("edits a real file, runs real gates, blind-reviews with a heterogeneous vendor, loops, and commits", async () => {
    const repo = makeRepo(
      "wh-e2e-tdd-",
      [
        'import { readFileSync } from "node:fs";',
        'const source = readFileSync("src/app.ts", "utf8");',
        'if (!source.includes("value = 2")) { console.error("value is not 2"); process.exit(1); }',
      ].join("\n"),
    );
    const { state, runtime, threads } = createE2eRuntime({
      onSpawn(request) {
        if (request.title.includes("Reproduce the failure")) {
          writeFileSync(path.join(request.workspacePath, "src", "app.ts"), "export const value = 2;\n");
        }
      },
    });
    await runtime.executeAction(
      "policy.update",
      { projectId: "proj_sample0001", project: { gates: { fast: ["node verify.mjs"], milestone: ["node verify.mjs"] } } },
      verifiedActionCaller,
    );
    const created = await runtime.createRunFromPreset({
      presetId: "tdd-bugfix", projectId: "proj_sample0001", projectKey: "acme-app",
      hostId: "host_sample0001", environmentId: "env_sample0001",
      environmentPath: repo, baseBranch: "main", originThreadId: "thr_sample0304",
      runInput: { task: "make src/app.ts export value 2" },
    });
    assert.equal(created.run.presetScope, "builtin");

    const approved = await state.rpcHandlers["runApproveGraph"]?.(
      { runId: created.runId, graphHash: created.graphHash }, verifiedClient,
    ) as { status: string };
    assert.equal(approved.status, "queued");
    const started = await state.rpcHandlers["runStart"]?.(
      { runId: created.runId }, verifiedClient,
    ) as { runId: string; status: string };
    assert.equal(started.status, "running");

    const repro0 = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "repro_and_fix" && record.visitIndex === 0);
    assert.ok(repro0?.threadId);
    assert.equal(repro0.fence > 0, true);
    assert.equal(readFileSync(path.join(repo, "src", "app.ts"), "utf8"), "export const value = 2;\n");
    assert.equal(threads.spawns[0]?.providerId, "pi");
    assert.equal(threads.spawns[0]?.model, "deepseek-v4.1-flash-free");

    const whSubmit = state.tools.get("wh_submit_node");
    assert.ok(whSubmit);
    const toolCtx = (threadId: string) => ({
      threadId, projectId: "proj_sample0001", signal: new AbortController().signal,
    });
    await whSubmit.execute({
      nodeExecId: repro0.id, visitIndex: 0, attempt: 0, fence: repro0.fence,
      output: { summary: "reproduced and fixed" },
    }, toolCtx(repro0.threadId));

    const review0 = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "blind_review" && record.visitIndex === 0);
    assert.ok(review0?.threadId);
    const reviewSpawn = threads.spawns.find((spawn) => spawn.nodeExecId === review0.id);
    assert.ok(reviewSpawn);
    assert.equal(reviewSpawn.providerId, "antigravity-pro");
    assert.equal(reviewSpawn.model, "gemini-4-hydrogen");
    const verify0 = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "verify_gates" && record.visitIndex === 0);
    assert.equal(verify0?.status, "passed");

    await whSubmit.execute({
      nodeExecId: review0.id, visitIndex: 0, attempt: 0, fence: review0.fence,
      output: {
        verdict: "fail", summary: "the fix still needs a review round",
        findings: [{
          findingKey: "fnd_value", severity: "P1", status: "open",
          title: "Value not verified", detail: "src/app.ts needs value = 2",
          file: "src/app.ts", line: 1, proof: "node verify.mjs fails before the fix",
        }],
        closures: [],
      },
    }, toolCtx(review0.threadId));

    const repro1 = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "repro_and_fix" && record.visitIndex === 1);
    assert.ok(repro1?.threadId);
    assert.notEqual(repro1.threadId, repro0.threadId);
    await whSubmit.execute({
      nodeExecId: repro1.id, visitIndex: 1, attempt: 0, fence: repro1.fence,
      output: { summary: "kept value = 2 and re-ran the test" },
    }, toolCtx(repro1.threadId));

    const review1 = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "blind_review" && record.visitIndex === 1);
    assert.ok(review1?.threadId);
    assert.equal(review1.threadId, review0.threadId);
    assert.equal(review1.reuseCount, 1);
    assert.ok(threads.sent.some((entry) => entry.threadId === review0.threadId && entry.prompt.includes("visit_index=1")));

    await whSubmit.execute({
      nodeExecId: review1.id, visitIndex: 1, attempt: 0, fence: review1.fence,
      output: {
        verdict: "pass", summary: "the fix holds",
        findings: [],
        closures: [{ findingKey: "fnd_value", proof: "node verify.mjs passes after the fix" }],
      },
    }, toolCtx(review1.threadId));

    const finalRun = await runtime.getRunOrThrow(created.runId);
    assert.equal(finalRun.status, "succeeded");
    const finding = (await runtime.store.listArtifacts(created.runId))
      .find((artifact) => artifact.kind === "finding");
    assert.equal(finding?.status, "closed");
    assert.match(git(repo, "log", "-1", "--pretty=%s"), /fix: address the reproduced failure/u);
    assert.match(git(repo, "log", "-1", "--pretty=%B"), new RegExp(`Workflow-Harness-Run: ${created.runId}`, "u"));
    assert.match(git(repo, "show", "--name-only", "--pretty=", "HEAD"), /src\/app\.ts/u);
    runtime.dispose();
    state.db.close();
  });
});

describe("real-git E2E · arena-interrogate", () => {
  it("seeds dirty worktrees, probes both adversaries, cross-judges, gates, merges the winner, and cleans up", async () => {
    const repo = makeRepo(
      "wh-e2e-arena-",
      'import { existsSync } from "node:fs";\nif (!existsSync("src/app.ts")) process.exit(1);\n',
    );
    writeFileSync(path.join(repo, "seed-note.txt"), "dirty working tree seed\n");
    const seededObserved: string[] = [];
    const { state, runtime, threads } = createE2eRuntime({
      onSpawn(request) {
        if (!request.title.includes("Arena candidate seats")) return;
        const seedPath = path.join(request.workspacePath, "seed-note.txt");
        seededObserved.push(readFileSync(seedPath, "utf8"));
        // The seed file is context, not part of the candidate commit.
        rmSync(seedPath, { force: true });
        const itemKey = request.title.endsWith(" · minimal") ? "minimal" : "structural";
        const value = itemKey === "minimal" ? 2 : 3;
        writeFileSync(path.join(request.workspacePath, "src", "app.ts"), `export const value = ${value};\n`);
        writeFileSync(
          path.join(request.workspacePath, "probe.mjs"),
          `import { readFileSync } from "node:fs";\nif (!readFileSync("src/app.ts", "utf8").includes("value = ${value}")) process.exit(1);\n`,
        );
        return {
          output: JSON.stringify({
            summary: `seat ${itemKey} implemented value = ${value}`,
            probes: [{ probeKey: `repro-${itemKey}`, command: "node probe.mjs" }],
          }),
        };
      },
    });
    await runtime.executeAction(
      "policy.update",
      { projectId: "proj_sample0001", project: { gates: { fast: ["node verify.mjs"] } } },
      verifiedActionCaller,
    );
    const created = await runtime.createRunFromPreset({
      presetId: "arena-interrogate", projectId: "proj_sample0001", projectKey: "acme-app",
      hostId: "host_sample0001", environmentId: "env_sample0001",
      environmentPath: repo, baseBranch: "main", originThreadId: "thr_sample0305",
      runInput: { task: "make src/app.ts export the best value" },
    });
    await state.rpcHandlers["runApproveGraph"]?.(
      { runId: created.runId, graphHash: created.graphHash }, verifiedClient,
    );
    const started = await state.rpcHandlers["runStart"]?.(
      { runId: created.runId }, verifiedClient,
    ) as { status: string };
    assert.equal(started.status, "running");
    const seatSpawns = threads.spawns.filter((spawn) => spawn.title.includes("Arena candidate seats"));
    assert.equal(seatSpawns.length, 2);
    assert.deepEqual(
      seatSpawns.map((spawn) => spawn.providerId).sort(),
      ["antigravity-pro", "pi"],
    );
    const worktrees = await runtime.store.listWorktrees(created.runId);
    assert.equal(worktrees.length, 2);
    assert.ok(worktrees.every((record) => record.state === "kept"));
    for (const record of worktrees) {
      assert.equal(existsSync(record.path), true);
    }
    assert.deepEqual(seededObserved, ["dirty working tree seed\n", "dirty working tree seed\n"]);
    assert.equal(
      worktrees.find((record) => record.itemKey === "minimal")?.path
        ? readFileSync(path.join(worktrees.find((record) => record.itemKey === "minimal")?.path ?? "", "src", "app.ts"), "utf8")
        : "",
      "export const value = 2;\n",
    );
    assert.equal(
      worktrees.find((record) => record.itemKey === "structural")?.path
        ? readFileSync(path.join(worktrees.find((record) => record.itemKey === "structural")?.path ?? "", "src", "app.ts"), "utf8")
        : "",
      "export const value = 3;\n",
    );
    // The main checkout keeps its dirty untracked seed and its original file.
    assert.equal(readFileSync(path.join(repo, "src", "app.ts"), "utf8"), "export const value = 1;\n");
    assert.equal(readFileSync(path.join(repo, "seed-note.txt"), "utf8"), "dirty working tree seed\n");

    const verifyRepros = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "verify_repros");
    assert.equal(verifyRepros?.status, "passed");
    const probeOutput = verifyRepros?.output as { probes?: { worktreePath?: string; exitCode: number }[] };
    assert.equal(probeOutput.probes?.length, 2);
    assert.ok(probeOutput.probes?.every((probe) => probe.exitCode === 0));
    assert.deepEqual(
      [...new Set(probeOutput.probes?.map((probe) => probe.worktreePath) ?? [])].sort(),
      worktrees.map((record) => record.path).sort(),
    );

    const judge = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "cross_judge");
    assert.ok(judge?.threadId);
    const whSubmit = state.tools.get("wh_submit_node");
    assert.ok(whSubmit);
    await whSubmit.execute({
      nodeExecId: judge.id, visitIndex: 0, attempt: 0, fence: judge.fence,
      output: { winner: "structural", justifications: ["structural probe passed and keeps the module organized"] },
    }, { threadId: judge.threadId, projectId: "proj_sample0001", signal: new AbortController().signal });

    const finalRun = await runtime.getRunOrThrow(created.runId);
    assert.equal(finalRun.status, "succeeded");
    assert.equal(readFileSync(path.join(repo, "src", "app.ts"), "utf8"), "export const value = 3;\n");
    assert.match(git(repo, "log", "-1", "--pretty=%s"), /Merge the selected winner worktree: structural/u);
    assert.match(git(repo, "status", "--porcelain=v1", "--untracked-files=no"), /^$/u);
    assert.equal(existsSync(path.join(repo, "seed-note.txt")), true);
    for (const record of worktrees) {
      assert.equal(existsSync(record.path), false);
    }
    const finalWorktrees = await runtime.store.listWorktrees(created.runId);
    assert.ok(finalWorktrees.every((record) => record.state === "cleaned"));
    const gateExec = runtime.store.listNodeExecutionsSync(created.runId)
      .find((record) => record.nodeId === "verify_winner_gates");
    assert.equal(gateExec?.status, "passed");
    runtime.dispose();
    state.db.close();
  });
});
