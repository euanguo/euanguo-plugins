import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff } from "../host/git/read-diff.ts";
import { createWorkflowEngine, type DispatchedNodeInfo, type StepResult } from "../kernel/engine.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { canonicalJsonStringify } from "../lib/graph-ir.ts";
import { inspectEntryPoints, sliceGraphFromEntry } from "../lib/graph-slice.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, validateGraphAgainstPolicy } from "../lib/policy.ts";
import { DEFAULT_CAPABILITY_PROFILES, DEFAULT_PROFILE_IDS } from "../lib/default-profiles.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "../server/migrations.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { createTestPorts } from "./support/kernel-fakes.ts";

async function seedDefaultProfiles(store: { setConfig(key: string, value: unknown): Promise<void> }) {
  await store.setConfig("broker.profile_ids", [...DEFAULT_PROFILE_IDS]);
  for (const profile of DEFAULT_CAPABILITY_PROFILES) await store.setConfig(`profile:${profile.id}`, profile);
}

function makeMinimalBb(dataDir: string, repoPath: string) {
  const mentionProviders: PluginMentionProviderRegistration[] = [];
  const db = new DatabaseSync(":memory:");
  for (const sql of WORKFLOW_HARNESS_MIGRATIONS) db.exec(sql);
  const bb = {
    pluginId: "workflow-harness",
    storage: { database: () => db, migrate: () => undefined, experimental_directory: () => dataDir },
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    rpc: { register: () => undefined },
    cli: { register: () => undefined },
    agents: { configure: () => undefined, registerTool: () => undefined },
    events: { on: () => () => undefined },
    realtime: { publish: () => undefined },
    onDispose: () => undefined,
    ui: { registerMentionProvider: (provider: PluginMentionProviderRegistration) => { mentionProviders.push(provider); } },
    sdk: {
      projects: { list: async () => [{ id: "proj_sample" }], get: async () => ({ sources: [{ path: repoPath, isDefault: true }] }) },
      environments: { list: async () => [{ id: "env_main", path: repoPath, status: "ready" }] },
    },
  } as unknown as BbPluginApi;
  return { bb, db, mentionProviders };
}

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd, encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
  }).trim();
}

function loadPresetGraph(file: string) {
  const raw = JSON.parse(readFileSync(new URL(`../presets/${file}`, import.meta.url), "utf8"));
  return compileWorkflowSpec(WorkflowSpecSchema.parse(raw));
}

function lastDispatch(step: StepResult, nodeId: string): DispatchedNodeInfo {
  const matches = step.dispatched.filter((entry) => entry.nodeId === nodeId);
  const entry = matches[matches.length - 1];
  assert.ok(entry, `expected dispatch of "${nodeId}", saw [${step.dispatched.map((d) => d.nodeId).join(", ")}]`);
  return entry;
}

const GATED_POLICY = GlobalPolicySchema.parse({
  ...DEFAULT_GLOBAL_POLICY,
  gates: { fast: ["npm test"], milestone: ["npm run check"], holdout: ["npm run holdout"] },
});

describe("Layer 0 graph slicing & entry point eligibility", () => {
  it("evaluates all poteto-engineering nodes: blocks illegal entries, slices valid mid-graph entries", () => {
    const graph = loadPresetGraph("poteto-engineering.json");
    const byId = new Map(inspectEntryPoints(graph, GATED_POLICY).map((entry) => [entry.nodeId, entry]));

    assert.equal(byId.get("architect_design")?.eligible, true);
    assert.equal(byId.get("plan_waves")?.eligible, true);
    assert.equal(byId.get("implement")?.eligible, true);
    assert.equal(byId.get("blind_review")?.eligible, true);
    assert.equal(byId.get("blind_review")?.requiresDiffBase, true);

    assert.equal(byId.get("commit_delivery")?.eligible, false);
    assert.equal(byId.get("commit_delivery")?.reason, "POLICY_UNGATED_DELIVERY");
    assert.equal(byId.get("delivery_signoff")?.eligible, false);
    assert.equal(byId.get("delivery_signoff")?.reason, "POLICY_UNGATED_DELIVERY");
    assert.equal(byId.get("remediation_loop")?.eligible, false);
    assert.equal(byId.get("remediation_loop")?.reason, "EMPTY_PRECHECK_LOOP");
    assert.equal(byId.get("remediate")?.eligible, false);
    assert.equal(byId.get("remediate")?.reason, "INSIDE_LOOP_BODY");

    const fromBlind = sliceGraphFromEntry(graph, "blind_review", GATED_POLICY);
    assert.equal(fromBlind.ok, true);
    if (fromBlind.ok) {
      assert.equal(fromBlind.graph.entryNodeId, "blind_review");
      assert.ok(fromBlind.prunedNodeIds.includes("architect_design"));
      assert.ok(fromBlind.prunedNodeIds.includes("implement"));
      assert.ok(fromBlind.prunedNodeIds.includes("plan_waves"));
      assert.ok(fromBlind.rewrites.some((rewrite) => rewrite.nodeId === "delivery_signoff" && rewrite.targetNodeId === "architect_design"));
      assert.equal(validateGraphAgainstPolicy(fromBlind.graph, GATED_POLICY).ok, true);
    }
  });

  it("rejects an unmerged standalone worktree agent on a delivery path (ORPHAN_WORKTREE_WRITER)", () => {
    const orphan = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "orphan-wt", title: "Orphan worktree",
      steps: [
        { kind: "agent", id: "wt", label: "Worktree coder", profile: "coder_fast", skills: [], workspaceMode: "worktree", inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "edit" },
        { kind: "host_exec", id: "gate", label: "Gate", workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "fast" } },
        { kind: "host_exec", id: "ship", label: "Commit", workspaceMode: "shared_checkout", operation: { kind: "git_local_commit", messageTemplate: "chore: ship" } },
      ],
    }));
    const result = validateGraphAgainstPolicy(orphan, GATED_POLICY);
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((v) => v.code === "ORPHAN_WORKTREE_WRITER"));
  });
});

describe("poteto-engineering single-preset dynamic branch execution", () => {
  async function bootPoteto(runInput: Record<string, unknown>) {
    const graph = loadPresetGraph("poteto-engineering.json");
    const test = createTestPorts("/repos/acme-app");
    await seedDefaultProfiles(test.store);
    const engine = createWorkflowEngine(test.ports);
    const runId = "run_poteto_branch";
    const hash = test.hash.sha256Hex(canonicalJsonStringify(graph));
    await test.store.putRun({
      id: runId, projectId: "proj_sample", projectKey: "acme-app", hostId: "host_local",
      environmentId: "env_main", environmentPath: "/repos/acme-app", baseBranch: "main",
      originThreadId: null, title: graph.title, presetId: "poteto-engineering", presetScope: "builtin",
      graphVersion: 1, graphHash: hash, graph, policy: GATED_POLICY, runInput,
      status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
      activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
      createdAt: test.clock.nowMs(), updatedAt: test.clock.nowMs(),
    });
    await engine.approveGraph({ runId, graphHash: hash, callerVerifiedUi: true });
    await engine.startRun({ runId });
    return { test, engine, runId };
  }

  const CLEAN_REVIEW = JSON.stringify({ verdict: "pass", summary: "clean", findings: [], closures: [] });

  it("takes the single-wave branch and reconverges at blind_review without deadlocking", async () => {
    const { test, engine, runId } = await bootPoteto({ task: "small fix" });
    test.threads.inlineOutput = (req) => (req.title.includes("Blind") ? CLEAN_REVIEW : undefined);

    const step1 = await engine.stepRun(runId);
    const design = lastDispatch(step1, "architect_design");
    await engine.submitNodeOutput({
      runId, nodeExecId: design.nodeExecId, visitIndex: 0, attempt: 0, fence: design.fence,
      output: '```json\n{"executionMode":"single","summary":"one module"}\n```',
    });

    const gate1 = await engine.stepRun(runId);
    assert.equal(gate1.pendingGates[0]?.nodeId, "approve_design");
    await engine.resolveGate({ runId, nodeId: "approve_design", decision: "approve", callerVerifiedUi: true });

    const implStep = await engine.stepRun(runId);
    lastDispatch(implStep, "route_execution");
    const impl = lastDispatch(implStep, "implement");
    await engine.submitNodeOutput({
      runId, nodeExecId: impl.nodeExecId, visitIndex: 0, attempt: 0, fence: impl.fence, output: { ok: true },
    });

    // fast_gates -> blind_review (reconverged!) -> remediation_loop (exits) -> polish_and_encode
    const afterImpl = await engine.stepRun(runId);
    lastDispatch(afterImpl, "fast_gates");
    lastDispatch(afterImpl, "blind_review");
    const polish = lastDispatch(afterImpl, "polish_and_encode");
    await engine.submitNodeOutput({
      runId, nodeExecId: polish.nodeExecId, visitIndex: 0, attempt: 0, fence: polish.fence, output: { clean: true },
    });

    const signoff = await engine.stepRun(runId);
    lastDispatch(signoff, "final_gates");
    assert.equal(signoff.pendingGates[0]?.nodeId, "delivery_signoff");
    await engine.resolveGate({ runId, nodeId: "delivery_signoff", decision: "approve", callerVerifiedUi: true });
    const done = await engine.stepRun(runId);
    lastDispatch(done, "commit_delivery");
    assert.equal(done.status, "succeeded");
  });

  it("takes the multi-wave branch, holds at approve_wave_plan before slices, inherits skills, merges worktree, and ships", async () => {
    const { test, engine, runId } = await bootPoteto({ task: "multi-module refactor" });
    test.threads.inlineOutput = (req) => (req.title.includes("Blind") ? CLEAN_REVIEW : undefined);

    const step1 = await engine.stepRun(runId);
    const design = lastDispatch(step1, "architect_design");
    await engine.submitNodeOutput({
      runId, nodeExecId: design.nodeExecId, visitIndex: 0, attempt: 0, fence: design.fence,
      output: '{"executionMode":"wave","summary":"two modules"}',
    });
    await engine.stepRun(runId);
    await engine.resolveGate({ runId, nodeId: "approve_design", decision: "approve", callerVerifiedUi: true });

    const planStep = await engine.stepRun(runId);
    lastDispatch(planStep, "route_execution");
    const planner = lastDispatch(planStep, "plan_waves");
    await engine.submitNodeOutput({
      runId, nodeExecId: planner.nodeExecId, visitIndex: 0, attempt: 0, fence: planner.fence,
      output: {
        planKey: "pwave", summary: "two layers",
        slices: [
          { sliceKey: "s1", title: "Core types", dependsOn: [], workspaceMode: "scoped_inplace", profile: "coder_fast", allowedScope: ["src/core/**"], verifyCommands: ["npm test"] },
          { sliceKey: "s2", title: "Isolated adapter", dependsOn: ["s1"], workspaceMode: "worktree", profile: "coder_fast", allowedScope: ["src/adapter/**"], verifyCommands: ["npm test"] },
        ],
      },
    });

    // Slices MUST wait behind approve_wave_plan!
    const gateStep = await engine.stepRun(runId);
    assert.equal(gateStep.status, "awaiting_human");
    assert.equal(gateStep.pendingGates[0]?.nodeId, "approve_wave_plan");

    const expandedRun = await test.store.getRun(runId);
    const s1Node = expandedRun?.graph.nodes.find((n) => n.id === "s1");
    assert.equal(s1Node?.kind, "agent");
    if (s1Node?.kind === "agent") {
      assert.ok(s1Node.skills.includes("tdd"), "slice inherits coder skills, not planner skills");
      assert.ok(s1Node.inputs.some((input) => input.source.kind === "node_output" && input.source.nodeId === "architect_design"));
    }

    await engine.resolveGate({ runId, nodeId: "approve_wave_plan", decision: "approve", callerVerifiedUi: true });

    const s1Step = await engine.stepRun(runId);
    const s1 = lastDispatch(s1Step, "s1");
    await engine.submitNodeOutput({ runId, nodeExecId: s1.nodeExecId, visitIndex: 0, attempt: 0, fence: s1.fence, output: { ok: true } });

    const s2Step = await engine.stepRun(runId);
    const s2 = lastDispatch(s2Step, "s2");
    await engine.submitNodeOutput({ runId, nodeExecId: s2.nodeExecId, visitIndex: 0, attempt: 0, fence: s2.fence, output: { ok: true } });

    // merge_pwave_l1 merges s2 -> wave_gates -> blind_review -> polish_and_encode
    const postWave = await engine.stepRun(runId);
    lastDispatch(postWave, "merge_pwave_l1");
    lastDispatch(postWave, "wave_gates");
    lastDispatch(postWave, "blind_review");
    assert.deepEqual(test.host.state.merges.map((m) => m.selectionKey), ["s2"]);
    const polish = lastDispatch(postWave, "polish_and_encode");
    await engine.submitNodeOutput({ runId, nodeExecId: polish.nodeExecId, visitIndex: 0, attempt: 0, fence: polish.fence, output: { ok: true } });

    await engine.stepRun(runId);
    await engine.resolveGate({ runId, nodeId: "delivery_signoff", decision: "approve", callerVerifiedUi: true });
    const done = await engine.stepRun(runId);
    assert.equal(done.status, "succeeded");
  });

  it("blocks merge_worktree when a candidate worktree touches a protected glob", async () => {
    const graph = compileWorkflowSpec(WorkflowSpecSchema.parse({
      schemaVersion: 1, id: "wt-guard", title: "Worktree merge guard",
      steps: [
        { kind: "agent", id: "slice", label: "Slice", profile: "coder_fast", skills: [], workspaceMode: "worktree", allowedScope: ["src/**"], inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "edit" },
        { kind: "host_exec", id: "merge_s", label: "Merge slice", workspaceMode: "shared_checkout", operation: { kind: "merge_worktree", fromNodeIds: ["slice"] } },
        { kind: "host_exec", id: "gate", label: "Gate", workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "fast" } },
        { kind: "host_exec", id: "ship", label: "Commit", workspaceMode: "shared_checkout", operation: { kind: "git_local_commit", messageTemplate: "chore: ship" } },
      ],
    }));
    const policy = GlobalPolicySchema.parse({ ...GATED_POLICY, protectedGlobs: ["protected/**"] });
    const test = createTestPorts("/repos/acme-app");
    await seedDefaultProfiles(test.store);
    const engine = createWorkflowEngine(test.ports);
    const runId = "run_wt_guard";
    const hash = test.hash.sha256Hex(canonicalJsonStringify(graph));
    await test.store.putRun({
      id: runId, projectId: "proj_sample", projectKey: "acme-app", hostId: "host_local",
      environmentId: "env_main", environmentPath: "/repos/acme-app", baseBranch: "main",
      originThreadId: null, title: graph.title, presetId: null, presetScope: "dynamic",
      graphVersion: 1, graphHash: hash, graph, policy, runInput: { task: "edit" },
      status: "awaiting_graph_approval", baseSha: null, activeCheckpointSha: null,
      activeDurationMs: 0, activeSince: null, spentUsd: 0, approvedGraphHash: null,
      createdAt: test.clock.nowMs(), updatedAt: test.clock.nowMs(),
    });
    await engine.approveGraph({ runId, graphHash: hash, callerVerifiedUi: true });
    await engine.startRun({ runId });

    const s1 = await engine.stepRun(runId);
    const slice = lastDispatch(s1, "slice");
    test.host.state.filesChanged = ["protected/secrets.env"];
    await engine.submitNodeOutput({ runId, nodeExecId: slice.nodeExecId, visitIndex: 0, attempt: 0, fence: slice.fence, output: { ok: true } });

    const blocked = await engine.stepRun(runId);
    assert.equal(blocked.status, "blocked");
    assert.equal(test.host.state.merges.length, 0);
    const mergeRow = (await test.store.listNodeExecutions(runId)).find((row) => row.nodeId === "merge_s");
    assert.match(mergeRow?.error ?? "", /mutation_blocked: protected_glob_touched/u);
  });
});

describe("mid-graph diffBaseRef, real run.synthesize, and smart router mention", () => {
  it("resolves real git merge-base and explicit diffBaseRef on mid-graph entry", async () => {
    const repo = tempDir("wh-midgraph-git-");
    git(repo, "init", "-b", "main");
    writeFileSync(path.join(repo, "base.txt"), "base\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "init");
    const mainSha = git(repo, "rev-parse", "HEAD");

    git(repo, "checkout", "-b", "feat/work");
    writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "commit 1");
    const c1Sha = git(repo, "rev-parse", "HEAD");
    writeFileSync(path.join(repo, "b.ts"), "export const b = 2;\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "commit 2");

    const autoBase = await inspectWorkspace({ repoPath: repo, baseBranch: "main" });
    assert.equal(autoBase.resolvedDiffBaseSha, mainSha);
    const diffAuto = await readDiff({ repoPath: repo, base: "run_base", baseSha: autoBase.resolvedDiffBaseSha ?? undefined, mode: "stat" });
    assert.deepEqual(diffAuto.filesChanged, ["a.ts", "b.ts"]);

    const explicitBase = await inspectWorkspace({ repoPath: repo, diffBaseRef: "HEAD~1" });
    assert.equal(explicitBase.resolvedDiffBaseSha, c1Sha);
    const diffExplicit = await readDiff({ repoPath: repo, base: "run_base", baseSha: explicitBase.resolvedDiffBaseSha ?? undefined, mode: "stat" });
    assert.deepEqual(diffExplicit.filesChanged, ["b.ts"]);

    await assert.rejects(
      inspectWorkspace({ repoPath: repo, diffBaseRef: "nonexistent-ref-xyz" }),
      /INVALID_DIFF_BASE_REF/u,
    );
  });

  it("supports real spec synthesis, mid-graph run.create, and smart entry routing mention table", async () => {
    const repo = tempDir("wh-router-repo-");
    const dataDir = tempDir("wh-router-data-");
    const mock = makeMinimalBb(dataDir, repo);
    const test = createTestPorts(repo);
    const runtime = createWorkflowServerRuntime({
      bb: mock.bb, db: mock.db as never, dataDir, defaultHostId: "host_local",
      host: test.host, threads: test.threads, skills: test.ports.skills,
    });
    try {
      const caller = { kind: "rpc" as const, callerVerifiedUi: true, projectId: "proj_sample" };

      // 1. Mid-graph run.create slices poteto-engineering from blind_review
      const mid = await runtime.executeAction("run.create", {
        presetId: "poteto-engineering", presetScope: "builtin",
        projectId: "proj_sample", environmentPath: repo,
        startFromNodeId: "blind_review", diffBaseRef: "main",
        runInput: { task: "review committed feature" },
      }, caller) as { runId: string; graph: { entryNodeId: string; nodes: { id: string }[] }; requiresDiffBase?: boolean };
      assert.equal(mid.graph.entryNodeId, "blind_review");
      assert.equal(mid.requiresDiffBase, true);
      assert.ok(!mid.graph.nodes.some((n) => n.id === "architect_design"));

      // 2. Illegal mid-graph entry (bypassing final_gates) is rejected fail-closed
      await assert.rejects(
        runtime.executeAction("run.create", {
          presetId: "poteto-engineering", presetScope: "builtin",
          projectId: "proj_sample", environmentPath: repo,
          startFromNodeId: "commit_delivery",
        }, caller),
        /INVALID_ENTRY_NODE/u,
      );

      // 3. Real run.synthesize compiles caller's structured WorkflowSpec
      const synth = await runtime.executeAction("run.synthesize", {
        projectId: "proj_sample", environmentPath: repo, request: "custom readonly audit",
        spec: {
          schemaVersion: 1, id: "custom-audit", title: "Custom Audit",
          steps: [{
            kind: "agent", id: "audit", label: "Audit", profile: "reviewer_strong",
            skills: [], workspaceMode: "repo_tree_readonly",
            inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "audit",
          }],
        },
      }, caller) as { runId: string; graph: { id: string; nodes: { id: string }[] }; violations: unknown[] };
      assert.equal(synth.graph.id, "custom-audit");
      assert.deepEqual(synth.graph.nodes.map((n) => n.id), ["audit"]);
      assert.equal(synth.violations.length, 0);

      // 4. Smart entry router mention emits node table with eligibility
      const provider = mock.mentionProviders.find((p) => p.id === "workflow-harness");
      assert.ok(provider);
      const resolved = await provider.resolve("preset:builtin:poteto-engineering");
      assert.match(resolved.context, /入口路由协议/u);
      assert.match(resolved.context, /`blind_review`.*可中段起跑/u);
      assert.match(resolved.context, /`commit_delivery`.*不可作起点/u);
      assert.match(resolved.context, /startFromNodeId/u);
    } finally {
      runtime.dispose();
      mock.db.close();
    }
  });
});
