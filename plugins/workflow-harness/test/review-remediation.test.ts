import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, type GlobalPolicy } from "../lib/policy.ts";
import { createWorkflowEngine } from "../kernel/engine.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import { acquireCheckoutLock, checkoutLockKey, verifyMutation } from "../kernel/mutation-gate.ts";
import { reduceOneVerdict, type FindingState } from "../kernel/reducers/finding-reducer.ts";
import { createWorkflowServerRuntime, type WorkflowServerRuntime } from "../server.ts";
import { captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff } from "../host/git/read-diff.ts";
import { createWorktree } from "../host/worktree/lifecycle.ts";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import { executeProjectGates, fingerprintForGate, toCheckLedgerEntry } from "../host/gates/gate-runner.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort,
  createTestPorts, createVirtualClock,
} from "./support/kernel-fakes.ts";
import { fanout, gates, graph, sequence } from "./support/fixtures.ts";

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

function makeRepo(): { repo: string; baseSha: string } {
  const repo = tempDir("wh-review-repo-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "harness@example.invalid");
  git(repo, "config", "user.name", "Harness Test");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  mkdirSync(path.join(repo, "protected"), { recursive: true });
  writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 1;\n");
  writeFileSync(path.join(repo, "protected", "secret.txt"), "v1\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return { repo, baseSha: git(repo, "rev-parse", "HEAD").trim() };
}

const POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm run lint"], milestone: ["npm test"] },
});

const PROFILES = [
  { id: "coder_fast", label: "Coder", skills: [], modelCascade: [{ providerId: "pi", model: "deepseek-v4-flash" }] },
  { id: "reviewer_strong", label: "Reviewer", skills: [], modelCascade: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen" }] },
] as const;

async function bootEngine(graphValue: ReturnType<typeof compileWorkflowSpec>, runInput: Record<string, unknown> = {}) {
  const test = createTestPorts();
  const engine = createWorkflowEngine(test.ports);
  for (const profile of PROFILES) await test.store.setConfig(`profile:${profile.id}`, profile);
  const runId = "run_review0001";
  const now = test.clock.nowMs();
  const graphHash = test.hash.sha256Hex(canonicalJsonStringify(graphValue));
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_sample0001",
    environmentId: "env_sample0001", environmentPath: "/repos/acme-app", baseBranch: "main",
    originThreadId: null, title: graphValue.title, presetId: null, presetScope: "dynamic",
    graphVersion: 1, graphHash, graph: graphValue, policy: POLICY, runInput,
    status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
    activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
    createdAt: now, updatedAt: now,
  };
  await test.store.putRun(run);
  await engine.approveGraph({ runId, graphHash, callerVerifiedUi: true });
  await engine.startRun({ runId });
  return { test, engine, runId };
}

function readonlyAgent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: "agent", id, label: id, profile: "coder_fast", skills: [],
    workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Inspect only.", ...overrides,
  };
}

interface MockBbState {
  readonly db: DatabaseSync;
  readonly tools: Map<string, { execute(params: unknown, ctx: unknown): unknown }>;
  readonly mentionProviders: { id: string; search(ctx: unknown): unknown; resolve(itemId: string): unknown }[];
  rpcHandlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>;
}
function createMockBb(dataDir: string): { bb: BbPluginApi; state: MockBbState } {
  const db = new DatabaseSync(":memory:");
  const state: MockBbState = { db, tools: new Map(), mentionProviders: [], rpcHandlers: {} };
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => { for (const sql of statements) db.exec(sql); },
      experimental_directory: () => dataDir,
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish() {} },
    rpc: { register: (_contract: unknown, handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>) => { state.rpcHandlers = handlers; } },
    cli: { register() {} },
    agents: {
      configure() {},
      registerTool: (tool: { name: string; execute(params: unknown, ctx: unknown): unknown }) => { state.tools.set(tool.name, tool); },
    },
    events: { on() {} },
    ui: { registerMentionProvider: (provider: MockBbState["mentionProviders"][number]) => { state.mentionProviders.push(provider); } },
    onDispose() {},
  };
  return { bb: bb as unknown as BbPluginApi, state };
}
function createRuntime(): { runtime: WorkflowServerRuntime; state: MockBbState; threads: ReturnType<typeof createFakeThreads>; dataDir: string } {
  const dataDir = tempDir("wh-review-data-");
  const { bb, state } = createMockBb(dataDir);
  const threads = createFakeThreads();
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, host: createFakeHost(createVirtualClock()),
    threads, skills: createFakeSkills(), clock: createVirtualClock(),
    hash: createHashPort(), startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
  });
  return { runtime, state, threads, dataDir };
}
function toolText(result: unknown): string {
  const record = result as { content?: { text?: string }[] };
  return (record.content ?? []).map((part) => part.text ?? "").join("");
}

describe("review remediation regressions", () => {
  it("1. blocks policy relaxation from agent tools and drops run.synthesize projectPolicy", async () => {
    const { runtime, state } = createRuntime();
    const caller = { kind: "agent_tool" as const, callerVerifiedUi: false, threadId: "thr_sample0001", projectId: "proj_sample0001" };
    await assert.rejects(
      runtime.executeAction("policy.update", {
        projectId: "proj_sample0001",
        project: { allowRelaxation: true, protectedGlobs: [], uiOnlyGateKinds: [] },
      }, caller),
      /FORBIDDEN_POLICY_RELAXATION/u,
    );
    assert.equal(runtime.getProjectPolicy("proj_sample0001"), null);
    const toolCtx = { threadId: "thr_sample0001", projectId: "proj_sample0001", signal: new AbortController().signal };
    const whControl = state.tools.get("wh_control");
    assert.ok(whControl);
    const blocked = await whControl.execute({
      action: "policy.update",
      projectId: "proj_sample0001",
      project: { allowRelaxation: true, protectedGlobs: [] },
    }, toolCtx) as { isError?: boolean };
    assert.equal(blocked.isError, true);
    assert.match(toolText(blocked), /INVALID_INPUT|policy\.update/u);
    assert.equal(runtime.getProjectPolicy("proj_sample0001"), null);
    assert.equal(
      WORKFLOW_ACTIONS["run.synthesize"].input.safeParse({
        projectId: "proj_sample0001", environmentPath: "/repos/acme-app", request: "fix",
        projectPolicy: { allowRelaxation: true, protectedGlobs: [] },
      }).success,
      false,
    );
    const whLaunch = state.tools.get("wh_launch");
    assert.ok(whLaunch);
    const synth = await whLaunch.execute({
      mode: "synthesize", task: "fix", projectId: "proj_sample0001", repoPath: "/repos/acme-app",
      projectPolicy: { allowRelaxation: true },
    }, toolCtx) as { isError?: boolean };
    assert.equal(synth.isError, true);
    assert.match(toolText(synth), /INVALID_INPUT/u);
    assert.equal(runtime.store.listRunsSync().length, 0);
    const mention = state.mentionProviders.find((provider) => provider.id === "workflow-harness");
    assert.ok(mention);
    runtime.dispose();
    state.db.close();
  });

  it("2. blocks a worktree seat that committed a protected file or weakened tests before merge", async () => {
    const { repo, baseSha } = makeRepo();
    const hostDataDir = tempDir("wh-review-host-");
    const test = createTestPorts(repo);
    const host = test.host;
    host.inspectWorkspace = async (input) => inspectWorkspace(input);
    host.captureWorkspaceFingerprint = async (input) => captureWorkspaceFingerprint({
      repoPath: input.repoPath, workspaceMode: input.workspaceMode,
      ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
    });
    host.readDiff = async (input) => readDiff({
      repoPath: input.repoPath, base: input.base, mode: input.mode,
      ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
      ...(input.scopes === undefined ? {} : { scopes: input.scopes }), hostDataDir,
    });
    host.evaluateAntiGoodhart = async (input) => evaluateAntiGoodhart({
      repoPath: input.repoPath, base: input.base, scopeGlobs: input.scopeGlobs,
      justifications: input.justifications,
      ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
      ...(input.protectedGlobs === undefined ? {} : { protectedGlobs: input.protectedGlobs }),
      hostDataDir,
    });
    host.createWorktree = async (input) => createWorktree(input, { hostDataDir });

    const policy = GlobalPolicySchema.parse({
      ...DEFAULT_GLOBAL_POLICY, protectedGlobs: ["protected/**"], gates: { fast: ["true"] },
    });
    const workflow = graph(
      [gates("gate"), fanout("merge", { joinPolicy: "merge_worktrees", preMergeGuard: { antiGoodhart: true } })],
      [sequence("gate", "merge")], "gate",
    );
    const now = test.clock.nowMs();
    const runId = "run_protect01";
    const run: WorkflowRunRecord = {
      id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_sample0001",
      environmentId: "", environmentPath: repo, baseBranch: "main", originThreadId: null,
      title: "merge guard", presetId: null, presetScope: "dynamic", graphVersion: 1,
      graphHash: test.hash.sha256Hex(canonicalJsonStringify(workflow)), graph: workflow,
      policy, runInput: {}, status: "running", baseSha, activeCheckpointSha: null,
      activeDurationMs: 0, activeSince: now, spentUsd: 0, approvedGraphHash: null,
      createdAt: now, updatedAt: now,
    };
    await test.store.putRun(run);
    const commands = ["true"];
    const outcome = await executeProjectGates({
      repoPath: repo, runId, nodeExecId: "gate_exec", tier: "fast", commands, timeoutSec: 10,
    });
    const ledgerInput = { repoPath: repo, tier: "fast" as const, commands, workspaceMode: "shared_checkout" as const };
    const ledger = toCheckLedgerEntry(outcome, ledgerInput, await fingerprintForGate(ledgerInput));
    await test.store.insertNodeExecution({
      id: "gate_exec", runId, nodeId: "gate", parentExecId: null, itemKey: null,
      visitIndex: 0, attempt: 0, fence: 1, status: "passed", routeTo: null,
      threadId: null, spawnNonce: null, providerId: null, model: null, vendorFamily: null,
      quotaPoolKey: null, workspaceMode: "shared_checkout", workspacePath: repo,
      allowedScope: [], beforeFingerprint: null, afterFingerprint: null, postSubmitHashes: null,
      snapshotSha: null, reuseCount: 0, output: { ledger, commands, executedCount: 1 },
      error: null, startedAt: now, finishedAt: now,
    });
    const token = "lock_token";
    await acquireCheckoutLock(test.ports, run, token);

    const protectedTree = await createWorktree({
      repoPath: repo, runId, nodeExecId: "seat_protected", itemKey: "seat-v0",
      branch: `wh/${runId}/seat-v0`, baseRef: baseSha, seedMode: "head",
    }, { hostDataDir });
    writeFileSync(path.join(protectedTree.worktreePath, "protected", "secret.txt"), "v2\n");
    git(protectedTree.worktreePath, "add", "-A");
    git(protectedTree.worktreePath, "commit", "-qm", "touch protected");
    const blocked = await verifyMutation(test.ports, {
      run, graph: workflow, kind: "merge_worktrees", nodeId: "merge",
      allowedScope: ["src/**"], justifications: ["seat merge"], base: "run_base",
      checkoutLockToken: token, worktreePath: protectedTree.worktreePath,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, "protected_glob_touched");

    const testTree = await createWorktree({
      repoPath: repo, runId, nodeExecId: "seat_tests", itemKey: "tests-v0",
      branch: `wh/${runId}/tests-v0`, baseRef: baseSha, seedMode: "head",
    }, { hostDataDir });
    mkdirSync(path.join(testTree.worktreePath, "test"), { recursive: true });
    writeFileSync(path.join(testTree.worktreePath, "test", "app.test.ts"), "it.skip('x', () => {});\n");
    git(testTree.worktreePath, "add", "-A");
    git(testTree.worktreePath, "commit", "-qm", "weaken tests");
    const weak = await verifyMutation(test.ports, {
      run, graph: workflow, kind: "merge_worktrees", nodeId: "merge",
      allowedScope: ["src/**", "test/**"], justifications: ["seat merge"], base: "run_base",
      checkoutLockToken: token, worktreePath: testTree.worktreePath,
    });
    assert.equal(weak.allowed, false);
    assert.equal(weak.code, "anti_goodhart_violation");
  });

  it("3. runs a non-entry loop past visit 0 and never completes a raw loop early", async () => {
    const loopGraph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "non-entry-loop", title: "Non-entry loop",
      steps: [
        readonlyAgent("pre"),
        {
          kind: "loop", id: "loop", maxVisits: 3, onMaxVisits: "fail_run",
          until: { kind: "cmp", path: "fix.done", op: "eq", value: true },
          body: [readonlyAgent("fix")],
        },
        readonlyAgent("done"),
      ],
    }));
    const { test, engine, runId } = await bootEngine(loopGraph);
    const submit = async (nodeExecId: string, visitIndex: number, attempt: number, fence: number, output: unknown) =>
      engine.submitNodeOutput({ runId, nodeExecId, visitIndex, attempt, fence, output });
    const step1 = await engine.stepRun(runId);
    const pre = step1.dispatched.find((entry) => entry.nodeId === "pre");
    assert.ok(pre);
    await submit(pre.nodeExecId, pre.visitIndex, pre.attempt, pre.fence, { ready: true });
    const step2 = await engine.stepRun(runId);
    const fix0 = step2.dispatched.find((entry) => entry.nodeId === "fix" && entry.visitIndex === 0);
    assert.ok(fix0);
    await submit(fix0.nodeExecId, fix0.visitIndex, fix0.attempt, fix0.fence, { done: false });
    const step3 = await engine.stepRun(runId);
    const fix1 = step3.dispatched.find((entry) => entry.nodeId === "fix" && entry.visitIndex === 1);
    assert.ok(fix1, "loop visit 1 must dispatch without deadlocking");
    await submit(fix1.nodeExecId, fix1.visitIndex, fix1.attempt, fix1.fence, { done: true });
    const step4 = await engine.stepRun(runId);
    const done = step4.dispatched.find((entry) => entry.nodeId === "done");
    assert.ok(done);
    await submit(done.nodeExecId, done.visitIndex, done.attempt, done.fence, { ok: true });
    assert.equal((await engine.stepRun(runId)).status, "succeeded");

    const raw = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "raw-loop", title: "Raw loop",
      graph: graph(
        [
          readonlyAgent("fix"),
          { kind: "router", id: "route", label: "Route", maxVisits: 3, onMaxVisits: "fail_run",
            routes: [{ when: { kind: "cmp", path: "fix.done", op: "eq", value: true }, to: "finish" }],
            defaultTo: "fix" },
          readonlyAgent("finish"),
        ],
        [
          sequence("fix", "route"),
          { from: "route", to: "fix", kind: "loop_back" },
          sequence("route", "finish"),
        ],
        "fix",
      ),
    }));
    const rawHarness = await bootEngine(raw);
    const rawStep1 = await rawHarness.engine.stepRun(rawHarness.runId);
    const rawFix = rawStep1.dispatched.find((entry) => entry.nodeId === "fix");
    assert.ok(rawFix);
    await rawHarness.engine.submitNodeOutput({
      runId: rawHarness.runId, nodeExecId: rawFix.nodeExecId, visitIndex: rawFix.visitIndex,
      attempt: rawFix.attempt, fence: rawFix.fence, output: { done: false },
    });
    const rawStep2 = await rawHarness.engine.stepRun(rawHarness.runId);
    assert.notEqual(rawStep2.status, "succeeded");
    assert.ok(rawStep2.dispatched.some((entry) => entry.nodeId === "fix" && entry.visitIndex === 1));
    void test;
  });

  it("4. settles paused runs, resumes converged nodes, and reconciles idle threads plus orphaned locks", async () => {
    const graphValue = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "pause-flow", title: "Pause flow",
      steps: [readonlyAgent("work"), readonlyAgent("after")],
    }));
    const { test, engine, runId } = await bootEngine(graphValue);
    const first = await engine.stepRun(runId);
    const work = first.dispatched.find((entry) => entry.nodeId === "work");
    assert.ok(work?.threadId);
    await engine.pauseRun({ runId, reason: "operator pause" });
    const record = (await test.store.listNodeExecutions(runId)).find((entry) => entry.id === work.nodeExecId);
    assert.ok(record?.spawnNonce);
    const settled = await engine.onThreadSettled({
      threadId: work.threadId, output: { inspected: true }, nonce: record.spawnNonce,
    });
    assert.equal(settled?.accepted, true);
    await engine.resumeRun(runId);
    const after = (await test.store.listNodeExecutions(runId))
      .find((entry) => entry.nodeId === "after" && entry.visitIndex === 0);
    assert.ok(after, "resume must immediately step converged nodes");
    await engine.submitNodeOutput({
      runId, nodeExecId: after.id, visitIndex: after.visitIndex, attempt: after.attempt,
      fence: after.fence, output: { done: true },
    });
    assert.equal((await engine.stepRun(runId)).status, "succeeded");

    const idleGraph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "idle-flow", title: "Idle flow", steps: [readonlyAgent("work")],
    }));
    const idle = await bootEngine(idleGraph);
    const idleStep = await idle.engine.stepRun(idle.runId);
    const idleWork = idleStep.dispatched.find((entry) => entry.nodeId === "work");
    assert.ok(idleWork?.threadId);
    idle.test.threads.status.set(idleWork.threadId, "idle");
    const report = await idle.engine.reconcileOnStartup();
    assert.equal(report.settledExecutions, 1);
    const idleRecord = (await idle.test.store.listNodeExecutions(idle.runId))
      .find((entry) => entry.id === idleWork.nodeExecId);
    assert.equal(idleRecord?.status, "passed");
    const lockKey = checkoutLockKey("acme-app");
    await idle.test.store.setConfig(lockKey, { runId: idle.runId, token: "t", acquiredAt: idle.test.clock.nowMs() });
    const second = await idle.engine.reconcileOnStartup();
    assert.equal(second.releasedLocks, 1);
    assert.equal(await idle.test.store.getConfig(lockKey), null);
  });

  it("5. a reused thread settles visit 1 with the new execution's spawn nonce", async () => {
    const loopGraph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "reuse-flow", title: "Reuse flow",
      steps: [
        {
          kind: "loop", id: "loop", maxVisits: 3, onMaxVisits: "fail_run",
          until: { kind: "cmp", path: "fix.done", op: "eq", value: true },
          body: [readonlyAgent("fix", { threadReuse: { mode: "reuse_last_visit", maxReuses: 3 } })],
        },
        readonlyAgent("done"),
      ],
    }));
    const { test, engine, runId } = await bootEngine(loopGraph);
    const step1 = await engine.stepRun(runId);
    const fix0 = step1.dispatched.find((entry) => entry.nodeId === "fix");
    assert.ok(fix0?.threadId);
    const record0 = (await test.store.listNodeExecutions(runId)).find((entry) => entry.id === fix0.nodeExecId);
    assert.ok(record0?.spawnNonce);
    const first = await engine.onThreadSettled({
      threadId: fix0.threadId, output: { done: false }, nonce: record0.spawnNonce,
    });
    assert.equal(first?.accepted, true);
    const step2 = await engine.stepRun(runId);
    const fix1 = step2.dispatched.find((entry) => entry.nodeId === "fix" && entry.visitIndex === 1);
    assert.ok(fix1);
    assert.equal(fix1.threadId, fix0.threadId);
    const record1 = (await test.store.listNodeExecutions(runId)).find((entry) => entry.id === fix1.nodeExecId);
    assert.ok(record1?.spawnNonce);
    assert.notEqual(record1.spawnNonce, record0.spawnNonce);
    const second = await engine.onThreadSettled({
      threadId: fix1.threadId ?? "", output: { done: true }, nonce: record1.spawnNonce,
    });
    assert.equal(second?.accepted, true);
    assert.notEqual(second?.code, "stale_nonce");
  });

  it("6. re-reporting a closed finding reopens it and clears proof", () => {
    const closed: FindingState = {
      findingKey: "fnd_reopen", chainKey: "src-app-ts:1:bug", severity: "P1", status: "closed",
      title: "Bug", detail: "still wrong", file: "src/app.ts", line: 1,
      proof: "old proof", raisedBy: ["seat-a"], disputeCount: 0, closedBy: "seat-a", updatedAt: 1,
    };
    const result = reduceOneVerdict({
      existing: [closed],
      seatKey: "seat-b",
      now: 2,
      verdict: {
        verdict: "fail", summary: "it came back", closures: [],
        findings: [{
          findingKey: "fnd_reopen", severity: "P1", status: "open", title: "Bug",
          detail: "still wrong", file: "src/app.ts", line: 1, proof: "repro again",
        }],
      },
    });
    assert.equal(result.findings[0]?.status, "open");
    assert.equal(result.findings[0]?.proof, null);
    assert.equal(result.findings[0]?.closedBy, null);
  });

  it("7. rollback stops open threads, cancels executions, and rejects late submissions", async () => {
    const graphValue = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "rollback-flow", title: "Rollback flow",
      steps: [readonlyAgent("work")],
    }));
    const { test, engine, runId } = await bootEngine(graphValue);
    const step = await engine.stepRun(runId);
    const work = step.dispatched.find((entry) => entry.nodeId === "work");
    assert.ok(work?.threadId);
    const rolled = await engine.rollbackRun({ runId });
    assert.equal(rolled.status, "rolled_back");
    assert.ok(test.threads.stopped.includes(work.threadId));
    const record = (await test.store.listNodeExecutions(runId)).find((entry) => entry.id === work.nodeExecId);
    assert.equal(record?.status, "cancelled");
    assert.equal(await test.store.getConfig(checkoutLockKey("acme-app")), null);
    const late = await engine.submitNodeOutput({
      runId, nodeExecId: work.nodeExecId, visitIndex: work.visitIndex,
      attempt: work.attempt, fence: work.fence, output: { late: true },
    });
    assert.equal(late.accepted, false);
  });

  it("8. fanout seats persist child rows, accept wh_submit_node by seat thread, and strip json fences", async () => {
    const { runtime, state } = createRuntime();
    const fanoutSpec = WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "fanout-preset", title: "Fanout preset",
      steps: [{
        kind: "fanout", id: "seats", label: "Seats",
        items: { kind: "static", entries: [{ seat: "seat-a" }, { seat: "seat-b" }] },
        maxConcurrency: 2, workspaceMode: "repo_tree_readonly", joinPolicy: "collect",
        child: {
          kind: "agent", label: "Seat", profile: "coder_fast", skills: [],
          inputs: [], instructions: "Return a verdict.",
        },
      }],
    });
    await runtime.executeAction("preset.save", {
      id: "fanout-preset", title: "Fanout preset", scope: "global", spec: fanoutSpec,
    }, { kind: "rpc", callerVerifiedUi: true });
    const created = await runtime.executeAction("run.create", {
      presetId: "fanout-preset", projectId: "proj_sample0001", projectKey: "acme-app",
      hostId: "host_sample0001", environmentPath: "/repos/acme-app", baseBranch: "main",
    }, { kind: "rpc", callerVerifiedUi: true }) as { runId: string; graphHash: string };
    await runtime.executeAction("run.approve_graph", {
      runId: created.runId, graphHash: created.graphHash,
    }, { kind: "rpc", callerVerifiedUi: true });
    await runtime.executeAction("run.start", { runId: created.runId }, { kind: "rpc", callerVerifiedUi: true });
    const records = runtime.store.listNodeExecutionsSync(created.runId);
    const parent = records.find((record) => record.nodeId === "seats" && record.parentExecId === null);
    assert.ok(parent);
    const children = records.filter((record) => record.parentExecId === parent.id);
    assert.equal(children.length, 2);
    for (const child of children) {
      assert.ok(child.itemKey);
      assert.ok(child.threadId);
      assert.ok(child.providerId);
      assert.ok(child.model);
      assert.ok(child.vendorFamily);
      assert.ok(child.fence > 0);
      assert.ok(child.spawnNonce);
    }
    const submit = state.tools.get("wh_submit_node");
    assert.ok(submit);
    for (const child of children) {
      const result = await submit.execute({
        nodeExecId: child.id, visitIndex: child.visitIndex, attempt: child.attempt,
        fence: child.fence,
        output: "```json\n{\"verdict\":\"pass\",\"summary\":\"ok\",\"findings\":[],\"closures\":[]}\n```",
      }, { threadId: child.threadId, projectId: "proj_sample0001", signal: new AbortController().signal });
      assert.doesNotMatch(toolText(result), /THREAD_MISMATCH/u);
      assert.match(toolText(result), /"accepted":true/u);
    }
    const updatedChildren = runtime.store.listNodeExecutionsSync(created.runId)
      .filter((record) => record.parentExecId === parent.id);
    for (const child of updatedChildren) {
      assert.equal(typeof child.output, "object");
      assert.equal((child.output as { verdict?: string }).verdict, "pass");
    }
    assert.equal((await runtime.getRunOrThrow(created.runId)).status, "succeeded");
    runtime.dispose();
    state.db.close();
  });

  it("9. run.create uses the exact custom preset graph, hot-edit approval persists, and run.status exposes metadata", async () => {
    const { runtime, state } = createRuntime();
    const customSpec = WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "custom-preset", title: "Custom Preset",
      steps: [readonlyAgent("custom_work")],
    });
    await runtime.executeAction("preset.save", {
      id: "custom-preset", title: "Custom Preset", scope: "global", spec: customSpec,
    }, { kind: "rpc", callerVerifiedUi: true });
    const created = await runtime.executeAction("run.create", {
      presetId: "custom-preset", presetScope: "global", projectId: "proj_sample0001",
      projectKey: "acme-app", hostId: "host_sample0001", environmentPath: "/repos/acme-app",
      baseBranch: "main", originThreadId: "thr_sample0001",
      runInput: { changeId: "add-notifications", task: "do it" },
    }, { kind: "rpc", callerVerifiedUi: true }) as { runId: string; graphHash: string; graph: ReturnType<typeof compileWorkflowSpec> };
    assert.deepEqual(created.graph.nodes.map((node) => node.id), ["custom_work"]);
    const run = await runtime.getRunOrThrow(created.runId);
    assert.equal(run.presetId, "custom-preset");
    assert.equal(run.runInput["changeId"], "add-notifications");
    assert.notEqual(run.environmentId, "env_default");
    const edited = {
      ...created.graph,
      nodes: created.graph.nodes.map((node) => node.kind === "agent"
        ? { ...node, label: "Hot Edited Label" }
        : node),
    };
    await runtime.executeAction("run.approve_graph", {
      runId: created.runId, graphHash: created.graphHash, editedGraph: edited,
    }, { kind: "rpc", callerVerifiedUi: true });
    const approved = await runtime.getRunOrThrow(created.runId);
    assert.equal(approved.graphVersion, 2);
    assert.notEqual(approved.graphHash, created.graphHash);
    assert.equal(approved.graph.nodes[0]?.label, "Hot Edited Label");
    await runtime.executeAction("run.start", { runId: created.runId }, { kind: "rpc", callerVerifiedUi: true });
    const status = await runtime.executeAction("run.status", { runId: created.runId }, { kind: "rpc", callerVerifiedUi: true }) as {
      run: { graph: { nodes: { label: string }[] }; originThreadId: string | null; environmentPath: string; runInput: Record<string, unknown> };
      nodes: { providerId: string | null; model: string | null; vendorFamily: string | null; fence: number; outputSummary: string | null }[];
    };
    assert.equal(status.run.graph.nodes[0]?.label, "Hot Edited Label");
    assert.equal(status.run.originThreadId, "thr_sample0001");
    assert.equal(status.run.environmentPath, "/repos/acme-app");
    assert.equal(status.run.runInput["changeId"], "add-notifications");
    const node = status.nodes.find((entry) => entry.providerId !== null);
    assert.ok(node);
    assert.ok(node.model);
    assert.ok(node.vendorFamily);
    assert.ok(node.fence > 0);
    assert.match(node.outputSummary ?? "", /threadId/u);
    runtime.dispose();
    state.db.close();
  });
});
