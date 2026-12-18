import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, type GlobalPolicy } from "../lib/policy.ts";
import { createWorkflowEngine, type StepResult, type WorkflowEngine } from "../kernel/engine.ts";
import { EngineError } from "../kernel/execution.ts";
import type { WorkflowRunRecord } from "../kernel/ports.ts";
import { reduceOneVerdict, type FindingState } from "../kernel/reducers/finding-reducer.ts";
import { createTestPorts, type TestPorts } from "./support/kernel-fakes.ts";

/**
 * Full graph simulations in memory.
 *
 * These are not unit tests of helpers: each case boots a run, drives the real
 * schedulers through several visits, and proves the host-side walls (gate
 * ledger, heterogeneous seats, frontier barrier, finding ledger) hold while the
 * whole graph executes. No git, no SQLite, no threads, no waiting.
 */

const POLICY: GlobalPolicy = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm run lint"], milestone: ["npm test"] },
});

const PROFILES = [
  {
    id: "coder_fast", label: "Fast coder", skills: [],
    modelCascade: [
      { providerId: "pi", model: "deepseek-v4-flash" },
      { providerId: "antigravity-pro", model: "gemini-4-hydrogen" },
    ],
  },
  {
    id: "reviewer_strong", label: "Blind reviewer", skills: [],
    modelCascade: [
      { providerId: "pi", model: "deepseek-v4-flash" },
      { providerId: "antigravity-pro", model: "gemini-4-hydrogen" },
    ],
  },
  {
    id: "judge", label: "Cross-judge", skills: [],
    modelCascade: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen" }],
  },
  {
    id: "planner", label: "Wave planner", skills: [],
    modelCascade: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen" }],
  },
  {
    id: "same_vendor_reviewer", label: "Trapped reviewer", skills: [],
    modelCascade: [{ providerId: "pi", model: "deepseek-v4-flash" }],
  },
] as const;

type Dispatch = StepResult["dispatched"][number];

interface Harness {
  readonly test: TestPorts;
  readonly engine: WorkflowEngine;
  readonly runId: string;
  readonly graph: WorkflowGraph;
  readonly graphHash: string;
}

async function boot(
  graph: WorkflowGraph,
  options: { readonly runInput?: Record<string, unknown>; readonly policy?: GlobalPolicy } = {},
): Promise<Harness> {
  const test = createTestPorts();
  const engine = createWorkflowEngine(test.ports);
  const runId = "run_sample0001";
  const graphHash = test.hash.sha256Hex(canonicalJsonStringify(graph));
  const now = test.clock.nowMs();
  const run: WorkflowRunRecord = {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app", hostId: "host_primary",
    environmentId: "env_checkout", environmentPath: "/repos/acme-app",
    baseBranch: "bb/acme-app-demo", originThreadId: null, title: graph.title,
    presetId: "tdd-bugfix", presetScope: "builtin", graphVersion: 1, graphHash, graph,
    policy: options.policy ?? POLICY, runInput: options.runInput ?? { task: "fix the off-by-one bug" },
    status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
    activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
    createdAt: now, updatedAt: now,
  };
  await test.store.putRun(run);
  for (const profile of PROFILES) await test.store.setConfig(`profile:${profile.id}`, profile);
  await engine.approveGraph({ runId, graphHash, callerVerifiedUi: true });
  await engine.startRun({ runId });
  return { test, engine, runId, graph, graphHash };
}

function lastDispatch(step: StepResult, nodeId: string): Dispatch {
  const matches = step.dispatched.filter((entry) => entry.nodeId === nodeId);
  const entry = matches[matches.length - 1];
  assert.ok(entry, `expected a dispatch of "${nodeId}", saw ${step.dispatched.map((d) => d.nodeId).join(", ")}`);
  return entry;
}

async function submit(harness: Harness, dispatch: Dispatch, output: unknown) {
  return harness.engine.submitNodeOutput({
    runId: harness.runId,
    nodeExecId: dispatch.nodeExecId,
    visitIndex: dispatch.visitIndex,
    attempt: dispatch.attempt,
    fence: dispatch.fence,
    output,
  });
}

async function runRecord(harness: Harness): Promise<WorkflowRunRecord> {
  const run = await harness.test.store.getRun(harness.runId);
  assert.ok(run);
  return run;
}

/* ------------------------------------------------------------ tdd-bugfix --- */

function tddGraph(): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1,
    id: "tdd-bugfix",
    title: "TDD bugfix",
    description: "Reproduce with a failing test, fix in scope, gate, blind review, loop, commit.",
    steps: [
      {
        kind: "loop", id: "fix_loop", label: "Fix until no P1 remains",
        maxVisits: 3, onMaxVisits: "escalate_human_gate",
        until: { kind: "not", item: { kind: "has_open_findings", minSeverity: "P1" } },
        body: [
          {
            kind: "agent", id: "fix", label: "Fix the bug", profile: "coder_fast",
            skills: ["tdd"], workspaceMode: "scoped_inplace", allowedScope: ["src/**"],
            inputs: [{ as: "task", source: { kind: "run_input" } }],
            instructions: "Add the failing test, then fix it.", maxRetries: 1,
          },
          {
            kind: "host_exec", id: "fast_gate", label: "Fast gates",
            workspaceMode: "shared_checkout",
            operation: { kind: "project_gates", tier: "fast" },
          },
          {
            kind: "agent", id: "review", label: "Blind review", profile: "reviewer_strong",
            skills: ["code-review"], workspaceMode: "repo_tree_readonly",
            heterogeneity: {
              excludeVendorOf: ["fix"], mode: "require",
              respectQuotaPool: true, onExhausted: "fail_run",
            },
            inputs: [
              { as: "task", source: { kind: "run_input" } },
              { as: "diff", source: { kind: "git_diff", base: { kind: "node_visit_snapshot", nodeId: "fix" }, mode: "inline" } },
              { as: "findings", source: { kind: "artifact", artifactKind: "finding", filter: "open", blindStripProvenance: true } },
            ],
            instructions: "Review as a reviewer, not the author.",
            commitReducer: "review_verdict",
            threadReuse: { mode: "reuse_last_visit", maxReuses: 2, maxDeltaBytes: 64_000 },
          },
        ],
      },
      {
        kind: "host_exec", id: "commit", label: "Commit the fix",
        workspaceMode: "shared_checkout",
        operation: { kind: "git_local_commit", messageTemplate: "fix: address the reproduced failure" },
      },
      {
        kind: "human_gate", id: "signoff", label: "Delivery sign-off",
        gateKind: "delivery_signoff", policy: "ui_only", payloadInputs: [],
      },
    ],
  }));
}

describe("kernel simulation · tdd-bugfix", () => {
  it("runs two review rounds, reuses the reviewer thread, and commits through the gate", async () => {
    const harness = await boot(tddGraph());

    const round1 = await harness.engine.stepRun(harness.runId);
    const fix0 = lastDispatch(round1, "fix");
    assert.equal(fix0.visitIndex, 0);
    assert.equal(fix0.attempt, 0);
    assert.equal(round1.status, "running");

    await submit(harness, fix0, { summary: "added failing test and fix" });

    const gateRound = await harness.engine.stepRun(harness.runId);
    lastDispatch(gateRound, "fast_gate");
    const review0 = lastDispatch(gateRound, "review");
    assert.equal(review0.visitIndex, 0);

    // The reviewer must not share the implementer's vendor.
    const reviewSpawn = harness.test.threads.spawns.find((spawn) => spawn.nodeExecId === review0.nodeExecId);
    assert.ok(reviewSpawn);
    assert.equal(reviewSpawn.model, "gemini-4-hydrogen");

    const round1Verdict = {
      verdict: "fail",
      summary: "the loop still swallows the last element",
      findings: [{
        findingKey: "fnd_off_by_one", severity: "P1", status: "open",
        title: "Off-by-one in the loop bound", detail: "src/loop.ts:10 stops before the last item",
        file: "src/loop.ts", line: 10, proof: "test output shows index 2 never visited",
      }],
      closures: [],
    };
    const submitted = await submit(harness, review0, round1Verdict);
    assert.equal(submitted.accepted, true);

    const findingsAfterRound1 = (await harness.test.store.listArtifacts(harness.runId))
      .filter((artifact) => artifact.kind === "finding");
    assert.equal(findingsAfterRound1.length, 1);
    assert.equal(findingsAfterRound1[0]?.status, "open");

    const loop = await harness.engine.stepRun(harness.runId);
    const fix1 = lastDispatch(loop, "fix");
    assert.equal(fix1.visitIndex, 1);
    assert.notEqual(fix1.threadId, fix0.threadId);

    await submit(harness, fix1, { summary: "fixed the bound" });
    const gateRound2 = await harness.engine.stepRun(harness.runId);
    const review1 = lastDispatch(gateRound2, "review");
    assert.equal(review1.visitIndex, 1);
    // Round 2 reuses the same thread instead of paying for a cold spawn.
    assert.equal(review1.threadId, review0.threadId);
    const reviewExec = (await harness.test.store.listNodeExecutions(harness.runId))
      .find((record) => record.id === review1.nodeExecId);
    assert.equal(reviewExec?.reuseCount, 1);
    assert.ok(harness.test.threads.sent.some((entry) => entry.threadId === review0.threadId &&
      entry.prompt.includes("visit_index=1")));

    const round2Verdict = {
      verdict: "pass",
      summary: "the fix holds",
      findings: [],
      closures: [{ findingKey: "fnd_off_by_one", proof: "npm test src/loop.test.ts passes at 10:42" }],
    };
    const round2 = await submit(harness, review1, round2Verdict);
    assert.equal(round2.accepted, true);

    const closed = (await harness.test.store.listArtifacts(harness.runId))
      .filter((artifact) => artifact.kind === "finding");
    assert.equal(closed[0]?.status, "closed");
    const verdictArtifact = (await harness.test.store.listArtifacts(harness.runId))
      .find((artifact) => artifact.kind === "review_verdict" && artifact.artifactKey === "review:1:0");
    assert.ok(verdictArtifact);
    assert.equal((verdictArtifact.payload as { effectivePassed: boolean }).effectivePassed, true);

    const commitStep = await harness.engine.stepRun(harness.runId);
    lastDispatch(commitStep, "commit");
    assert.deepEqual(harness.test.host.state.commits, ["fix: address the reproduced failure"]);

    const awaiting = await harness.engine.stepRun(harness.runId);
    assert.equal(awaiting.status, "awaiting_human");
    assert.equal(awaiting.pendingGates[0]?.gateKind, "delivery_signoff");

    // Human waiting time never counts against the active-duration budget.
    harness.test.clock.advance(60_000);
    const rejected = await harness.engine.resolveGate({
      runId: harness.runId, nodeId: "signoff", decision: "approve", callerVerifiedUi: false,
    });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.code, "ui_only_requires_client");

    const approved = await harness.engine.resolveGate({
      runId: harness.runId, nodeId: "signoff", decision: "approve", callerVerifiedUi: true,
    });
    assert.equal(approved.accepted, true);
    harness.test.clock.advance(2_000);

    const final = await harness.engine.stepRun(harness.runId);
    assert.equal(final.status, "succeeded");
    const run = await runRecord(harness);
    assert.ok(run.activeDurationMs < 60_000, `active duration ${run.activeDurationMs} counted the human wait`);
  });

  it("records an explicit non-heterogeneous degradation instead of pretending", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "degraded-panel", title: "Degraded panel",
      steps: [
        {
          kind: "agent", id: "coder", label: "Coder", profile: "coder_fast",
          skills: [], workspaceMode: "scoped_inplace", allowedScope: ["src/**"],
          inputs: [], instructions: "Implement.",
        },
        {
          kind: "agent", id: "review", label: "Same-vendor review", profile: "same_vendor_reviewer",
          skills: [], workspaceMode: "repo_tree_readonly",
          heterogeneity: {
            excludeVendorOf: ["coder"], mode: "require",
            respectQuotaPool: true, onExhausted: "degrade_and_record",
          },
          inputs: [{ as: "diff", source: { kind: "git_diff", base: "run_base", mode: "stat" } }],
          instructions: "Review.", commitReducer: "review_verdict",
        },
      ],
    }));
    const harness = await boot(graph);
    const first = await harness.engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(first, "coder"), { ok: true });
    const second = await harness.engine.stepRun(harness.runId);
    const review = lastDispatch(second, "review");
    const degraded = (await harness.test.store.listEvents(harness.runId))
      .filter((event) => event.eventType === "non_heterogeneous_degraded");
    assert.equal(degraded.length, 1);
    assert.equal(degraded[0]?.nodeExecId, review.nodeExecId);
  });
});

/* ------------------------------------------------------ arena-interrogate --- */

function arenaGraph(): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: "arena-interrogate", title: "Arena with interrogation",
    steps: [
      {
        kind: "fanout", id: "arena", label: "Candidate seats",
        items: { kind: "static", entries: [{ seat: "seat-a" }, { seat: "seat-b" }] },
        maxConcurrency: 2, workspaceMode: "worktree", worktreeSeedMode: "working_tree_snapshot",
        joinPolicy: "keep_worktrees",
        preMergeGuard: { antiGoodhart: true, scopeJudgeProfile: "reviewer_strong" },
        mergeConflictStrategy: "reverse_merge_self_heal",
        child: {
          kind: "agent", label: "Candidate", profile: "coder_fast", skills: [],
          inputs: [{ as: "task", source: { kind: "run_input" } }],
          instructions: "Implement in this worktree, then report the repro command.",
          heterogeneity: {
            heterogeneousSeats: true, mode: "require",
            respectQuotaPool: true, onExhausted: "fail_run",
          },
        },
      },
      {
        kind: "host_exec", id: "probes", label: "Re-run repro commands",
        workspaceMode: "repo_tree_readonly",
        operation: { kind: "read_only_probes", probesFrom: { nodeId: "arena", path: "items" } },
      },
      {
        kind: "agent", id: "judge", label: "Cross-judge", profile: "judge",
        skills: [], workspaceMode: "repo_tree_readonly",
        inputs: [{ as: "arena", source: { kind: "node_output", nodeId: "arena" } }],
        instructions: "Pick one winner and justify it.", commitReducer: "record_decisions",
      },
      {
        kind: "host_exec", id: "fast_gate", label: "Fast gates on the winner",
        workspaceMode: "shared_checkout",
        operation: { kind: "project_gates", tier: "fast" },
      },
      {
        kind: "host_exec", id: "merge_winner", label: "Merge the winner",
        workspaceMode: "shared_checkout",
        operation: { kind: "merge_selected_worktree", selectionFrom: { nodeId: "judge", path: "winner" } },
      },
      {
        kind: "host_exec", id: "cleanup", label: "Clean the worktrees",
        workspaceMode: "shared_checkout",
        operation: { kind: "cleanup_worktrees", fromNodeId: "arena" },
      },
    ],
  }));
}

describe("kernel simulation · arena-interrogate", () => {
  it("seats heterogeneous worktrees, probes adversaries, and merges only the winner", async () => {
    const harness = await boot(arenaGraph(), { runInput: { task: "make the parser accept trailing commas" } });
    harness.test.threads.inlineOutput = (request) => {
      if (request.title.includes("seat-a")) {
        return JSON.stringify({ candidate: "seat-a", probes: [{ probeKey: "repro-a", command: "npm test -- parser-a" }] });
      }
      if (request.title.includes("seat-b")) {
        return JSON.stringify({ candidate: "seat-b", probes: [{ probeKey: "repro-b", command: "npm test -- parser-b" }] });
      }
      return undefined;
    };

    // Prove the registry row lands before git creates anything: the host sees
    // an existing `creating` row at the moment `createWorktree` is called.
    const observedStates: string[] = [];
    const originalCreate = harness.test.host.createWorktree.bind(harness.test.host);
    harness.test.host.createWorktree = async (input) => {
      const rows = await harness.test.store.listWorktrees(harness.runId);
      observedStates.push(rows.find((row) => row.branch === input.branch)?.state ?? "missing");
      return originalCreate(input);
    };

    const fanoutStep = await harness.engine.stepRun(harness.runId);
    lastDispatch(fanoutStep, "arena");
    // `stepRun` drains the whole synchronous frontier: arena, probes, judge.
    lastDispatch(fanoutStep, "probes");
    const judge = lastDispatch(fanoutStep, "judge");
    assert.deepEqual(observedStates, ["creating", "creating"]);

    // Two seats, two vendors, two registered worktrees seeded from the snapshot.
    const seatVendors = (await harness.test.store.listEvents(harness.runId))
      .filter((event) => event.eventType === "fanout_seat_selected")
      .map((event) => (event.payload as { vendorFamily: string }).vendorFamily);
    assert.deepEqual([...seatVendors].sort(), ["deepseek", "google"]);
    const worktreeCalls = harness.test.host.state.calls.filter((call) => call.startsWith("createWorktree:"));
    assert.equal(worktreeCalls.length, 2);
    assert.ok(worktreeCalls.every((call) => call.endsWith(":working_tree_snapshot")));

    const keptRows = (await harness.test.store.listWorktrees(harness.runId))
      .filter((record) => record.state === "kept");
    assert.equal(keptRows.length, 2);

    const probedTrees = harness.test.host.state.probes.map((probe) => probe.worktreePath);
    assert.equal(new Set(probedTrees).size, 2);
    assert.ok(probedTrees.every((path) => path?.includes("/.bb/worktrees/")));

    await submit(harness, judge, {
      winner: "seat-b",
      justifications: ["repro-b passes and the diff is smaller"],
    });

    const merged = await harness.engine.stepRun(harness.runId);
    lastDispatch(merged, "merge_winner");
    lastDispatch(merged, "cleanup");
    assert.deepEqual(harness.test.host.state.merges.map((merge) => merge.selectionKey), ["seat-b"]);
    assert.equal(harness.test.host.state.cleaned.length, 2);

    const final = await harness.engine.stepRun(harness.runId);
    assert.equal(final.status, "succeeded");
  });
});

/* ---------------------------------------------- wave plan + slice replan --- */

function waveGraph(): WorkflowGraph {
  return compileWorkflowSpec(WorkflowSpecSchema.parse({
    schemaVersion: 1, id: "wave-delivery", title: "Wave delivery",
    steps: [
      {
        kind: "agent", id: "planner", label: "Plan the waves", profile: "planner",
        skills: [], workspaceMode: "repo_tree_readonly", inputs: [],
        instructions: "Return a wave plan.", commitReducer: "expand_wave_plan",
      },
      {
        kind: "host_exec", id: "final_gate", label: "Final gates",
        workspaceMode: "shared_checkout",
        operation: { kind: "project_gates", tier: "fast" },
      },
      {
        kind: "host_exec", id: "commit", label: "Commit the delivery",
        workspaceMode: "shared_checkout",
        operation: { kind: "git_local_commit", messageTemplate: "feat: deliver the waves" },
      },
    ],
  }));
}

describe("kernel simulation · wave plans", () => {
  it("expands a multi-layer wave DAG and replans a twice-failed slice without re-running w1", async () => {
    const harness = await boot(waveGraph());
    harness.test.host.state.failCreateWorktreeBranches.add("w3");

    const plannerStep = await harness.engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(plannerStep, "planner"), {
      planKey: "wave-one",
      summary: "Three layers over disjoint scopes.",
      slices: [
        { sliceKey: "w1", title: "Layer 1", dependsOn: [], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w1/**"], verifyCommands: ["npm test"] },
        { sliceKey: "w2a", title: "Layer 2a", dependsOn: ["w1"], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w2a/**"], verifyCommands: ["npm test"] },
        { sliceKey: "w2b", title: "Layer 2b", dependsOn: ["w1"], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/w2b/**"], verifyCommands: ["npm test"] },
        { sliceKey: "w3", title: "Layer 3", dependsOn: ["w2a", "w2b"], workspaceMode: "worktree", profile: "coder_fast", allowedScope: ["src/w3/**"], verifyCommands: ["npm test"] },
      ],
    });

    const expanded = await runRecord(harness);
    assert.equal(expanded.graphVersion, 2);
    assert.deepEqual(
      expanded.graph.nodes.map((node) => node.id).sort(),
      ["commit", "final_gate", "merge_wave-one_l2", "planner", "w1", "w2a", "w2b", "w3"],
    );

    const w1Step = await harness.engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(w1Step, "w1"), { slice: "w1" });
    const wave2 = await harness.engine.stepRun(harness.runId);
    const w2a = lastDispatch(wave2, "w2a");
    const w2b = lastDispatch(wave2, "w2b");
    await submit(harness, w2a, { slice: "w2a" });
    await submit(harness, w2b, { slice: "w2b" });

    const firstStrike = await harness.engine.stepRun(harness.runId);
    const failed = lastDispatch(firstStrike, "w3");
    assert.equal(failed.attempt, 0);
    assert.equal(firstStrike.status, "blocked");

    await assert.rejects(
      harness.engine.applySliceReplan({
        runId: harness.runId,
        failedNodeId: "w3",
        replan: {
          sliceKey: "w3", reason: "worktree creation fails",
          replacements: [
            { sliceKey: "w3a", title: "Layer 3a", allowedScope: ["src/w3a/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
            { sliceKey: "w3b", title: "Layer 3b", allowedScope: ["src/w3b/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
          ],
        },
      }),
      (error: unknown) => error instanceof EngineError && error.code === "two_strikes_required",
    );

    await harness.engine.retryNode({ runId: harness.runId, nodeId: "w3", reason: "retry after provider flake" });
    const secondStrike = await harness.engine.stepRun(harness.runId);
    assert.equal(lastDispatch(secondStrike, "w3").attempt, 1);
    assert.equal(secondStrike.status, "blocked");

    const replan = await harness.engine.applySliceReplan({
      runId: harness.runId,
      failedNodeId: "w3",
      replan: {
        sliceKey: "w3", reason: "worktree creation fails twice",
        replacements: [
          { sliceKey: "w3a", title: "Layer 3a", allowedScope: ["src/w3a/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
          { sliceKey: "w3b", title: "Layer 3b", allowedScope: ["src/w3b/**"], profile: "coder_fast", verifyCommands: ["npm test"] },
        ],
      },
    });
    assert.equal(replan.graphVersion, 3);
    assert.deepEqual([...replan.addedNodeIds].sort(), ["w3a", "w3b"]);

    const patched = await runRecord(harness);
    assert.deepEqual(patched.graph.edges.filter((edge) => edge.from === "w2a").map((edge) => edge.to).sort(), ["w3a", "w3b"]);
    assert.ok(patched.graph.edges.every((edge) => edge.from !== "w3" && edge.to !== "w3"));

    harness.test.host.state.failCreateWorktreeBranches.clear();
    const replacements = await harness.engine.stepRun(harness.runId);
    await submit(harness, lastDispatch(replacements, "w3a"), { slice: "w3a" });
    await submit(harness, lastDispatch(replacements, "w3b"), { slice: "w3b" });
    const delivery = await harness.engine.stepRun(harness.runId);
    lastDispatch(delivery, "merge_wave-one_l2");
    lastDispatch(delivery, "final_gate");
    lastDispatch(delivery, "commit");
    assert.deepEqual(
      harness.test.host.state.merges.map((entry) => entry.selectionKey).sort(),
      ["w3a", "w3b"],
    );

    // Upstream work is preserved: w1 ran exactly once across both patches.
    const executions = await harness.test.store.listNodeExecutions(harness.runId);
    assert.equal(executions.filter((record) => record.nodeId === "w1").length, 1);
    assert.equal((await harness.engine.stepRun(harness.runId)).status, "succeeded");
  });
});

/* ------------------------------------------------------------- router cap --- */

describe("kernel simulation · router visit cap", () => {
  it("escalates at maxVisits and lets a human leave the loop", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "spin-loop", title: "Spin loop",
      steps: [
        {
          kind: "loop", id: "spin", label: "Loop until a human stops it",
          maxVisits: 2, onMaxVisits: "escalate_human_gate",
          until: { kind: "cmp", path: "never", op: "eq", value: true },
          body: [{
            kind: "agent", id: "spin_agent", label: "Spin", profile: "coder_fast",
            skills: [], workspaceMode: "repo_tree_readonly", inputs: [], instructions: "Try again.",
          }],
        },
        {
          kind: "host_exec", id: "checkpoint", label: "Checkpoint",
          workspaceMode: "shared_checkout", operation: { kind: "git_checkpoint" },
        },
      ],
    }));
    const harness = await boot(graph);
    for (let visit = 0; visit < 3; visit += 1) {
      const step = await harness.engine.stepRun(harness.runId);
      const agent = lastDispatch(step, "spin_agent");
      assert.equal(agent.visitIndex, visit);
      await submit(harness, agent, { try: visit });
    }

    const capped = await harness.engine.stepRun(harness.runId);
    assert.equal(capped.status, "awaiting_human");
    assert.equal(capped.pendingGates[0]?.nodeId, "spin");
    assert.equal(capped.pendingGates[0]?.gateKind, "approval");

    const approved = await harness.engine.resolveGate({
      runId: harness.runId, nodeId: "spin", decision: "approve", callerVerifiedUi: true,
    });
    assert.equal(approved.accepted, true);
    const exit = await harness.engine.stepRun(harness.runId);
    lastDispatch(exit, "checkpoint");
    assert.equal((await harness.engine.stepRun(harness.runId)).status, "succeeded");
  });
});

/* ------------------------------------------------------- finding reducer --- */

function finding(overrides: Partial<FindingState> = {}): FindingState {
  return {
    findingKey: "fnd_1", chainKey: "src/loop.ts:10:off-by-one", severity: "P1",
    status: "open", title: "Off-by-one", detail: "stops early", file: "src/loop.ts",
    line: 10, proof: null, raisedBy: ["seat-a"], disputeCount: 0, closedBy: null,
    updatedAt: 1, ...overrides,
  };
}

const passVerdict = {
  verdict: "pass" as const, summary: "ok", findings: [], closures: [],
};

describe("kernel simulation · finding reducer", () => {
  it("never closes a finding by silence", () => {
    const result = reduceOneVerdict({
      existing: [finding()], verdict: passVerdict, seatKey: "seat-b", now: 2,
    });
    assert.equal(result.findings[0]?.status, "open");
    assert.equal(result.effectivePassed, false);
    assert.equal(result.openBlocking, 1);
  });

  it("vetoes a closure when a sibling seat re-raises the same chain", () => {
    const result = reduceOneVerdict({
      existing: [finding()],
      verdict: {
        verdict: "pass", summary: "closing", findings: [],
        closures: [{ findingKey: "fnd_1", proof: "test at src/loop.test.ts:22 passes" }],
      },
      seatKey: "seat-a", now: 3,
    });
    assert.equal(result.findings[0]?.status, "closed");
    const vetoed = reduceOneVerdict({
      existing: [finding()],
      verdict: {
        verdict: "pass", summary: "closing",
        findings: [{ findingKey: "fnd_1", severity: "P1", status: "open", title: "Off-by-one", detail: "still there", file: "src/loop.ts", line: 12 }],
        closures: [{ findingKey: "fnd_1", proof: "test at src/loop.test.ts:22 passes" }],
      },
      seatKey: "seat-b", now: 4,
    });
    assert.equal(vetoed.findings[0]?.status, "open");
    assert.equal(vetoed.rejectedClosures[0]?.reason, "cross_seat_veto");
  });

  it("revokes a waiver when the severity is upgraded", () => {
    const waived = finding({ severity: "P1", status: "waived" });
    const result = reduceOneVerdict({
      existing: [waived],
      verdict: {
        verdict: "fail", summary: "worse than thought",
        findings: [{ findingKey: "fnd_1", severity: "P0", status: "open", title: "Off-by-one", detail: "data loss", file: "src/loop.ts", line: 11 }],
        closures: [],
      },
      seatKey: "seat-b", now: 5,
    });
    assert.deepEqual(result.revokedWaivers, ["fnd_1"]);
    assert.equal(result.findings[0]?.status, "open");
    assert.equal(result.findings[0]?.severity, "P0");
    assert.equal(result.effectivePassed, false);
  });

  it("refuses to close a finding with an open dispute", () => {
    const disputed = finding({ disputeCount: 1 });
    const result = reduceOneVerdict({
      existing: [disputed],
      verdict: {
        verdict: "pass", summary: "done", findings: [],
        closures: [{ findingKey: "fnd_1", proof: "covered by the new integration test" }],
      },
      seatKey: "seat-a", now: 6,
    });
    assert.equal(result.findings[0]?.status, "open");
    assert.equal(result.rejectedClosures[0]?.reason, "dispute_open");
  });
});
