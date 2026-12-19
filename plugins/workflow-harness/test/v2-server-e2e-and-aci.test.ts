import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import { hostJobCancel, hostJobPoll, hostJobStart } from "../host/gates/host-job-manager.ts";
import { createCheckpoint, localCommitOnly, rollbackCheckpoint } from "../host/git/commit-checkpoint.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff } from "../host/git/read-diff.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { cleanupWorktree, createWorktree, listPluginWorktrees } from "../host/worktree/lifecycle.ts";
import { mergeWorktree, prepareAndReverseMerge } from "../host/worktree/seed-and-merge.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { agentCallerContext, cliCallerContext, rpcCallerContext } from "../server/action-router.ts";
import { spillPayload } from "../server/agent-format.ts";
import { createWorkflowMentionProvider } from "../server/mention-provider.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "../server/migrations.ts";
import type { ReviewSeatSpawnRequest, ReviewThreadPort, WorkflowHostPort } from "../server/ports.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRepo(): string {
  const repo = makeTempDir("wh-v2-repo-");
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Sample Dev"]);
  git(["config", "user.email", "dev@example.invalid"]);
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "acme-app", scripts: { test: "node -e 'process.exit(0)'" } }));
  writeFileSync(path.join(repo, "src.txt"), "hello\n");
  writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
  git(["add", "."]);
  git(["commit", "-m", "init"]);
  return repo;
}

function makeHostPort(dataDir: string): WorkflowHostPort {
  return {
    inspectWorkspace: (input) => inspectWorkspace(input),
    captureWorkspaceFingerprint: (input) => captureWorkspaceFingerprint(input),
    captureScopedFileHashes: (input) => captureScopedFileHashes(input),
    readDiff: (input) => readDiff({ ...input, hostDataDir: dataDir }),
    createCheckpoint: (input) => createCheckpoint(input, { hostDataDir: dataDir }),
    rollbackCheckpoint: (input) => rollbackCheckpoint(input),
    localCommitOnly: (input) => localCommitOnly(input),
    createWorktree: (input) => createWorktree(input, { hostDataDir: dataDir }),
    prepareAndReverseMerge: (input) => prepareAndReverseMerge(input),
    mergeWorktree: (input) => mergeWorktree(input),
    cleanupWorktree: (input) => cleanupWorktree(input, { hostDataDir: dataDir }),
    listPluginWorktrees: (input) => listPluginWorktrees(input, { hostDataDir: dataDir }),
    evaluateAntiGoodhart: (input) => evaluateAntiGoodhart({ ...input, hostDataDir: dataDir }),
    detectProjectGates: async (input) => detectProjectGates(input),
    executeProjectGates: async () => { throw new Error("unused"); },
    executeReadOnlyProbes: async () => { throw new Error("unused"); },
    hostJobStart: async (input) => hostJobStart(input, { hostDataDir: dataDir }),
    hostJobPoll: async (input) => hostJobPoll(input),
    hostJobCancel: async (input) => hostJobCancel(input),
    openspecOp: async () => ({ ok: true, op: "list", archivedPath: null, changes: [] }),
    readRepoPresets: async (input) => readRepoPresets(input),
    writeRepoPreset: async (input) => writeRepoPreset(input),
    deleteRepoPreset: async (input) => deleteRepoPreset(input),
  };
}

function makeFakeBb(
  db: DatabaseSync,
  dataDir: string,
  registeredTools: Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>,
  cliRef: { commands: { name: string }[] },
  rpcRef?: { handlers: Record<string, (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>> },
) {
  return {
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    storage: {
      database: () => db,
      migrate: (target: DatabaseSync, statements: string[]) => {
        for (const sql of statements) target.exec(sql);
      },
      experimental_directory: () => dataDir,
    },
    realtime: { publish: () => undefined },
    agents: {
      configure: () => undefined,
      registerTool: (def: { name: string; execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }) => {
        registeredTools.set(def.name, def);
      },
    },
    rpc: {
      register: (_contract: unknown, handlers: Record<string, (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>>) => {
        if (rpcRef) rpcRef.handlers = handlers;
      },
    },
    cli: {
      register: (def: { commands: { name: string }[] }) => { cliRef.commands = def.commands; },
    },
    events: { on: () => undefined },
    ui: { registerMentionProvider: () => undefined },
    onDispose: () => undefined,
    sdk: {
      projects: { list: async () => [], get: async () => ({ sources: [] }) },
      environments: { list: async () => [] },
      hosts: { list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }] },
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v2 SQLite migration, honest audit, gates, reviews, commits, auth, and ACI", () => {
  it("drops legacy DAG tables while preserving wh_config profiles and policies", () => {
    const db = new DatabaseSync(":memory:");
    for (const sql of WORKFLOW_HARNESS_MIGRATIONS.slice(0, 21)) db.exec(sql);
    db.prepare(`INSERT INTO wh_config (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
      "policy:project:acme",
      JSON.stringify({ gates: { fast: ["npm test"] } }),
      100,
    );
    for (const sql of WORKFLOW_HARNESS_MIGRATIONS.slice(21)) db.exec(sql);
    const tables = new Set(
      (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name),
    );
    assert.ok(!tables.has("wh_runs"));
    assert.ok(!tables.has("wh_node_executions"));
    assert.ok(tables.has("wh_sessions"));
    assert.ok(tables.has("wh_gate_ledgers"));
    assert.ok(tables.has("wh_review_rounds"));
    assert.ok(tables.has("wh_review_seats"));
    assert.ok(tables.has("wh_findings"));
    assert.ok(tables.has("wh_config"));
    const preserved = db.prepare(`SELECT value_json FROM wh_config WHERE key = ?`).get("policy:project:acme") as { value_json: string };
    assert.deepEqual(JSON.parse(preserved.value_json), { gates: { fast: ["npm test"] } });
    db.close();
  });

  it("enforces honest audit, green-gate commit without human click, protected globs, and optional signoff", async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-v2-data-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>();
    const cliRef = { commands: [] as { name: string }[] };
    const rpcRef = { handlers: {} as Record<string, (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>> };
    const sent: { threadId: string; prompt: string }[] = [];
    const threads: ReviewThreadPort = {
      spawnSeat: async (req) => ({ threadId: `thr_seat_${req.seatKey}_${req.fence}`, providerId: req.providerId, model: req.model }),
      send: async (threadId, prompt) => { sent.push({ threadId, prompt }); },
      get: async (threadId) => ({ threadId, status: "running", output: null }),
      stop: async () => undefined,
    };
    const runtime = createWorkflowServerRuntime({
      bb: makeFakeBb(db, dataDir, tools, cliRef, rpcRef) as never,
      db,
      dataDir,
      host: makeHostPort(dataDir),
      threads,
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
    });
    try {
      // Top-level CLI descriptors strictly kebab-case.
      for (const cmd of cliRef.commands) {
        assert.match(cmd.name, /^[a-z0-9-]+$/u);
      }
      for (const expected of ["session", "gate", "review", "workspace", "playbook", "skill-pack", "profile", "policy", "call"]) {
        assert.ok(cliRef.commands.some((c) => c.name === expected), `missing cli group ${expected}`);
      }

      // Agent vs review-seat tool partitioning.
      assert.deepEqual(
        runtime.configureAgent({ thread: { id: "thr_sample0001" } } as never).tools,
        ["wh_session", "wh_gate", "wh_review", "wh_workspace"],
      );
      assert.equal(tools.has("wh_session"), true);
      assert.equal(tools.has("wh_submit_review"), true);

      // Set project fast gate via agent tool.
      await tools.get("wh_gate")!.execute(
        { action: "set_project_gates", projectId: "proj_sample0001", repoPath: repo, gates: { fast: ["node -e 'process.exit(0)'"] } },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );

      // Start session via wh_session and verify concise size (< 1.5 KB).
      const startText = await tools.get("wh_session")!.execute(
        { action: "start", playbookId: "poteto-engineering", task: "sample feature", projectId: "proj_sample0001", repoPath: repo },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      const sessionId = /session:\s+(ses_[a-z0-9]+)/u.exec(startText)?.[1] ?? "";
      assert.ok(sessionId.startsWith("ses_"));
      assert.ok(Buffer.byteLength(startText, "utf8") < 1_600);

      // Raw shell git commit advances HEAD beyond baseSha -> honest unverified_commit!
      writeFileSync(path.join(repo, "raw.txt"), "bypassed\n");
      execFileSync("git", ["add", "raw.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "raw bypass"], { cwd: repo });
      const statusText = await tools.get("wh_session")!.execute(
        { action: "status", sessionId },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      assert.ok(statusText.includes("audit=unverified_commit"));
      assert.ok(Buffer.byteLength(statusText, "utf8") <= 1_500);

      // Modify src.txt, refuse stale commit, run green gate, then commit without human click!
      writeFileSync(path.join(repo, "src.txt"), "updated\n");
      const staleCommit = await tools.get("wh_workspace")!.execute(
        { action: "commit", sessionId, message: "feat: should fail stale" },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      assert.ok(staleCommit.includes("STALE_GATE"));

      const gateOut = await tools.get("wh_gate")!.execute(
        { action: "run", sessionId, tier: "fast", waitSec: 15 },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      assert.ok(gateOut.includes("status=passed"));

      const commitOut = await tools.get("wh_workspace")!.execute(
        { action: "commit", sessionId, message: "feat: verified update", paths: ["src.txt"] },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      assert.ok(commitOut.includes("commit: sha="));

      const afterCommit = await tools.get("wh_session")!.execute(
        { action: "status", sessionId },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      assert.ok(afterCommit.includes("audit=verified"));

      // Protected glob blocks commit.
      writeFileSync(path.join(repo, "package-lock.json"), '{"changed":true}\n');
      await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agentCallerContext({ threadId: "thr_sample0001" }));
      await assert.rejects(
        () => runtime.executeAction("workspace.commit", { sessionId, message: "bad lock" }, agentCallerContext({ threadId: "thr_sample0001" })),
        /PROTECTED_VIOLATION/u,
      );
      execFileSync("git", ["checkout", "--", "package-lock.json"], { cwd: repo });

      // UI-only lock guards: global policy, allowRelaxation, approve_signoff.
      await assert.rejects(
        () => runtime.executeAction("policy.update", { scope: "project", projectId: "proj_sample0001", project: { allowRelaxation: true } }, cliCallerContext({})),
        /UI_ONLY_ACTION/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.approve_signoff", { sessionId }, agentCallerContext({ threadId: "thr_sample0001" })),
        /UI_ONLY_ACTION/u,
      );
      const approved = await runtime.executeAction("session.approve_signoff", { sessionId, note: "LGTM" }, rpcCallerContext(true)) as { session: { signoffApprovedAt: number | null } };
      assert.ok(approved.session.signoffApprovedAt !== null);

      // Isolated worktree create -> pre-merge protected guard -> cleanup.
      const wtRes = await runtime.executeAction("workspace.worktree_create", { sessionId, label: "slice-a" }, agentCallerContext({ threadId: "thr_sample0001" })) as { worktree: { id: string; path: string } };
      writeFileSync(path.join(wtRes.worktree.path, "package-lock.json"), '{"mutated":true}\n');
      await assert.rejects(
        () => runtime.executeAction("workspace.worktree_merge", { sessionId, worktreeId: wtRes.worktree.id }, agentCallerContext({ threadId: "thr_sample0001" })),
        /WORKTREE_MERGE_BLOCKED/u,
      );
      const cleaned = await runtime.executeAction("workspace.worktree_cleanup", { sessionId, worktreeId: wtRes.worktree.id }, agentCallerContext({ threadId: "thr_sample0001" })) as { cleaned: boolean };
      assert.equal(cleaned.cleaned, true);

      // RPC verified-UI check: experimental_caller === "client" passes, other plugins fail.
      await assert.rejects(
        () => rpcRef.handlers["wh.session.approve_signoff"]!({ sessionId }, { experimental_caller: "other-plugin" }),
        /UI_ONLY_ACTION/u,
      );
      const rpcApproved = await rpcRef.handlers["wh.session.approve_signoff"]!({ sessionId, note: "UI click" }, { experimental_caller: "client" }) as { session: { signoffNote: string } };
      assert.equal(rpcApproved.session.signoffNote, "UI click");

      // 4-tier playbook override priority: builtin < global < project_external < project_repo.
      const basePb = (await runtime.playbookStore.get("tdd-bugfix", { scope: "builtin" }))!.spec;
      await assert.rejects(
        () => runtime.playbookStore.save({ id: "tdd-bugfix", scope: "builtin" as never, spec: basePb }),
        /BUILTIN_PLAYBOOK_READ_ONLY/u,
      );
      await runtime.playbookStore.save({ id: "tdd-bugfix", scope: "global", spec: { ...basePb, title: "Global TDD" }, overwrite: true });
      await runtime.playbookStore.save({ id: "tdd-bugfix", scope: "project_external", projectKey: "proj_sample0001", spec: { ...basePb, title: "Ext TDD" }, overwrite: true });
      await runtime.playbookStore.save({ id: "tdd-bugfix", scope: "project_repo", repoPath: repo, spec: { ...basePb, title: "Repo TDD" }, overwrite: true });
      const resolvedPb = await runtime.playbookStore.get("tdd-bugfix", { projectKey: "proj_sample0001", repoPath: repo });
      assert.equal(resolvedPb?.scope, "project_repo");
      assert.equal(resolvedPb?.title, "Repo TDD");

      // Async gate handoff: waitSec=1 returns running, background poller sends ONE wakeup on completion.
      await tools.get("wh_gate")!.execute(
        { action: "set_project_gates", projectId: "proj_sample0001", repoPath: repo, gates: { milestone: ["node -e 'setTimeout(() => process.exit(0), 1500)'"] } },
        { threadId: "thr_sample0001", projectId: "proj_sample0001" },
      );
      const asyncGate = await runtime.executeAction(
        "gate.run",
        { sessionId, tier: "milestone", waitSec: 1 },
        agentCallerContext({ threadId: "thr_sample0001" }),
      ) as { waited: boolean; ledger: { status: string; id: string } };
      assert.equal(asyncGate.waited, false);
      assert.equal(asyncGate.ledger.status, "running");
      const deadline = Date.now() + 5_000;
      while (sent.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      assert.equal(sent.length, 1);
      assert.ok(sent[0]!.prompt.includes("[wh_gate]") && sent[0]!.prompt.includes("status=passed"));
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("validates blind review resubmission, cascades failures, fails closed on idle, and sends ONE wakeup", async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-v2-rev-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>();
    const cliRef = { commands: [] as { name: string }[] };
    const spawned: ReviewSeatSpawnRequest[] = [];
    const wakeups: { threadId: string; prompt: string }[] = [];
    const threads: ReviewThreadPort = {
      spawnSeat: async (req) => {
        spawned.push(req);
        return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
      },
      send: async (threadId, prompt) => { wakeups.push({ threadId, prompt }); },
      get: async (threadId) => ({ threadId, status: "running", output: null }),
      stop: async () => undefined,
    };
    const runtime = createWorkflowServerRuntime({
      bb: makeFakeBb(db, dataDir, tools, cliRef) as never,
      db,
      dataDir,
      host: makeHostPort(dataDir),
      threads,
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
    });
    try {
      const startRes = await runtime.executeAction(
        "session.start",
        { task: "review flow", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01" },
        agentCallerContext({ threadId: "thr_parent01" }),
      ) as { session: { sessionId: string } };
      const sessionId = startRes.session.sessionId;

      const rev = await runtime.executeAction(
        "review.start",
        { sessionId, seats: ["alpha", "beta"] },
        agentCallerContext({ threadId: "thr_parent01" }),
      ) as { round: { id: string } };
      assert.equal(spawned.length, 2);
      assert.notEqual(spawned[0]!.model, spawned[1]!.model);

      // Seat thread gets ONLY wh_submit_review.
      assert.deepEqual(runtime.configureAgent({ thread: { id: "thr_alpha_f1" } } as never).tools, ["wh_submit_review"]);

      // Invalid submission returns hint WITHOUT closing seat!
      const bad = JSON.parse(await tools.get("wh_submit_review")!.execute(
        { roundId: rev.round.id, seatKey: "alpha", fence: 1, output: { verdict: "pass", summary: "ok", findings: [{ severity: "P9" }], closures: [] } },
        { threadId: "thr_alpha_f1" },
      )) as { accepted: boolean; error: string };
      assert.equal(bad.accepted, false);
      assert.equal(bad.error, "INVALID_REVIEW_VERDICT");

      // Valid resubmission with P0 succeeds and keeps seat closed.
      const goodA = JSON.parse(await tools.get("wh_submit_review")!.execute(
        {
          roundId: rev.round.id,
          seatKey: "alpha",
          fence: 1,
          output: {
            verdict: "fail",
            summary: "found P0",
            findings: [{ findingKey: "src.txt:1-bug", severity: "P0", status: "open", title: "Critical issue", detail: "verified bug" }],
            closures: [],
          },
        },
        { threadId: "thr_alpha_f1" },
      )) as { accepted: boolean };
      assert.equal(goodA.accepted, true);
      assert.equal(wakeups.length, 0);

      // Seat beta fails -> cascades to next model (fence 2) keeping old row as `stale`.
      await runtime.handleThreadFailed({ threadId: "thr_beta_f1", error: "rate limited" });
      assert.equal(spawned.length, 3);
      assert.equal(spawned[2]!.fence, 2);
      const afterCascade = await runtime.executeAction("review.status", { sessionId, roundId: rev.round.id }, agentCallerContext({})) as {
        latest: { seats: { seatKey: string; status: string; fence: number }[] };
      };
      assert.ok(afterCascade.latest.seats.some((s) => s.seatKey === "beta" && s.fence === 1 && s.status === "stale"));

      // Seat beta fence 2 submits cleanly -> ONE consolidated wakeup sent!
      const goodB = JSON.parse(await tools.get("wh_submit_review")!.execute(
        { roundId: rev.round.id, seatKey: "beta", fence: 2, output: { verdict: "pass", summary: "clean", findings: [], closures: [] } },
        { threadId: "thr_beta_f2" },
      )) as { accepted: boolean };
      assert.equal(goodB.accepted, true);
      assert.equal(wakeups.length, 1);
      assert.ok(wakeups[0]!.prompt.includes("status=failed"));

      const p0Only = await runtime.executeAction("review.findings", {
        sessionId, severity: "P0", limit: 1, offset: 0,
      }, agentCallerContext({})) as { findings: { findingKey: string }[]; total: number; openP0: number };
      assert.equal(p0Only.total, 1);
      assert.equal(p0Only.openP0, 1);
      assert.equal(p0Only.findings.length, 1);
      assert.equal(p0Only.findings[0]?.findingKey, "src.txt:1-bug");

      // Agent cannot waive P0; verified UI can.
      await assert.rejects(
        () => runtime.executeAction("review.waive", { sessionId, findingKey: "src.txt:1-bug", reason: "trying to bypass" }, agentCallerContext({})),
        /UI_ONLY_ACTION/u,
      );

      // Idle without submission marks round `incomplete` (fail-closed).
      const rev2 = await runtime.executeAction("review.start", { sessionId, seats: ["gamma"] }, agentCallerContext({})) as { round: { id: string } };
      await runtime.handleThreadIdle({ threadId: "thr_gamma_f1" });
      const rev2Status = await runtime.executeAction("review.status", { sessionId, roundId: rev2.round.id }, agentCallerContext({})) as { latest: { status: string } };
      assert.equal(rev2Status.latest.status, "incomplete");

      // Mention provider resolves playbook, phase, and pack.
      const mention = createWorkflowMentionProvider({
        bb: makeFakeBb(db, dataDir, new Map(), { commands: [] }) as never,
        playbookStore: runtime.playbookStore,
        skillPackStore: runtime.skillPackStore,
        skills: { resolveSkills: async () => [] },
      });
      const pbCtx = await mention.resolve("playbook:builtin:poteto-engineering");
      const phCtx = await mention.resolve("phase:builtin:tdd-bugfix:fix:single");
      const pkCtx = await mention.resolve("pack:builtin:code-review");
      assert.ok(pbCtx.context.includes("Poteto Engineering"));
      assert.ok(phCtx.context.includes("single_phase"));
      assert.ok(pkCtx.context.includes("code-review"));
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("spills oversized payloads, prunes to 40 files, and keeps SKILL.md <= 60 lines", () => {
    const dataDir = makeTempDir("wh-v2-spill-");
    let lastHandle = "";
    for (let i = 0; i < 45; i += 1) {
      lastHandle = spillPayload("x".repeat(5_000), dataDir, `test-${i}`);
    }
    assert.ok(lastHandle.includes("full_payload:"));
    assert.equal(readdirSync(path.join(dataDir, "spills")).length, 40);

    const skillText = readFileSync(path.resolve("skills/workflow-harness/SKILL.md"), "utf8");
    const lines = skillText.trimEnd().split("\n").length;
    assert.ok(lines <= 60, `SKILL.md has ${lines} lines (max 60)`);
    assert.ok(Buffer.byteLength(skillText, "utf8") <= 3_072);
  });

  it("supports sequential multi-commit paths[] split, resolves live review candidates, and upgrades legacy global policy", async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-v2-multicommit-");
    const db = new DatabaseSync(":memory:");
    for (const sql of WORKFLOW_HARNESS_MIGRATIONS) db.exec(sql);
    // Seed a v1-shaped policy:global (missing v2 fields + empty milestone array) to prove upgrade preserves valid rules.
    db.prepare(`INSERT INTO wh_config (key, value_json, updated_at) VALUES (?, ?, ?)`).run(
      "policy:global",
      JSON.stringify({
        gates: { fast: ["node -e 'process.exit(0)'"], milestone: [] },
        protectedGlobs: ["package-lock.json", "secrets/**"],
        maxTotalNodes: 64,
      }),
      100,
    );
    const tools = new Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>();
    const cliRef = { commands: [] as { name: string }[] };
    const spawned: ReviewSeatSpawnRequest[] = [];
    const threads: ReviewThreadPort = {
      spawnSeat: async (req) => {
        spawned.push(req);
        return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
      },
      send: async () => undefined,
      get: async (threadId) => ({ threadId, status: "running", output: null }),
      stop: async () => undefined,
      resolveCandidate: async (candidate) => ({ ...candidate, model: `live/${candidate.model}` }),
    };
    const runtime = createWorkflowServerRuntime({
      bb: makeFakeBb(db, dataDir, tools, cliRef) as never,
      db,
      dataDir,
      host: makeHostPort(dataDir),
      threads,
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
    });
    const agent = agentCallerContext({ threadId: "thr_sample0001" });
    try {
      const upgraded = runtime.getGlobalPolicy();
      assert.deepEqual(upgraded.gates.fast, ["node -e 'process.exit(0)'"]);
      assert.equal(upgraded.gates.milestone, undefined);
      assert.ok(upgraded.protectedGlobs.includes("secrets/**"));
      assert.deepEqual(upgraded.uiOnlyLocks, ["p0_waiver", "policy_relaxation"]);

      const started = await runtime.executeAction("session.start", {
        task: "split delivery into logical commits",
        projectId: "proj_sample0001",
        repoPath: repo,
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;

      writeFileSync(path.join(repo, "alpha.ts"), "export const a = 1;\n");
      writeFileSync(path.join(repo, "beta.ts"), "export const b = 2;\n");
      writeFileSync(path.join(repo, "gamma.ts"), "export const c = 3;\n");

      const gate = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as { ledger: { status: string } };
      assert.equal(gate.ledger.status, "passed");

      // Commit 1 + Commit 2 proceed back-to-back without re-running the gate.
      const c1 = await runtime.executeAction("workspace.commit", {
        sessionId, message: "feat: land alpha", paths: ["alpha.ts"],
      }, agent) as { sha: string };
      assert.ok(c1.sha.length >= 7);
      const c2 = await runtime.executeAction("workspace.commit", {
        sessionId, message: "feat: land beta", paths: ["beta.ts"],
      }, agent) as { sha: string };
      assert.ok(c2.sha.length >= 7 && c2.sha !== c1.sha);

      // Any single-byte edit before Commit 3 must trip STALE_GATE.
      writeFileSync(path.join(repo, "gamma.ts"), "export const c = 30;\n");
      await assert.rejects(
        () => runtime.executeAction("workspace.commit", {
          sessionId, message: "feat: land tampered gamma", paths: ["gamma.ts"],
        }, agent),
        /STALE_GATE/u,
      );

      // Review spawn resolves candidates through live host catalog before seat assignment.
      await runtime.executeAction("review.start", { sessionId, seats: ["correctness"] }, agent);
      assert.equal(spawned.length, 1);
      assert.ok(spawned[0]?.model.startsWith("live/"), `expected live-resolved model, got ${spawned[0]?.model}`);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("pins review rounds to explicit repoPath, uses content-only readonly digests, and applies phase defaults", async () => {
    const repo = makeRepo();
    const reviewRepo = makeRepo();
    const dataDir = makeTempDir("wh-v2-review-pin-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>();
    const cliRef = { commands: [] as { name: string }[] };
    const spawned: ReviewSeatSpawnRequest[] = [];
    const skillRequests: string[][] = [];
    const threads: ReviewThreadPort = {
      spawnSeat: async (req) => {
        spawned.push(req);
        return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
      },
      send: async () => undefined,
      get: async (threadId) => ({ threadId, status: "running", output: null }),
      stop: async () => undefined,
    };
    const runtime = createWorkflowServerRuntime({
      bb: makeFakeBb(db, dataDir, tools, cliRef) as never,
      db,
      dataDir,
      host: makeHostPort(dataDir),
      threads,
      skills: {
        resolveSkills: async (req) => {
          skillRequests.push([...req.names]);
          return req.names.map((name) => ({ name, path: `/skills/${name}/SKILL.md`, body: `body of ${name}` }));
        },
      },
      startupReconcileDelayMs: 0,
    });
    const agent = agentCallerContext({ threadId: "thr_parent01" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "review plan", playbookId: "poteto-engineering",
        projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      await runtime.executeAction("session.advance", { sessionId, phaseId: "blind_review" }, agent);

      // 1. Phase preset seats/profile/skills apply automatically to wh_review.
      const phaseRound = await runtime.executeAction("review.start", { sessionId }, agent) as {
        round: { id: string; repoPath: string; readonlyDigest: string; profileId: string };
      };
      assert.equal(phaseRound.round.repoPath, repo);
      assert.equal(phaseRound.round.profileId, "reviewer_strong");
      assert.match(phaseRound.round.readonlyDigest, /^[0-9a-f]{64}$/u);
      const presetSeats = spawned.filter((seat) => seat.roundId === phaseRound.round.id);
      assert.deepEqual(presetSeats.map((seat) => seat.seatKey), ["blast-radius", "simplicity"]);
      assert.ok(presetSeats[0]?.prompt.includes("body of ce-code-review"));
      assert.ok(skillRequests.some((names) => names.includes("ce-code-review")));
      for (const seat of presetSeats) {
        const submitted = JSON.parse(await tools.get("wh_submit_review")!.execute({
          roundId: phaseRound.round.id, seatKey: seat.seatKey, fence: 1,
          output: { verdict: "pass", summary: "clean plan", findings: [], closures: [] },
        }, { threadId: `thr_${seat.seatKey}_f1` })) as { accepted: boolean };
        assert.equal(submitted.accepted, true);
      }
      const settled = await runtime.executeAction("review.status", { sessionId, roundId: phaseRound.round.id }, agent) as {
        latest: { status: string; summary: string | null };
      };
      assert.equal(settled.latest.status, "passed");

      // 2. Concurrent commit with identical file bytes does not trip READONLY_VIOLATION.
      writeFileSync(path.join(repo, "src.txt"), "edited before review\n");
      const commitRound = await runtime.executeAction("review.start", {
        sessionId, repoPath: repo, seats: ["commit-ok"], heterogeneity: "none",
      }, agent) as { round: { id: string } };
      execFileSync("git", ["add", "src.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "concurrent commit"], { cwd: repo });
      const commitSubmit = JSON.parse(await tools.get("wh_submit_review")!.execute({
        roundId: commitRound.round.id, seatKey: "commit-ok", fence: 1,
        output: { verdict: "pass", summary: "ok after commit", findings: [], closures: [] },
      }, { threadId: "thr_commit-ok_f1" })) as { accepted: boolean };
      assert.equal(commitSubmit.accepted, true);

      // 3. Explicit repoPath pins the round to the review checkout and carries reasoningLevel.
      writeFileSync(path.join(repo, "draft.md"), "v1\n");
      const pinnedRound = await runtime.executeAction("review.start", {
        sessionId, repoPath: reviewRepo, seats: ["wt"], model: "custom/model",
        providerId: "pi", reasoningLevel: "max", heterogeneity: "none",
      }, agent) as { round: { id: string; repoPath: string } };
      assert.equal(pinnedRound.round.repoPath, reviewRepo);
      const pinnedSeat = spawned.find((seat) => seat.roundId === pinnedRound.round.id);
      assert.equal(pinnedSeat?.repoPath, reviewRepo);
      assert.equal(pinnedSeat?.reasoningLevel, "max");
      assert.equal(pinnedSeat?.model, "custom/model");
      assert.ok(pinnedSeat?.prompt.includes(`repo: ${reviewRepo}`));
      writeFileSync(path.join(repo, "draft.md"), "external main-checkout edit\n");
      const pinnedSubmit = JSON.parse(await tools.get("wh_submit_review")!.execute({
        roundId: pinnedRound.round.id, seatKey: "wt", fence: 1,
        output: { verdict: "pass", summary: "review checkout clean", findings: [], closures: [] },
      }, { threadId: "thr_wt_f1" })) as { accepted: boolean };
      assert.equal(pinnedSubmit.accepted, true);

      // 4. A real content edit in the pinned review checkout still rejects the seat.
      const violateRound = await runtime.executeAction("review.start", {
        sessionId, repoPath: reviewRepo, seats: ["violate"], heterogeneity: "none",
      }, agent) as { round: { id: string } };
      writeFileSync(path.join(reviewRepo, "src.txt"), "mutated by reviewer\n");
      const violated = JSON.parse(await tools.get("wh_submit_review")!.execute({
        roundId: violateRound.round.id, seatKey: "violate", fence: 1,
        output: { verdict: "pass", summary: "trying to submit", findings: [], closures: [] },
      }, { threadId: "thr_violate_f1" })) as { accepted: boolean; error: string };
      assert.equal(violated.accepted, false);
      assert.equal(violated.error, "READONLY_VIOLATION");

      // 5. diffBaseRef=head means current HEAD -> working tree, not session start base.
      const headRound = await runtime.executeAction("review.start", {
        sessionId, repoPath: repo, seats: ["head-diff"], heterogeneity: "none", diffBaseRef: "HEAD",
      }, agent) as { round: { id: string } };
      const headSeat = spawned.find((seat) => seat.roundId === headRound.round.id);
      const diffStart = headSeat?.prompt.indexOf("# Diff") ?? -1;
      const diffEnd = headSeat?.prompt.indexOf("# Open Findings") ?? -1;
      const diffBlock = headSeat?.prompt.slice(diffStart, diffEnd) ?? "";
      assert.ok(!diffBlock.includes("concurrent commit") && !diffBlock.includes("src.txt"));
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});
