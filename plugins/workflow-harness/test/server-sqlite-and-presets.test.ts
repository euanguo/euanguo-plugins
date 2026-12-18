import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { DEFAULT_CAPABILITY_PROFILES, DEFAULT_PROFILE_IDS } from "../lib/default-profiles.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, validateGraphAgainstPolicy } from "../lib/policy.ts";
import { createWorkflowEngine } from "../kernel/engine.ts";
import { NULL_LOGGER, type WorkflowRunRecord } from "../kernel/ports.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "../server/migrations.ts";
import { createPresetStore } from "../server/preset-store.ts";
import { createWorkflowSqliteStore, type SqlDatabaseLike, type WorkflowSqliteStore } from "../server/store-sqlite.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort, createVirtualClock,
} from "./support/kernel-fakes.ts";

/**
 * Real SQLite persistence and the four-tier preset system.
 *
 * node:sqlite's DatabaseSync is a synchronous BbDatabase shim with the same
 * prepare/run/get/all surface the plugin uses on better-sqlite3, so these tests
 * exercise the real migrations and unique constraints without a mock store.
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

const presetHost = {
  readRepoPresets: async (input: { repoPath: string }) => readRepoPresets(input),
  writeRepoPreset: async (input: { repoPath: string; id: string; json: string }) => writeRepoPreset(input),
  deleteRepoPreset: async (input: { repoPath: string; id: string }) => deleteRepoPreset(input),
};

function createDb(): { db: DatabaseSync; store: WorkflowSqliteStore } {
  const db = new DatabaseSync(":memory:");
  for (const sql of WORKFLOW_HARNESS_MIGRATIONS) db.exec(sql);
  return { db, store: createWorkflowSqliteStore(db as unknown as SqlDatabaseLike) };
}

function makeRun(_store: WorkflowSqliteStore, graph: WorkflowRunRecord["graph"], runId = "run_sample0001"): WorkflowRunRecord {
  const now = 1_700_000_000_000;
  const hash = createHashPort();
  return {
    id: runId, projectId: "proj_sample0001", projectKey: "acme-app",
    hostId: "host_sample0001", environmentId: "env_sample0001",
    environmentPath: "/repos/acme-app", baseBranch: "main", originThreadId: null,
    title: graph.title, presetId: "tdd-bugfix", presetScope: "builtin",
    graphVersion: 1, graphHash: hash.sha256Hex(canonicalJsonStringify(graph)),
    graph, policy: GlobalPolicySchema.parse({
      ...DEFAULT_GLOBAL_POLICY, gates: { fast: ["true"], milestone: ["true"] },
    }),
    runInput: { task: "fix the bug" }, status: "awaiting_graph_approval",
    baseSha: null, activeCheckpointSha: null, activeDurationMs: 0, activeSince: null,
    spentUsd: 0, approvedGraphHash: null, createdAt: now, updatedAt: now,
  };
}

describe("real SQLite store · migrations and constraints", () => {
  it("creates the 5 + 1 tables with the required run columns", () => {
    const { db } = createDb();
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
      .map((row) => row.name);
    for (const table of ["wh_runs", "wh_node_executions", "wh_artifacts", "wh_events", "wh_run_worktrees", "wh_config"]) {
      assert.ok(tables.includes(table), `missing table ${table}`);
    }
    const columns = (db.prepare("PRAGMA table_info(wh_runs)").all() as { name: string }[]).map((row) => row.name);
    for (const column of [
      "preset_scope", "host_id", "project_key", "environment_path", "base_branch",
      "origin_thread_id", "graph_version", "graph_hash", "active_duration_ms",
      "active_since", "last_parent_notice_key", "openspec_archived_at",
    ]) {
      assert.ok(columns.includes(column), `missing wh_runs.${column}`);
    }
    db.close();
  });

  it("round-trips runs, enforces unique attempts and event keys, and stores worktrees/config", async () => {
    const { db, store } = createDb();
    const spec = WorkflowSpecSchema.parse(JSON.parse(readFileSync(new URL("../presets/tdd-bugfix.json", import.meta.url), "utf8")));
    const graph = compileWorkflowSpec(spec);
    const run = makeRun(store, graph);
    await store.putRun(run);
    const loaded = await store.getRun(run.id);
    assert.equal(loaded?.graphHash, run.graphHash);
    assert.equal(loaded?.presetScope, "builtin");
    assert.equal(loaded?.runInput["task"], "fix the bug");
    assert.equal((await store.listRuns()).length, 1);

    const now = run.createdAt;
    const exec = {
      id: "exec_one", runId: run.id, nodeId: "repro_and_fix", parentExecId: null,
      itemKey: null, visitIndex: 0, attempt: 0, fence: 1, status: "running" as const,
      routeTo: null, threadId: "thr_sample0001", spawnNonce: "nonce_sample0001",
      providerId: "pi", model: "deepseek-v4.1-flash-free", vendorFamily: "deepseek",
      quotaPoolKey: null, workspaceMode: "scoped_inplace" as const,
      workspacePath: "/repos/acme-app", allowedScope: ["src/**"],
      beforeFingerprint: null, afterFingerprint: null, postSubmitHashes: null,
      snapshotSha: null, reuseCount: 0, output: null, error: null,
      startedAt: now, finishedAt: null,
    };
    await store.insertNodeExecution(exec);
    await assert.rejects(
      store.insertNodeExecution({ ...exec, id: "exec_duplicate" }),
      /UNIQUE|constraint/iu,
    );
    await store.putNodeExecution({ ...exec, status: "passed", output: { ok: true }, finishedAt: now + 5 });
    const executions = await store.listNodeExecutions(run.id);
    assert.equal(executions.length, 1);
    assert.equal(executions[0]?.status, "passed");
    assert.deepEqual(executions[0]?.output, { ok: true });

    const event = {
      runId: run.id, nodeExecId: exec.id, eventKey: "node:exec_one:dispatch",
      eventType: "node_dispatched", actor: "kernel", payload: { nodeId: "repro_and_fix" },
      createdAt: now,
    };
    assert.equal(await store.appendEvent(event), true);
    assert.equal(await store.appendEvent(event), false);
    assert.equal((await store.listEvents(run.id)).length, 1);

    await store.putArtifact({
      id: "artifact_one", runId: run.id, nodeExecId: exec.id, kind: "finding",
      artifactKey: "fnd_one", status: "open", payload: { findingKey: "fnd_one" },
      createdAt: now, updatedAt: now,
    });
    assert.equal((await store.listArtifacts(run.id))[0]?.kind, "finding");

    await store.putWorktree({
      id: "wt_one", runId: run.id, nodeExecId: exec.id, itemKey: "minimal",
      path: "/repos/acme-app/.bb/worktrees/minimal", branch: "wf/run_sample0001/minimal",
      state: "creating", headSha: null, createdAt: now, updatedAt: now,
    });
    assert.equal((await store.listWorktrees(run.id))[0]?.state, "creating");

    await store.setConfig("sample.key", { enabled: true });
    assert.deepEqual(await store.getConfig("sample.key"), { enabled: true });
    await store.setConfig("sample.key", null);
    assert.equal(await store.getConfig("sample.key"), null);
    db.close();
  });

  it("recovers an in-flight run across store and engine re-instantiation", async () => {
    const { db, store } = createDb();
    const presetStore = createPresetStore({ dataDir: tempDir("wh-preset-data-"), host: presetHost });
    const preset = await presetStore.getPreset("tdd-bugfix");
    assert.ok(preset);
    for (const profile of DEFAULT_CAPABILITY_PROFILES) {
      await store.setConfig(`profile:${profile.id}`, profile);
    }
    await store.setConfig("broker.profile_ids", [...DEFAULT_PROFILE_IDS]);
    const run = makeRun(store, preset.graph);
    await store.putRun(run);

    const clock = createVirtualClock();
    const hash = createHashPort();
    const host = createFakeHost(clock);
    const threads = createFakeThreads();
    const skills = createFakeSkills();
    const engine1 = createWorkflowEngine({ store, host, threads, skills, clock, hash, logger: NULL_LOGGER });
    await engine1.approveGraph({ runId: run.id, graphHash: run.graphHash, callerVerifiedUi: true });
    await engine1.startRun({ runId: run.id });
    const first = await engine1.stepRun(run.id);
    assert.equal(first.dispatched[0]?.nodeId, "repro_and_fix");
    const dispatched = (await store.listNodeExecutions(run.id))[0];
    assert.ok(dispatched?.threadId);
    threads.status.set(dispatched.threadId, "running");

    const store2 = createWorkflowSqliteStore(db as unknown as SqlDatabaseLike);
    const engine2 = createWorkflowEngine({ store: store2, host, threads, skills, clock, hash, logger: NULL_LOGGER });
    const report = await engine2.reconcileOnStartup();
    assert.equal(report.runs, 1);
    assert.equal(report.keptExecutions, 1);
    assert.equal(report.orphanedExecutions, 0);
    const submitted = await engine2.submitNodeOutput({
      runId: run.id, nodeExecId: dispatched.id, visitIndex: dispatched.visitIndex,
      attempt: dispatched.attempt, fence: dispatched.fence, output: { summary: "fixed" },
    });
    assert.equal(submitted.accepted, true);
    const next = await engine2.stepRun(run.id);
    assert.ok(next.dispatched.some((entry) => entry.nodeId === "verify_gates"));
    assert.ok(next.dispatched.some((entry) => entry.nodeId === "blind_review"));
    db.close();
  });
});

describe("four-tier preset store", () => {
  it("ships valid flagship builtin presets that compile and pass default policy", async () => {
    const presetStore = createPresetStore({ dataDir: tempDir("wh-preset-data-"), host: presetHost });
    const resolved = await presetStore.listResolvedPresets();
    const ids = resolved.map((preset) => preset.id);
    assert.deepEqual(ids, ["arena-interrogate", "openspec-delivery", "poteto-engineering", "research-rfc", "tdd-bugfix"]);
    for (const preset of resolved) {
      assert.equal(preset.scope, "builtin");
      assert.deepEqual(preset.overriddenScopes, []);
      assert.match(preset.contentHash, /^[0-9a-f]{64}$/u);
      assert.match(preset.graphHash, /^[0-9a-f]{64}$/u);
      const validation = validateGraphAgainstPolicy(preset.graph, DEFAULT_GLOBAL_POLICY);
      assert.equal(validation.ok, true, JSON.stringify(validation.violations));
    }
    const tdd = await presetStore.getPreset("tdd-bugfix");
    assert.ok(tdd);
    const tddNodes = new Map(tdd.graph.nodes.map((node) => [node.id, node]));
    assert.equal(tddNodes.get("repro_and_fix")?.kind, "agent");
    const repro = tddNodes.get("repro_and_fix");
    assert.equal(repro?.kind, "agent");
    if (repro?.kind === "agent") assert.deepEqual(repro.skills, ["tdd", "principle-prove-it-works"]);
    const review = tddNodes.get("blind_review");
    assert.equal(review?.kind, "agent");
    if (review?.kind === "agent") {
      assert.deepEqual(review.heterogeneity?.excludeVendorOf, ["repro_and_fix"]);
      assert.equal(review.workspaceMode, "repo_tree_readonly");
      assert.deepEqual(review.skills, ["blast-radius"]);
      assert.equal(review.commitReducer, "review_verdict");
      assert.equal(review.threadReuse?.mode, "reuse_last_visit");
      assert.equal(review.threadReuse?.maxReuses, 3);
    }
    assert.ok(tddNodes.has("fix_loop"));
    assert.ok(tddNodes.has("final_gates"));
    assert.ok(tddNodes.has("commit"));

    const arena = await presetStore.getPreset("arena-interrogate");
    assert.ok(arena);
    const arenaNodes = new Map(arena.graph.nodes.map((node) => [node.id, node]));
    const seats = arenaNodes.get("arena_seats");
    assert.equal(seats?.kind, "fanout");
    if (seats?.kind === "fanout") {
      assert.equal(seats.items.kind, "static");
      if (seats.items.kind === "static") assert.equal(seats.items.entries.length, 2);
      assert.equal(seats.workspaceMode, "worktree");
      assert.equal(seats.worktreeSeedMode, "working_tree_snapshot");
      assert.equal(seats.joinPolicy, "keep_worktrees");
      assert.equal(seats.child.heterogeneity?.heterogeneousSeats, true);
      assert.deepEqual(seats.child.skills, ["principle-prove-it-works"]);
    }
    const probes = arenaNodes.get("verify_repros");
    assert.equal(probes?.kind, "host_exec");
    if (probes?.kind === "host_exec") assert.equal(probes.operation.kind, "read_only_probes");
    const judge = arenaNodes.get("cross_judge");
    assert.equal(judge?.kind, "agent");
    if (judge?.kind === "agent") {
      assert.equal(judge.profile, "reviewer_strong");
      assert.equal(judge.workspaceMode, "repo_tree_readonly");
      assert.deepEqual(judge.skills, ["blast-radius"]);
    }
    assert.equal(arenaNodes.get("verify_winner_gates")?.kind, "host_exec");
    assert.equal(arenaNodes.get("merge_winner")?.kind, "host_exec");
    assert.equal(arenaNodes.get("cleanup")?.kind, "host_exec");

    for (const file of ["tdd-bugfix.json", "arena-interrogate.json"]) {
      const spec = WorkflowSpecSchema.parse(JSON.parse(readFileSync(new URL(`../presets/${file}`, import.meta.url), "utf8")));
      const graph = compileWorkflowSpec(spec);
      assert.equal(validateGraphAgainstPolicy(graph, DEFAULT_GLOBAL_POLICY).ok, true, file);
    }
  });

  it("refuses to mutate builtin presets and prompts a fork", async () => {
    const presetStore = createPresetStore({ dataDir: tempDir("wh-preset-data-"), host: presetHost });
    const tdd = await presetStore.getPreset("tdd-bugfix");
    assert.ok(tdd);
    await assert.rejects(
      presetStore.savePreset({ id: "tdd-bugfix", title: "x", scope: "builtin", spec: tdd.spec, overwrite: true }),
      /BUILTIN_PRESET_READ_ONLY|fork/iu,
    );
    await assert.rejects(
      presetStore.deletePreset({ id: "tdd-bugfix", scope: "builtin" }),
      /BUILTIN_PRESET_READ_ONLY|fork/iu,
    );
  });

  it("resolves builtin < global < project_external < project_repo and deletes back down", async () => {
    const dataDir = tempDir("wh-preset-data-");
    const repo = tempDir("wh-preset-repo-");
    mkdirSync(repo, { recursive: true });
    const presetStore = createPresetStore({ dataDir, host: presetHost, nowMs: () => 1_700_000_000_000 });
    const base = await presetStore.getPreset("tdd-bugfix");
    assert.ok(base);

    const globalSpec = WorkflowSpecSchema.parse({ ...base.spec, title: "Global TDD" });
    await presetStore.savePreset({ id: "tdd-bugfix", title: "Global TDD", scope: "global", spec: globalSpec });
    await assert.rejects(
      presetStore.savePreset({ id: "tdd-bugfix", title: "Global TDD", scope: "global", spec: globalSpec }),
      /PRESET_EXISTS/iu,
    );
    let resolved = await presetStore.listResolvedPresets("acme-app", repo);
    let entry = resolved.find((preset) => preset.id === "tdd-bugfix");
    assert.equal(entry?.scope, "global");
    assert.equal(entry?.title, "Global TDD");
    assert.deepEqual(entry?.overriddenScopes, ["builtin"]);

    const extSpec = WorkflowSpecSchema.parse({ ...base.spec, title: "Project External TDD" });
    await presetStore.savePreset({
      id: "tdd-bugfix", title: "Project External TDD", scope: "project_external",
      projectKey: "acme-app", spec: extSpec, overwrite: true,
    });
    assert.equal(existsSync(path.join(dataDir, "projects", "acme-app", "presets", "tdd-bugfix.json")), true);
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    entry = resolved.find((preset) => preset.id === "tdd-bugfix");
    assert.equal(entry?.scope, "project_external");
    assert.deepEqual(entry?.overriddenScopes, ["builtin", "global"]);
    const otherProject = await presetStore.listResolvedPresets("other-app", repo);
    assert.equal(otherProject.find((preset) => preset.id === "tdd-bugfix")?.scope, "global");

    const repoSpec = WorkflowSpecSchema.parse({ ...base.spec, title: "Repo TDD" });
    await presetStore.savePreset({
      id: "tdd-bugfix", title: "Repo TDD", scope: "project_repo",
      repoPath: repo, spec: repoSpec, overwrite: true,
    });
    assert.equal(existsSync(path.join(repo, ".bb", "workflows", "tdd-bugfix.json")), true);
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    entry = resolved.find((preset) => preset.id === "tdd-bugfix");
    assert.equal(entry?.scope, "project_repo");
    assert.equal(entry?.title, "Repo TDD");
    assert.deepEqual(entry?.overriddenScopes, ["builtin", "global", "project_external"]);

    assert.deepEqual(
      await presetStore.deletePreset({ id: "tdd-bugfix", scope: "project_repo", repoPath: repo }),
      { deleted: true },
    );
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    assert.equal(resolved.find((preset) => preset.id === "tdd-bugfix")?.scope, "project_external");
    assert.deepEqual(
      await presetStore.deletePreset({ id: "tdd-bugfix", scope: "project_external", projectKey: "acme-app" }),
      { deleted: true },
    );
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    assert.equal(resolved.find((preset) => preset.id === "tdd-bugfix")?.scope, "global");
    assert.deepEqual(
      await presetStore.deletePreset({ id: "tdd-bugfix", scope: "global" }),
      { deleted: true },
    );
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    assert.equal(resolved.find((preset) => preset.id === "tdd-bugfix")?.scope, "builtin");
    assert.deepEqual(
      await presetStore.deletePreset({ id: "tdd-bugfix", scope: "global" }),
      { deleted: false },
    );
    await assert.rejects(
      presetStore.savePreset({ id: "Bad.Id", title: "bad", scope: "global", spec: globalSpec }),
      /INVALID_PRESET_ID/iu,
    );
  });

  it("promotes a dynamic run graph to global, project_external, and project_repo", async () => {
    const dataDir = tempDir("wh-preset-data-");
    const repo = tempDir("wh-preset-repo-");
    const presetStore = createPresetStore({ dataDir, host: presetHost, nowMs: () => 1_700_000_000_000 });
    const base = await presetStore.getPreset("tdd-bugfix");
    assert.ok(base);
    const run = { graph: base.graph };

    await presetStore.promoteRunToPreset(run, {
      id: "promoted-flow", scope: "global", title: "Promoted Flow",
      description: "Promoted from a dynamic run",
    });
    assert.equal(existsSync(path.join(dataDir, "presets", "promoted-flow.json")), true);
    let resolved = await presetStore.listResolvedPresets("acme-app", repo);
    const globalEntry = resolved.find((preset) => preset.id === "promoted-flow");
    assert.equal(globalEntry?.scope, "global");
    assert.equal(globalEntry?.description, "Promoted from a dynamic run");
    assert.deepEqual(
      globalEntry?.graph.nodes.map((node) => node.id),
      base.graph.nodes.map((node) => node.id),
    );

    await presetStore.promoteRunToPreset(run, {
      id: "promoted-flow", scope: "project_external", projectKey: "acme-app",
      title: "Promoted Flow Ext",
    });
    assert.equal(existsSync(path.join(dataDir, "projects", "acme-app", "presets", "promoted-flow.json")), true);
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    assert.equal(resolved.find((preset) => preset.id === "promoted-flow")?.scope, "project_external");
    assert.deepEqual(
      resolved.find((preset) => preset.id === "promoted-flow")?.overriddenScopes,
      ["global"],
    );

    await presetStore.promoteRunToPreset(run, {
      id: "promoted-flow", scope: "project_repo", repoPath: repo,
      title: "Promoted Flow Repo",
    });
    assert.equal(existsSync(path.join(repo, ".bb", "workflows", "promoted-flow.json")), true);
    resolved = await presetStore.listResolvedPresets("acme-app", repo);
    assert.equal(resolved.find((preset) => preset.id === "promoted-flow")?.scope, "project_repo");
    assert.deepEqual(
      resolved.find((preset) => preset.id === "promoted-flow")?.overriddenScopes,
      ["global", "project_external"],
    );
  });
});
