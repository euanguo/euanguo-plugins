import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, type GlobalPolicy } from "../lib/policy.ts";
import { createWorkflowEngine, type WorkflowEngine } from "../kernel/engine.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import type { FindingState } from "../kernel/reducers/finding-reducer.ts";
import { createTestPorts, type TestPorts } from "./support/kernel-fakes.ts";

/**
 * Crash recovery, fencing, and fail-closed walls.
 *
 * Every case is an in-memory crash: rows are left in the shape a real restart
 * would find them, a second engine boots over the same store, and convergence
 * must be exact — no duplicate spawns, no leaked worktrees, and no stale
 * submission ever landing on a fresh attempt.
 */

const POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm run lint"], milestone: ["npm test"] },
});

const PROFILES = [
  {
    id: "coder_fast", label: "Fast coder", skills: [],
    modelCascade: [{ providerId: "pi", model: "deepseek-v4-flash" }],
  },
  {
    id: "reviewer_strong", label: "Reviewer", skills: [],
    modelCascade: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen" }],
  },
] as const;

type Dispatch = Awaited<ReturnType<WorkflowEngine["stepRun"]>>["dispatched"][number];

function readonlyAgentGraph(id = "work"): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: `readonly-${id}`, title: `Readonly ${id}`,
    steps: [{
      kind: "agent", id, label: "Inspect", profile: "coder_fast", skills: [],
      workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Inspect only.",
    }],
  }));
}

function agentThenCommitGraph(): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: "gate-and-commit", title: "Gate and commit",
    steps: [
      {
        kind: "agent", id: "work", label: "Work", profile: "coder_fast", skills: [],
        workspaceMode: "scoped_inplace", allowedScope: ["src/**"], inputs: [], instructions: "Work.",
      },
      {
        kind: "host_exec", id: "fast_gate", label: "Fast gates",
        workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "fast" },
      },
      {
        kind: "agent", id: "middle", label: "Read the gate",
        profile: "reviewer_strong", skills: [], workspaceMode: "repo_tree_readonly",
        inputs: [], instructions: "Confirm the gate output.",
      },
      {
        kind: "host_exec", id: "commit", label: "Commit",
        workspaceMode: "shared_checkout",
        operation: { kind: "git_local_commit", messageTemplate: "fix: gated" },
      },
    ],
  }));
}

function seatFanoutGraph(): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: "seat-fanout", title: "Seat fanout",
    steps: [{
      kind: "fanout", id: "seats", label: "Seats",
      items: { kind: "static", entries: [{ seat: "seat-a" }, { seat: "seat-b" }] },
      maxConcurrency: 2, workspaceMode: "scoped_inplace",
      childScopeBinding: { kind: "static_per_item", scopes: [["src/a/**"], ["src/b/**"]] },
      joinPolicy: "all",
      child: {
        kind: "agent", label: "Seat", profile: "coder_fast", skills: [],
        inputs: [], instructions: "Edit only your own scope.",
      },
    }],
  }));
}

interface Harness {
  readonly test: TestPorts;
  readonly engine: WorkflowEngine;
  readonly runId: string;
  readonly graphHash: string;
}

async function boot(
  graph: WorkflowGraph,
  options: { readonly runId?: string; readonly runInput?: Record<string, unknown> } = {},
): Promise<Harness> {
  const test = createTestPorts();
  const engine = createWorkflowEngine(test.ports);
  const runId = options.runId ?? "run_crash0001";
  const graphHash = test.hash.sha256Hex(canonicalJsonStringify(graph));
  const now = test.clock.nowMs();
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_primary",
    environmentId: "env_checkout", environmentPath: "/repos/acme-app", baseBranch: "bb/acme-app-demo",
    originThreadId: null, title: graph.title, presetId: "tdd-bugfix", presetScope: "builtin",
    graphVersion: 1, graphHash, graph, policy: POLICY,
    runInput: options.runInput ?? { task: "fix it" }, status: "awaiting_graph_approval",
    baseSha: null, activeCheckpointSha: null, activeDurationMs: 0, activeSince: null,
    spentUsd: 0, approvedGraphHash: null, createdAt: now, updatedAt: now,
  };
  await test.store.putRun(run);
  for (const profile of PROFILES) await test.store.setConfig(`profile:${profile.id}`, profile);
  await engine.approveGraph({ runId, graphHash, callerVerifiedUi: true });
  await engine.startRun({ runId });
  return { test, engine, runId, graphHash };
}

function firstDispatch(step: Awaited<ReturnType<WorkflowEngine["stepRun"]>>, nodeId: string): Dispatch {
  const entry = step.dispatched.find((candidate) => candidate.nodeId === nodeId);
  assert.ok(entry, `expected a dispatch of "${nodeId}"`);
  return entry;
}

async function submit(harness: Harness, dispatch: Dispatch, output: unknown, fence = dispatch.fence) {
  return harness.engine.submitNodeOutput({
    runId: harness.runId, nodeExecId: dispatch.nodeExecId, visitIndex: dispatch.visitIndex,
    attempt: dispatch.attempt, fence, output,
  });
}

async function runRecord(harness: Harness): Promise<WorkflowRunRecord> {
  const run = await harness.test.store.getRun(harness.runId);
  assert.ok(run);
  return run;
}

async function executions(harness: Harness) {
  return harness.test.store.listNodeExecutions(harness.runId);
}

describe("kernel crash idempotency", () => {
  it("reconciles a crashed spawn without spawning a duplicate", async () => {
    const harness = await boot(readonlyAgentGraph());
    const step = await harness.engine.stepRun(harness.runId);
    const work = firstDispatch(step, "work");
    assert.equal(harness.test.threads.spawns.length, 1);

    // Restart: the thread died with the process.
    harness.test.threads.status.set(work.threadId ?? "thr_1", "missing");
    const revived = createWorkflowEngine(harness.test.ports);
    const report = await revived.reconcileOnStartup();
    assert.equal(report.orphanedExecutions, 1);
    assert.equal(harness.test.threads.spawns.length, 1, "reconcile must not spawn");

    const blocked = await revived.stepRun(harness.runId);
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.dispatched.length, 0);
    assert.equal(blocked.blocked[0]?.nodeId, "work");
    assert.equal(harness.test.threads.spawns.length, 1, "an exhausted node must not respawn");

    await revived.retryNode({ runId: harness.runId, nodeId: "work", reason: "recovered" });
    const retry = await revived.stepRun(harness.runId);
    const attempt = firstDispatch(retry, "work");
    assert.equal(attempt.attempt, 1);
    assert.equal(harness.test.threads.spawns.length, 2);
    harness.test.threads.status.set(attempt.threadId ?? "thr_2", "running");

    // The same reconcile pass twice changes nothing.
    const secondReport = await revived.reconcileOnStartup();
    assert.equal(secondReport.keptExecutions, 1);
    assert.equal(secondReport.orphanedExecutions, 0);
  });

  it("keeps a live execution across a restart and accepts its fenced submission", async () => {
    const harness = await boot(readonlyAgentGraph());
    const step = await harness.engine.stepRun(harness.runId);
    const work = firstDispatch(step, "work");
    harness.test.threads.status.set(work.threadId ?? "thr_1", "running");

    const revived = createWorkflowEngine(harness.test.ports);
    const report = await revived.reconcileOnStartup();
    assert.equal(report.keptExecutions, 1);
    assert.equal(report.orphanedExecutions, 0);

    const submitted = await revived.submitNodeOutput({
      runId: harness.runId, nodeExecId: work.nodeExecId, visitIndex: work.visitIndex,
      attempt: work.attempt, fence: work.fence, output: { inspected: true },
    });
    assert.equal(submitted.accepted, true);
    assert.equal((await revived.stepRun(harness.runId)).status, "succeeded");
  });

  it("cleans worktrees whose owner vanished and is idempotent on the second pass", async () => {
    const harness = await boot(readonlyAgentGraph());
    const now = harness.test.clock.nowMs();
    await harness.test.store.putWorktree({
      id: "wt_ghost", runId: harness.runId, nodeExecId: "ghost_exec", itemKey: "seat-a",
      path: "/repos/acme-app/.bb/worktrees/wf/run_crash0001/ghost", branch: "wf/run_crash0001/ghost",
      state: "creating", headSha: null, createdAt: now, updatedAt: now,
    });
    // A second tree exists on disk with no row at all: the registry pass finds it.
    harness.test.host.state.registry.set("/repos/acme-app/.bb/worktrees/wf/run_crash0001/ghost2", {
      path: "/repos/acme-app/.bb/worktrees/wf/run_crash0001/ghost2",
      branch: "wf/run_crash0001/ghost2", state: "active",
    });

    const engine = createWorkflowEngine(harness.test.ports);
    const report = await engine.reconcileOnStartup();
    assert.equal(report.cleanedWorktrees, 2);
    const rows = await harness.test.store.listWorktrees(harness.runId);
    assert.equal(rows[0]?.state, "cleaned");
    assert.equal(harness.test.host.state.registry.size, 0);

    const second = await engine.reconcileOnStartup();
    assert.equal(second.cleanedWorktrees, 0);
    const doneEvents = (await harness.test.store.listEvents(harness.runId))
      .filter((event) => event.eventKey === `reconcile:${harness.runId}:done`);
    assert.equal(doneEvents.length, 1, "event keys stay unique across restarts");
  });

  it("rejects a late settle that does not carry the spawn nonce", async () => {
    const harness = await boot(readonlyAgentGraph());
    const step = await harness.engine.stepRun(harness.runId);
    const work = firstDispatch(step, "work");
    assert.ok(work.threadId);
    const record = (await executions(harness)).find((entry) => entry.id === work.nodeExecId);
    assert.ok(record?.spawnNonce);

    const stale = await harness.engine.onThreadSettled({
      threadId: work.threadId, output: { late: true }, nonce: "nonce_forged",
    });
    assert.equal(stale?.code, "stale_nonce");
    assert.equal(stale?.accepted, false);

    const accepted = await harness.engine.onThreadSettled({
      threadId: work.threadId, output: { inspected: true }, nonce: record.spawnNonce,
    });
    assert.equal(accepted?.accepted, true);
    assert.equal((await runRecord(harness)).status, "running");
  });

  it("rejects a stale fence and accepts the live one", async () => {
    const harness = await boot(readonlyAgentGraph());
    const step = await harness.engine.stepRun(harness.runId);
    const work = firstDispatch(step, "work");

    const stale = await submit(harness, work, { late: true }, work.fence + 1);
    assert.equal(stale.accepted, false);
    assert.equal(stale.code, "stale_fence");

    const wrongVisit = await harness.engine.submitNodeOutput({
      runId: harness.runId, nodeExecId: work.nodeExecId, visitIndex: work.visitIndex + 1,
      attempt: work.attempt, fence: work.fence, output: { late: true },
    });
    assert.equal(wrongVisit.code, "stale_fence");

    const accepted = await submit(harness, work, { inspected: true });
    assert.equal(accepted.accepted, true);
    const record = (await executions(harness)).find((entry) => entry.id === work.nodeExecId);
    assert.equal(record?.status, "passed");
  });

  it("serializes concurrent stepRun calls without duplicate spawns", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "parallel-readers", title: "Parallel readers",
      steps: [
        {
          kind: "host_exec", id: "gate", label: "Gate", workspaceMode: "shared_checkout",
          operation: { kind: "project_gates", tier: "fast" },
        },
        {
          kind: "parallel",
          branches: [
            [{ kind: "agent", id: "left", label: "Left", profile: "coder_fast", skills: [], workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Read." }],
            [{ kind: "agent", id: "right", label: "Right", profile: "coder_fast", skills: [], workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Read." }],
          ],
        },
      ],
    }));
    const harness = await boot(graph);
    await Promise.all(Array.from({ length: 6 }, () => harness.engine.stepRun(harness.runId)));

    const records = await executions(harness);
    const left = records.filter((record) => record.nodeId === "left");
    const right = records.filter((record) => record.nodeId === "right");
    const gate = records.filter((record) => record.nodeId === "gate");
    assert.equal(left.length, 1);
    assert.equal(right.length, 1);
    assert.equal(gate.length, 1);
    assert.equal(harness.test.threads.spawns.length, 2);
  });

  it("fails closed when a scoped_inplace sibling moves a frozen file", async () => {
    const harness = await boot(seatFanoutGraph());
    harness.test.host.state.scopedFiles.set("src/a/x.ts", "sha-a");
    harness.test.host.state.scopedFiles.set("src/b/y.ts", "sha-b");
    // Seats capture their own scope; the union barrier capture is third.
    harness.test.host.state.onCaptureScoped = (captureIndex, state) => {
      if (captureIndex === 3) state.scopedFiles.set("src/a/x.ts", "sha-tampered");
    };
    harness.test.threads.inlineOutput = () => JSON.stringify({ ok: true });

    const step = await harness.engine.stepRun(harness.runId);
    const seats = firstDispatch(step, "seats");
    const record = (await executions(harness)).find((entry) => entry.id === seats.nodeExecId);
    assert.equal(record?.status, "failed");
    assert.match(record?.error ?? "", /frontier_tamper: src\/a\/x\.ts/u);
    assert.equal(step.status, "blocked");
  });

  it("rejects a single-byte drift on a read-only tree", async () => {
    const harness = await boot(readonlyAgentGraph());
    const step = await harness.engine.stepRun(harness.runId);
    const work = firstDispatch(step, "work");

    harness.test.host.state.treeDigest = "tree-1";
    const submitted = await submit(harness, work, { inspected: true });
    assert.equal(submitted.accepted, false);
    assert.ok(submitted.error?.startsWith("readonly_tree_drift"), submitted.error);
    assert.match(submitted.error ?? "", /status/u);
    assert.match(submitted.error ?? "", /untracked/u);

    const record = (await executions(harness)).find((entry) => entry.id === work.nodeExecId);
    assert.equal(record?.status, "failed");
    assert.ok(record?.afterFingerprint, "the drifted fingerprint is kept as evidence");
  });
});

describe("kernel fail-closed walls", () => {
  it("refuses a P0 waiver outside the client and accepts a verified UI caller", async () => {
    const harness = await boot(readonlyAgentGraph());
    const now = harness.test.clock.nowMs();
    const finding: FindingState = {
      findingKey: "fnd_p0", chainKey: "src/loop.ts:10:data-loss", severity: "P0", status: "open",
      title: "Data loss on retry", detail: "writes are dropped", file: "src/loop.ts", line: 10,
      proof: null, raisedBy: ["seat-a"], disputeCount: 0, closedBy: null, updatedAt: now,
    };
    const artifactId = `${harness.runId}:finding:fnd_p0`;
    await harness.test.store.putArtifact({
      id: artifactId, runId: harness.runId, nodeExecId: null, kind: "finding",
      artifactKey: "fnd_p0", status: "open", payload: finding, createdAt: now, updatedAt: now,
    });

    const refused = await harness.engine.waiveArtifact({
      runId: harness.runId, artifactId, callerVerifiedUi: false, reason: "let it slide",
    });
    assert.equal(refused.accepted, false);
    assert.equal(refused.code, "pending_p0_waiver");
    const stillOpen = (await harness.test.store.listArtifacts(harness.runId))[0];
    assert.equal(stillOpen?.status, "open");

    const waived = await harness.engine.waiveArtifact({
      runId: harness.runId, artifactId, callerVerifiedUi: true, reason: "accepted risk, tracked",
    });
    assert.equal(waived.accepted, true);
    assert.equal(waived.status, "waived");
    const updated = (await harness.test.store.listArtifacts(harness.runId))[0];
    assert.ok(updated);
    assert.equal(updated.status, "waived");
    assert.equal((updated.payload as FindingState).status, "waived");
  });

  it("blocks a commit when the ledger recorded zero executed commands", async () => {
    const harness = await boot(agentThenCommitGraph());
    const workStep = await harness.engine.stepRun(harness.runId);
    await submit(harness, firstDispatch(workStep, "work"), { changed: true });
    const gateStep = await harness.engine.stepRun(harness.runId);
    const middle = firstDispatch(gateStep, "middle");
    assert.equal(firstDispatch(gateStep, "fast_gate").status, "passed");

    // Tamper the host-owned proof: a gate that executed nothing cannot authorize
    // a commit, even though its row says passed.
    const gateRecord = (await executions(harness)).find((record) => record.nodeId === "fast_gate");
    assert.ok(gateRecord);
    const proof = gateRecord.output as { ledger: unknown; commands: string[]; executedCount: number };
    await harness.test.store.putNodeExecution({
      ...gateRecord, output: { ...proof, executedCount: 0, commands: [] },
    });
    await submit(harness, middle, { confirmed: true });

    const attempt = await harness.engine.stepRun(harness.runId);
    const commit = firstDispatch(attempt, "commit");
    assert.equal(commit.status, "failed");
    assert.deepEqual(harness.test.host.state.commits, []);
    const record = (await executions(harness)).find((entry) => entry.id === commit.nodeExecId);
    assert.match(String(record?.error), /mutation_blocked: blocked_unconfigured/u);
  });

  it("blocks a commit when the tree drifted after project_gates", async () => {
    const harness = await boot(agentThenCommitGraph());
    const workStep = await harness.engine.stepRun(harness.runId);
    await submit(harness, firstDispatch(workStep, "work"), { changed: true });
    const gateStep = await harness.engine.stepRun(harness.runId);
    await submit(harness, firstDispatch(gateStep, "middle"), { confirmed: true });

    harness.test.host.state.treeDigest = "tree-drifted";
    const attempt = await harness.engine.stepRun(harness.runId);
    const commit = firstDispatch(attempt, "commit");
    assert.equal(commit.status, "failed");
    assert.deepEqual(harness.test.host.state.commits, []);
    const record = (await executions(harness)).find((entry) => entry.id === commit.nodeExecId);
    assert.match(String(record?.error), /mutation_blocked: stale_ledger_fingerprint/u);
    assert.equal((await runRecord(harness)).status, "blocked");
  });
});
