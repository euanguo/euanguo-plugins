import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { diffTreeFingerprints, type ModelCandidate, type TreeFingerprint } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { sliceGraphFromEntry } from "../lib/graph-slice.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, missingGateTiersForGraph, type GlobalPolicy } from "../lib/policy.ts";
import { loadRunState } from "../kernel/state.ts";
import { createWorkflowEngine, type WorkflowEngine } from "../kernel/engine.ts";
import type { KernelPorts, WorkflowRunRecord } from "../kernel/ports.ts";
import { compilePrompt } from "../kernel/prompt-compiler.ts";
import { captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { createWorkflowServerRuntime, type WorkflowServerRuntime } from "../server.ts";
import { createSpawnNonceRegistry, createThreadPort } from "../server/bb-adapters.ts";
import { readBbCatalog } from "../server/bb-catalog.ts";
import { candidateMatchesProvider } from "../hooks/catalog-logic.ts";
import type { CatalogProviderView } from "../hooks/use-workflow-data.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort,
  createTestPorts, createVirtualClock, type TestPorts,
} from "./support/kernel-fakes.ts";

/**
 * Regression coverage for the nine real-run dogfooding findings (#P0-1…#P2-9).
 *
 * Every case is written from the failure the operator actually hit: a live
 * repository writing an ignored WAL file, a rejected submission that left the
 * run `running`, and a stale builtin model id that only failed after the thread
 * had already been created.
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

function makeRepo(): string {
  const repo = tempDir("wh-dogfood-repo-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "harness@example.invalid");
  git(repo, "config", "user.name", "Harness Test");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 1;\n");
  writeFileSync(path.join(repo, ".gitignore"), "data/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return repo;
}

const POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm run lint"], milestone: ["npm test"] },
});

function profile(id: string, cascade: readonly ModelCandidate[]) {
  return { id, label: id, skills: [], modelCascade: [...cascade] };
}

function readonlyAgentGraph(id = "work"): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: `dogfood-${id}`, title: `Dogfood ${id}`,
    steps: [{
      kind: "agent", id, label: "Inspect", profile: "coder_fast", skills: [],
      workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Inspect only.",
    }],
  }));
}

interface Harness {
  readonly test: TestPorts;
  readonly engine: WorkflowEngine;
  readonly runId: string;
}

async function boot(
  graph: WorkflowGraph,
  profiles: readonly ReturnType<typeof profile>[],
  options: { readonly baseSha?: string | null } = {},
): Promise<Harness> {
  const test = createTestPorts();
  const engine = createWorkflowEngine(test.ports);
  const runId = "run_dogfood01";
  const graphHash = test.hash.sha256Hex(canonicalJsonStringify(graph));
  const now = test.clock.nowMs();
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_sample0001",
    environmentId: "env_checkout", environmentPath: "/repos/acme-app", baseBranch: "main",
    originThreadId: null, title: graph.title, presetId: null, presetScope: "dynamic",
    graphVersion: 1, graphHash, graph, policy: POLICY, runInput: { task: "fix it" },
    status: "awaiting_graph_approval", baseSha: options.baseSha ?? "base0001",
    activeCheckpointSha: null, activeDurationMs: 0, activeSince: null, spentUsd: 0,
    approvedGraphHash: null, createdAt: now, updatedAt: now,
  };
  await test.store.putRun(run);
  for (const entry of profiles) await test.store.setConfig(`profile:${entry.id}`, entry);
  await engine.approveGraph({ runId, graphHash, callerVerifiedUi: true });
  await engine.startRun({ runId });
  return { test, engine, runId };
}

async function executions(harness: Harness) {
  return harness.test.store.listNodeExecutions(harness.runId);
}

/* ---------------------------------------------------------------- #P0-1 --- */

describe("P0-1 · read-only drifts ignore `.gitignore`d runtime files", () => {
  it("keeps the comparison empty for ignored writes and names real drift", async () => {
    const repo = makeRepo();
    mkdirSync(path.join(repo, "data"), { recursive: true });
    writeFileSync(path.join(repo, "data", "app.db-wal"), "wal-1\n");
    const before = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });

    // A background dev server writes its WAL and a cache database.
    writeFileSync(path.join(repo, "data", "app.db-wal"), "wal-2\n");
    writeFileSync(path.join(repo, "data", "cache.db"), "cache\n");
    const afterIgnored = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });
    assert.notEqual(afterIgnored.ignoredDigest, before.ignoredDigest);
    assert.deepEqual(diffTreeFingerprints(before, afterIgnored), []);
    assert.deepEqual(diffTreeFingerprints(before, afterIgnored, { includeIgnored: true }), ["ignored"]);

    // A tracked edit is `status` drift.
    writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 2;\n");
    const tracked = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });
    assert.deepEqual(diffTreeFingerprints(afterIgnored, tracked), ["status"]);

    // A new untracked file is `untracked` drift (and a status entry).
    writeFileSync(path.join(repo, "notes.txt"), "note\n");
    const untracked = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });
    const untrackedDrift = diffTreeFingerprints(tracked, untracked);
    assert.ok(untrackedDrift.includes("untracked"), untrackedDrift.join(","));
    assert.ok(!untrackedDrift.includes("ignored"), untrackedDrift.join(","));

    // A git-hook/config edit is `gitMeta` drift.
    git(repo, "config", "harness.tamper", "detected");
    const meta = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });
    assert.deepEqual(diffTreeFingerprints(untracked, meta), ["gitMeta"]);

    // Deleting an ignored file moves the ignored digest only.
    unlinkSync(path.join(repo, "data", "app.db-wal"));
    const deleted = await captureWorkspaceFingerprint({ repoPath: repo, workspaceMode: "repo_tree_readonly" });
    assert.notEqual(deleted.ignoredDigest, meta.ignoredDigest);
    assert.deepEqual(diffTreeFingerprints(meta, deleted), []);
  });

  it("accepts a submission whose only change was ignored bytes", async () => {
    const harness = await boot(readonlyAgentGraph(), [profile("coder_fast", [{ providerId: "pi", model: "m1" }])]);
    const step = await harness.engine.stepRun(harness.runId);
    const work = step.dispatched[0];
    assert.ok(work);
    const stamps: TreeFingerprint[] = [
      harness.test.host.fingerprintStamp("repo_tree_readonly"),
      { ...harness.test.host.fingerprintStamp("repo_tree_readonly"), ignoredDigest: "a".repeat(64) },
    ];
    let index = 0;
    harness.test.host.captureWorkspaceFingerprint = async () => stamps[Math.min(index++, stamps.length - 1)] as TreeFingerprint;
    const submitted = await harness.engine.submitNodeOutput({
      runId: harness.runId, nodeExecId: work.nodeExecId, visitIndex: work.visitIndex,
      attempt: work.attempt, fence: work.fence, output: { inspected: true },
    });
    assert.equal(submitted.accepted, true);
    assert.equal(submitted.error, undefined);
  });

  it("names the drifted field on a real read-only failure", async () => {
    const harness = await boot(readonlyAgentGraph(), [profile("coder_fast", [{ providerId: "pi", model: "m1" }])]);
    const step = await harness.engine.stepRun(harness.runId);
    const work = step.dispatched[0];
    assert.ok(work);
    harness.test.host.state.treeDigest = "tree-drifted";
    const submitted = await harness.engine.submitNodeOutput({
      runId: harness.runId, nodeExecId: work.nodeExecId, visitIndex: work.visitIndex,
      attempt: work.attempt, fence: work.fence, output: { inspected: true },
    });
    assert.equal(submitted.accepted, false);
    assert.match(submitted.error ?? "", /^readonly_tree_drift \(/u);
    assert.match(submitted.error ?? "", /status/u);
    const record = (await executions(harness)).find((entry) => entry.id === work.nodeExecId);
    assert.ok(record);
    assert.deepEqual((record.output as { driftFields?: string[] }).driftFields, ["status", "untracked", "gitMeta"]);
  });
});

/* ---------------------------------------------------------- runtime mock --- */

interface MockBbState {
  readonly db: DatabaseSync;
  readonly tools: Map<string, { execute(params: unknown, ctx: unknown): unknown }>;
  cli: { run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }> } | null;
}

interface MockProviders {
  readonly list?: () => Promise<readonly { readonly id: string; readonly available?: boolean }[]>;
  readonly models?: (args: { readonly providerId: string }) => Promise<{ readonly models?: readonly { readonly model: string }[] }>;
}

function createMockBb(dataDir: string, providers?: MockProviders): { bb: BbPluginApi; state: MockBbState } {
  const db = new DatabaseSync(":memory:");
  const state: MockBbState = { db, tools: new Map(), cli: null };
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => { for (const sql of statements) db.exec(sql); },
      experimental_directory: () => dataDir,
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish() {} },
    rpc: { register() {} },
    cli: {
      register: (spec: { run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }> }) => { state.cli = spec; },
    },
    agents: {
      configure() {},
      registerTool: (tool: { name: string; execute(params: unknown, ctx: unknown): unknown }) => { state.tools.set(tool.name, tool); },
    },
    events: { on() {} },
    ui: { registerMentionProvider() {} },
    sdk: { providers },
    onDispose() {},
  };
  return { bb: bb as unknown as BbPluginApi, state };
}

function createRuntime(options: { readonly providers?: MockProviders } = {}) {
  const dataDir = tempDir("wh-dogfood-data-");
  const { bb, state } = createMockBb(dataDir, options.providers);
  const clock = createVirtualClock();
  const host = createFakeHost(clock);
  const threads = createFakeThreads();
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, host, threads, skills: createFakeSkills(), clock,
    hash: createHashPort(), startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
  });
  return { runtime, state, host, threads };
}

function toolText(result: unknown): string {
  const record = result as { content?: { text?: string }[] };
  return (record.content ?? []).map((part) => part.text ?? "").join("");
}

async function seedRun(runtime: WorkflowServerRuntime, graph: WorkflowGraph, runId = "run_dogfood02") {
  const now = runtime.ports.clock.nowMs();
  const graphHash = runtime.ports.hash.sha256Hex(canonicalJsonStringify(graph));
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_sample0001",
    environmentId: "env_checkout", environmentPath: "/repos/acme-app", baseBranch: "main",
    originThreadId: null, title: graph.title, presetId: null, presetScope: "dynamic",
    graphVersion: 1, graphHash, graph, policy: POLICY, runInput: { task: "fix it" },
    status: "awaiting_graph_approval", baseSha: "base0001", activeCheckpointSha: null,
    activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
    createdAt: now, updatedAt: now,
  };
  await runtime.store.putRun(run);
  await runtime.store.setConfig("profile:coder_fast", profile("coder_fast", [{ providerId: "pi", model: "m1" }]));
  await runtime.engine.approveGraph({ runId, graphHash, callerVerifiedUi: true });
  await runtime.engine.startRun({ runId });
  await runtime.driveRun(runId);
  return { runId, graphHash };
}

/* ---------------------------------------------------------------- #P0-2 --- */

describe("P0-2 · a rejected submission that failed the node still drives the run", () => {
  it("settles the run to blocked instead of leaving it `running`", async () => {
    const { runtime, state, host, threads } = createRuntime();
    const { runId } = await seedRun(runtime, readonlyAgentGraph());
    const work = runtime.store.listNodeExecutionsSync(runId)[0];
    assert.ok(work?.threadId);
    // The tree moved under a read-only agent: the submission is rejected and the
    // attempt settles as `failed`.
    host.state.treeDigest = "tree-drifted";
    const tool = state.tools.get("wh_submit_node");
    assert.ok(tool);
    const result = await tool.execute({
      nodeExecId: work.id, visitIndex: work.visitIndex, attempt: work.attempt,
      fence: work.fence, output: { inspected: true },
    }, { threadId: work.threadId, projectId: "proj_sample0001" });
    const text = toolText(result);
    assert.match(text, /"accepted":false/u);
    assert.match(text, /readonly_tree_drift/u);
    const record = runtime.store.listNodeExecutionsSync(runId).find((entry) => entry.id === work.id);
    assert.equal(record?.status, "failed");
    const run = runtime.store.getRunSync(runId);
    assert.equal(run?.status, "blocked", "the engine must have been driven after the failure");
    assert.equal(threads.spawns.length, 1);
    runtime.dispose();
    state.db.close();
  });
});

/* ---------------------------------------------------------------- #P0-3 --- */

describe("P0-3 · live model resolution and cascade fallback", () => {
  it("resolves a vendor-prefixed model and rejects an unavailable provider", async () => {
    const mock = { bb: null as unknown as BbPluginApi };
    const dataDir = tempDir("wh-dogfood-resolve-");
    const built = createMockBb(dataDir, {
      list: async () => [
        { id: "pi", available: true },
        { id: "claude-code", available: false },
      ],
      models: async ({ providerId }) => ({
        models: providerId === "pi" ? [{ model: "pi/vendor/deepseek-v4.1-flash-free" }] : [],
      }),
    });
    mock.bb = built.bb;
    const port = createThreadPort(mock.bb, { spawnNonces: createSpawnNonceRegistry(), getHostId: () => "host_sample0001" });
    assert.ok(port.resolveCandidate);
    const resolved = await port.resolveCandidate({ providerId: "pi", model: "deepseek-v4.1-flash-free" });
    assert.deepEqual(resolved, { providerId: "pi", model: "pi/vendor/deepseek-v4.1-flash-free" });
    const unavailable = await port.resolveCandidate({ providerId: "claude-code", model: "claude-sonnet-4-5" });
    assert.equal(unavailable, null);
    const unknown = await port.resolveCandidate({ providerId: "nope", model: "m" });
    assert.equal(unknown, null);
    built.state.db.close();
  });

  it("fails open when no catalog is available", async () => {
    const dataDir = tempDir("wh-dogfood-resolve-open-");
    const built = createMockBb(dataDir, { list: async () => [] });
    const port = createThreadPort(built.bb, { spawnNonces: createSpawnNonceRegistry(), getHostId: () => "host_sample0001" });
    const candidate = { providerId: "pi", model: "deepseek-v4.1-flash-free" };
    assert.deepEqual(await port.resolveCandidate?.(candidate), candidate);
    built.state.db.close();
  });

  it("cascades a synchronous spawn failure to the next healthy model", async () => {
    const harness = await boot(readonlyAgentGraph(), [
      profile("coder_fast", [{ providerId: "broken", model: "dead-model" }, { providerId: "pi", model: "good-model" }]),
    ]);
    const originalSpawn = harness.test.threads.spawn.bind(harness.test.threads);
    const attempted: ModelCandidate[] = [];
    harness.test.threads.spawn = async (request) => {
      attempted.push({ providerId: request.providerId, model: request.model });
      if (request.providerId === "broken") throw new Error("Command thread.start failed: Failed to resolve model");
      return originalSpawn(request);
    };
    const step = await harness.engine.stepRun(harness.runId);
    const work = step.dispatched[0];
    assert.ok(work);
    assert.deepEqual(attempted, [
      { providerId: "broken", model: "dead-model" },
      { providerId: "pi", model: "good-model" },
    ]);
    const record = (await executions(harness)).find((entry) => entry.id === work.nodeExecId);
    assert.equal(record?.providerId, "pi");
    assert.equal(record?.model, "good-model");
    assert.equal(step.status, "running");
  });

  it("skips a candidate the host cannot resolve without spawning it", async () => {
    const harness = await boot(readonlyAgentGraph(), [
      profile("coder_fast", [{ providerId: "claude-code", model: "claude-sonnet-4-5" }, { providerId: "pi", model: "good-model" }]),
    ]);
    harness.test.threads.resolveCandidate = async (candidate) =>
      candidate.providerId === "claude-code" ? null : candidate;
    const step = await harness.engine.stepRun(harness.runId);
    assert.equal(harness.test.threads.spawns.length, 1);
    assert.equal(harness.test.threads.spawns[0]?.providerId, "pi");
    const record = (await executions(harness)).find((entry) => entry.id === step.dispatched[0]?.nodeExecId);
    assert.equal(record?.model, "good-model");
  });

  it("cascades an async `thread.failed` on a single agent node", async () => {
    const harness = await boot(readonlyAgentGraph(), [
      profile("coder_fast", [{ providerId: "first", model: "m1" }, { providerId: "second", model: "m2" }]),
    ]);
    const first = await harness.engine.stepRun(harness.runId);
    const work = first.dispatched[0];
    assert.ok(work?.threadId);
    const failed = await harness.engine.failExecutionByThread({
      threadId: work.threadId, error: "Command thread.start failed: Failed to resolve Pi model",
    });
    assert.equal(failed?.accepted, true);
    const cascade = (await harness.test.store.listEvents(harness.runId))
      .filter((event) => event.eventType === "node_cascade_fallback");
    assert.equal(cascade.length, 1);
    assert.ok(cascade[0]);
    assert.equal((cascade[0].payload as { to?: string }).to, "second/m2");
    const retry = await harness.engine.stepRun(harness.runId);
    const attempt = retry.dispatched.find((entry) => entry.nodeId === "work");
    assert.equal(attempt?.attempt, 1);
    const rows = await executions(harness);
    assert.equal(rows.at(-1)?.model, "m2");
    assert.equal(retry.status, "running");
  });

  it("cascades an async `thread.failed` on a fan-out seat without failing the fanout", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "dogfood-seat", title: "Dogfood seat",
      steps: [{
        kind: "fanout", id: "seats", label: "Seats",
        items: { kind: "static", entries: [{ seat: "one" }] },
        maxConcurrency: 1, workspaceMode: "scoped_inplace",
        childScopeBinding: { kind: "static_per_item", scopes: [["src/**"]] },
        joinPolicy: "all",
        child: {
          kind: "agent", label: "Seat", profile: "coder_fast", skills: [],
          inputs: [], instructions: "Edit only your own scope.",
        },
      }],
    }));
    const harness = await boot(graph, [
      profile("coder_fast", [
        { providerId: "first", model: "m1" },
        { providerId: "missing", model: "ghost" },
        { providerId: "second", model: "m2" },
      ]),
    ]);
    harness.test.threads.resolveCandidate = async (candidate) =>
      candidate.providerId === "missing" ? null : candidate;
    harness.test.host.state.scopedFiles.set("src/a.ts", "sha-a");
    const first = await harness.engine.stepRun(harness.runId);
    const parent = first.dispatched[0];
    assert.ok(parent);
    const child = (await executions(harness)).find((entry) => entry.parentExecId === parent.nodeExecId);
    assert.ok(child?.threadId);
    const failed = await harness.engine.failExecutionByThread({ threadId: child.threadId, error: "turn_failed: rate-limit" });
    assert.equal(failed?.accepted, true);
    const rows = await executions(harness);
    const stale = rows.find((entry) => entry.id === child.id);
    assert.equal(stale?.status, "stale");
    assert.match(stale?.error ?? "", /rate-limit/u);
    const replacement = rows.find((entry) => entry.id === `${parent.nodeExecId}:one:fb1`);
    assert.ok(replacement, rows.map((entry) => entry.id).join(","));
    assert.equal(replacement.status, "running");
    assert.equal(replacement.model, "m2");
    assert.equal(replacement.beforeFingerprint, child.beforeFingerprint);
    const respawned = harness.test.threads.spawns.at(-1);
    assert.ok(respawned?.prompt.includes(`"nodeExecId":"${replacement.id}"`),
      "replacement seat prompt must carry the replacement nodeExecId, not the stale child id");
    const cascade = (await harness.test.store.listEvents(harness.runId))
      .filter((event) => event.eventType === "fanout_seat_cascade_fallback");
    assert.equal(cascade.length, 1);

    // The live replacement still converges the fan-out to a pass.
    const submitted = await harness.engine.submitNodeOutput({
      runId: harness.runId, nodeExecId: replacement.id, visitIndex: replacement.visitIndex,
      attempt: replacement.attempt, fence: replacement.fence, output: { ok: true },
    });
    assert.equal(submitted.accepted, true);
    const done = await harness.engine.stepRun(harness.runId);
    assert.equal(done.status, "succeeded");
  });

  it("reconcileOnStartup preserves a running fan-out parent while its child seats are active", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "reconcile-fanout", title: "Reconcile fanout",
      steps: [{
        kind: "fanout", id: "seats", label: "Seats",
        items: { kind: "static", entries: [{ seat: "one" }] },
        maxConcurrency: 1, workspaceMode: "repo_tree_readonly", joinPolicy: "all",
        child: { kind: "agent", label: "Seat", profile: "coder_fast", skills: [], inputs: [], instructions: "Inspect." },
      }],
    }));
    const harness = await boot(graph, [profile("coder_fast", [{ providerId: "pi", model: "m1" }])]);
    const first = await harness.engine.stepRun(harness.runId);
    const parent = first.dispatched[0];
    assert.ok(parent);
    const report = await harness.engine.reconcileOnStartup();
    assert.equal(report.orphanedExecutions, 0);
    const parentRow = (await executions(harness)).find((entry) => entry.id === parent.nodeExecId);
    assert.equal(parentRow?.status, "running");
  });

  it("flags an unmatched cascade row for the profile editor", () => {
    const providers: readonly CatalogProviderView[] = [{
      id: "pi", name: "Pi", available: true,
      models: [{ model: "pi/vendor/deepseek-v4.1-flash-free", displayName: "d", isDefault: false, reasoningLevels: [], defaultReasoningLevel: null }],
    }];
    assert.equal(candidateMatchesProvider({ providerId: "pi", model: "deepseek-v4.1-flash-free" }, providers), true);
    assert.equal(candidateMatchesProvider({ providerId: "pi", model: "other" }, providers), false);
    assert.equal(candidateMatchesProvider({ providerId: "claude-code", model: "x" }, providers), false);
    assert.equal(candidateMatchesProvider({ providerId: "pi", model: "other" }, []), true);
  });
});

/* ---------------------------------------------------------------- #P0-4 --- */

describe("P0-4 · prompts carry the exact reducer contract", () => {
  async function promptFor(overrides: {
    readonly commitReducer?: "expand_wave_plan" | "review_verdict" | "replan_slice" | "record_decisions";
    readonly outputSchema?: Readonly<Record<string, unknown>>;
    readonly availableProfiles?: readonly string[];
  }) {
    const test = createTestPorts();
    const graph = readonlyAgentGraph();
    const now = test.clock.nowMs();
    const run: WorkflowRunRecord = {
      id: "run_prompt01", projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_sample0001",
      environmentId: "env_checkout", environmentPath: "/repos/acme-app", baseBranch: "main",
      originThreadId: null, title: graph.title, presetId: null, presetScope: "dynamic",
      graphVersion: 1, graphHash: "a".repeat(64), graph, policy: POLICY, runInput: {},
      status: "running", baseSha: null, activeCheckpointSha: null, activeDurationMs: 0,
      activeSince: now, spentUsd: 0, approvedGraphHash: null, createdAt: now, updatedAt: now,
    };
    await test.store.putRun(run);
    const state = await loadRunState(test.ports, run.id);
    assert.ok(state);
    return compilePrompt({
      ports: test.ports, state, label: "Planner", instructions: "Plan.", inputs: [], skills: [],
      workspace: { mode: "repo_tree_readonly", path: "/repos/acme-app", allowedScope: [], branch: null },
      nodeExecId: "exec_1", visitIndex: 0, attempt: 0, fence: 1, ...overrides,
    });
  }

  it("names the WavePlan shape plus the registered profile ids", async () => {
    const compiled = await promptFor({ commitReducer: "expand_wave_plan", availableProfiles: ["coder_fast", "reviewer_strong"] });
    assert.match(compiled.prompt, /# Output Contract/u);
    assert.match(compiled.prompt, /"planKey"/u);
    assert.match(compiled.prompt, /"workspaceMode":"scoped_inplace"\|"worktree"/u);
    assert.match(compiled.prompt, /scoped_inplace\\?" needs a non-empty allowedScope/u);
    assert.match(compiled.prompt, /valid `profile` ids on this machine: coder_fast, reviewer_strong/u);
    assert.ok(compiled.prompt.indexOf("# Output Contract") < compiled.prompt.indexOf("# Submission"));
  });

  it("names the ReviewVerdictOutput and SliceReplan shapes", async () => {
    const verdict = await promptFor({ commitReducer: "review_verdict" });
    assert.match(verdict.prompt, /"verdict":"pass"\|"fail"/u);
    assert.match(verdict.prompt, /"closures"/u);
    const replan = await promptFor({ commitReducer: "replan_slice", availableProfiles: ["coder_fast"] });
    assert.match(replan.prompt, /"replacements"/u);
    assert.match(replan.prompt, /2\.\.3 replacements/u);
    assert.match(replan.prompt, /valid `profile` ids/u);
    const decisions = await promptFor({ commitReducer: "record_decisions" });
    assert.match(decisions.prompt, /decision record/u);
  });

  it("appends a bounded output schema and omits the section without a reducer", async () => {
    const withSchema = await promptFor({ outputSchema: { type: "object", required: ["sliceKey"] } });
    assert.match(withSchema.prompt, /Also conform to this JSON schema/u);
    assert.match(withSchema.prompt, /"required":\["sliceKey"\]/u);
    const bare = await promptFor({});
    assert.doesNotMatch(bare.prompt, /# Output Contract/u);
  });
});

/* ---------------------------------------------------------------- #P0-5 --- */

describe("P0-5 · missing gate tiers are reported before approval", () => {
  it("lists only the tiers the graph needs and the policy cannot run", () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "dogfood-gates", title: "Gates",
      steps: [
        { kind: "host_exec", id: "fast", label: "Fast", workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "fast" } },
        { kind: "host_exec", id: "hold1", label: "Hold", workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "holdout" } },
        { kind: "host_exec", id: "hold2", label: "Hold again", workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "holdout" } },
      ],
    }));
    assert.deepEqual(missingGateTiersForGraph(graph, GlobalPolicySchema.parse({ ...DEFAULT_GLOBAL_POLICY, gates: { fast: ["lint"] } })), ["holdout"]);
  });

  it("reports the gap on run.create and refreshes the frozen policy at approval", async () => {
    const { runtime, state } = createRuntime();
    runtime.store.setConfigSync("policy:global", { ...DEFAULT_GLOBAL_POLICY, gates: {} });
    const caller = { kind: "rpc" as const, callerVerifiedUi: true, projectId: "proj_sample0001" };
    const created = await runtime.executeAction("run.create", {
      presetId: "tdd-bugfix", projectId: "proj_sample0001", environmentPath: "/repos/acme-app",
    }, caller) as { runId: string; graphHash: string; status: string; missingGateTiers?: string[] };
    assert.equal(created.status, "awaiting_graph_approval");
    assert.deepEqual(created.missingGateTiers, ["fast", "milestone"]);

    // Configure the project gates after the draft was frozen, then approve.
    await runtime.executeAction("policy.update", {
      scope: "project", projectId: "proj_sample0001",
      project: { gates: { fast: ["npm run lint"], milestone: ["npm test"] } },
    }, caller);
    await runtime.executeAction("run.approve_graph", { runId: created.runId, graphHash: created.graphHash }, caller);
    const frozen = runtime.store.getRunSync(created.runId);
    assert.deepEqual(frozen?.policy.gates.fast, ["npm run lint"]);
    assert.deepEqual(frozen?.policy.gates.milestone, ["npm test"]);
    runtime.dispose();
    state.db.close();
  });
});

/* ---------------------------------------------------------------- #P1-6 --- */

describe("P1-6 · run.synthesize accepts the same target fields as run.create", () => {
  it("accepts caller context fields and still rejects projectPolicy", () => {
    const parsed = WORKFLOW_ACTIONS["run.synthesize"].input.safeParse({
      projectKey: "acme-app", hostId: "host_sample0001", environmentId: null,
      originThreadId: "thr_sample0001", title: "Synthesized", runInput: { task: "t" },
      request: "fix it", baseBranch: "main",
    });
    assert.equal(parsed.success, true);
    assert.equal(WORKFLOW_ACTIONS["run.synthesize"].input.safeParse({
      request: "fix it", projectPolicy: { allowRelaxation: true },
    }).success, false);
  });

  it("auto-fills project and environment from the caller and merges runInput", async () => {
    const { runtime, state } = createRuntime();
    const caller = {
      kind: "agent_tool" as const, callerVerifiedUi: false, threadId: "thr_sample0001",
      projectId: "proj_sample0001", projectKey: "acme-app", repoPath: "/repos/acme-app",
    };
    const synthesized = await runtime.executeAction("run.synthesize", {
      request: "harden the importer", runInput: { priorContext: "keep it" }, title: "Harden importer",
    }, caller) as { runId: string; graphHash: string; graph: WorkflowGraph };
    const run = runtime.store.getRunSync(synthesized.runId);
    assert.ok(run);
    assert.equal(run.projectId, "proj_sample0001");
    assert.equal(run.environmentPath, "/repos/acme-app");
    assert.equal(run.title, "Harden importer");
    assert.equal(run.originThreadId, "thr_sample0001");
    assert.equal(run.runInput["task"], "harden the importer");
    assert.equal(run.runInput["priorContext"], "keep it");
    runtime.dispose();
    state.db.close();
  });
});

/* ---------------------------------------------------------------- #P1-7 --- */

describe("P1-7 · catalog.list is compact and scans OpenSpec by default", () => {
  function catalogBb(): BbPluginApi {
    const dataDir = tempDir("wh-dogfood-catalog-");
    const { bb } = createMockBb(dataDir, {
      list: async () => [{ id: "pi", available: true }],
      models: async () => ({ models: [{ model: "deepseek-v4.1-flash-free" }] }),
    });
    return bb;
  }
  it("returns changes and the resolved root when repoPath is given", async () => {
    const { ports, host } = createTestPorts();
    host.openspecOp = async (input) => ({
      ok: true, op: input.op, archivedPath: null, openspecRoot: "/specs/acme-app",
      changes: [{
        id: "add-importer", path: "/specs/acme-app/changes/add-importer", archived: false,
        hasProposal: true, hasDesign: false, hasTasks: true, specFiles: [],
        tasks: { total: 2, completed: 1, open: 1 },
      }],
    });
    const catalog = await readBbCatalog(catalogBb(), ports, { repoPath: "/repos/acme-app" });
    assert.deepEqual(catalog.openspecChanges, ["add-importer"]);
    assert.equal(catalog.openspecRoot, "/specs/acme-app");
    const optedOut = await readBbCatalog(catalogBb(), ports, { repoPath: "/repos/acme-app", includeOpenSpec: false });
    assert.deepEqual(optedOut.openspecChanges, []);
  });

  it("strips verbose fields in compact mode", async () => {
    const { ports } = createTestPorts();
    const full = await readBbCatalog(catalogBb(), ports, {});
    const compact = await readBbCatalog(catalogBb(), ports, { compact: true });
    assert.deepEqual(compact.providers[0]?.models[0]?.reasoningLevels, []);
    assert.equal(compact.providers[0]?.models[0]?.displayName, compact.providers[0]?.models[0]?.model);
    assert.ok(JSON.stringify(compact).length <= JSON.stringify(full).length + 2);
  });
});

/* ---------------------------------------------------------------- #P1-8 --- */

describe("P1-8 · CLI help exits cleanly and errors keep one code prefix", () => {
  it("answers --help, -h, help, and a bare invocation with the command list", async () => {
    const { runtime, state } = createRuntime();
    assert.ok(state.cli);
    for (const argv of [[], ["--help"], ["-h"], ["help"]]) {
      const result = await state.cli.run(argv, { cwd: "/repos/acme-app" });
      assert.equal(result.exitCode, 0, String(argv.join(" ")));
      assert.match(result.stdout ?? "", /bb workflow-harness run <synthesize\|create\|/u);
      assert.match(result.stdout ?? "", /Actions: /u);
    }
    runtime.dispose();
    state.db.close();
  });

  it("does not double the error code prefix", async () => {
    const { runtime, state } = createRuntime();
    assert.ok(state.cli);
    const unknown = await state.cli.run(["call", "nope"], { cwd: "/repos/acme-app" });
    assert.equal(unknown.exitCode, 1);
    assert.match(unknown.stderr ?? "", /^UNKNOWN_ACTION: nope/u);
    assert.doesNotMatch(unknown.stderr ?? "", /UNKNOWN_ACTION: UNKNOWN_ACTION/u);
    const header = await state.cli.run(["run", "status", "missing-run"], { cwd: "/repos/acme-app" });
    assert.equal(header.exitCode, 1);
    assert.match(header.stderr ?? "", /^RUN_NOT_FOUND: missing-run/u);
    runtime.dispose();
    state.db.close();
  });
});

/* ---------------------------------------------------------------- #P2-9 --- */

describe("P2-9 · slice rewrite notices are distinct and deduplicated", () => {
  it("keeps one notice per (node, kind, target)", () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "dogfood-slice", title: "Slice",
      steps: [
        { kind: "agent", id: "plan", label: "Plan", profile: "coder_fast", skills: [], workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Plan." },
        {
          kind: "agent", id: "work", label: "Work", profile: "coder_fast", skills: [],
          workspaceMode: "scoped_inplace", allowedScope: ["src/**"],
          inputs: [{ as: "plan", source: { kind: "node_output", nodeId: "plan" } }],
          waveSliceDefaults: { inheritInputsFrom: ["plan"] },
          instructions: "Work.",
        },
      ],
    }));
    const sliced = sliceGraphFromEntry(graph, "work", POLICY);
    assert.equal(sliced.ok, true);
    if (!sliced.ok) return;
    assert.deepEqual(sliced.rewrites, [
      { nodeId: "work", kind: "dropped_node_output", targetNodeId: "plan" },
      { nodeId: "work", kind: "dropped_slice_inherit", targetNodeId: "plan" },
    ]);
  });

  it("reports projectId, baseBranch, and baseSha in run.status", async () => {
    const harness = await boot(readonlyAgentGraph(), [profile("coder_fast", [{ providerId: "pi", model: "m1" }])], { baseSha: "abcdef1234" });
    const test = harness.test;
    const enginePorts: KernelPorts = test.ports;
    assert.ok(enginePorts);
    const { runtime, state } = createRuntime();
    await seedRun(runtime, readonlyAgentGraph(), "run_dogfood03");
    const status = await runtime.executeAction("run.status", { runId: "run_dogfood03" },
      { kind: "rpc", callerVerifiedUi: true }) as { run: { projectId?: string; baseBranch?: string; baseSha?: string | null } };
    assert.equal(status.run.projectId, "proj_sample0001");
    assert.equal(status.run.baseBranch, "main");
    assert.equal(status.run.baseSha, "base0001");
    runtime.dispose();
    state.db.close();
  });
});
