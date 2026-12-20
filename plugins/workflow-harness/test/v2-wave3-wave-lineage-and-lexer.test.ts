import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import { lexSourceForAudit } from "../host/gates/code-lexer.ts";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import { hostJobCancel, hostJobPoll, hostJobStart } from "../host/gates/host-job-manager.ts";
import { createCheckpoint, localCommitOnly, rollbackCheckpoint } from "../host/git/commit-checkpoint.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff, readTreeDiff } from "../host/git/read-diff.ts";
import { extractSymbolAnchors } from "../host/git/symbol-anchor.ts";
import { executeOpenSpecOp } from "../host/openspec/index.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { cleanupWorktree, createWorktree, deleteWorktreeBranch, prepareNativeWorktree } from "../host/worktree/lifecycle.ts";
import { cleanupReviewSnapshot, createReviewSnapshot, pruneReviewSnapshots } from "../host/worktree/review-snapshot.ts";
import { mergeWorktree } from "../host/worktree/seed-and-merge.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { agentCallerContext } from "../server/action-router.ts";
import type { ReviewThreadPort, WorkflowHostPort } from "../server/ports.ts";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}
function makeRepo(files: Record<string, string>): string {
  const repo = tempDir("wh-wave3-repo-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Sample Dev");
  git(repo, "config", "user.email", "dev@example.invalid");
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(repo, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  return repo;
}
function writeRepoFile(repo: string, relative: string, content: string): void {
  const absolute = path.join(repo, relative);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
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
    mergeWorktree: (input) => mergeWorktree(input),
    cleanupWorktree: (input) => cleanupWorktree(input, { hostDataDir: dataDir }),
    prepareNativeWorktree: (input) => prepareNativeWorktree(input),
    deleteWorktreeBranch: (input) => deleteWorktreeBranch(input),
    createReviewSnapshot: (input) => createReviewSnapshot(input, { hostDataDir: dataDir }),
    cleanupReviewSnapshot: (input) => cleanupReviewSnapshot(input, { hostDataDir: dataDir }),
    pruneReviewSnapshots: (input) => pruneReviewSnapshots(input, { hostDataDir: dataDir }),
    readTreeDiff: (input) => readTreeDiff(input),
    extractSymbolAnchors: (input) => extractSymbolAnchors(input),
    evaluateAntiGoodhart: (input) => evaluateAntiGoodhart({ ...input, hostDataDir: dataDir }),
    detectProjectGates: async (input) => detectProjectGates(input),
    hostJobStart: async (input) => hostJobStart(input, { hostDataDir: dataDir }),
    hostJobPoll: async (input) => hostJobPoll(input),
    hostJobCancel: async (input) => hostJobCancel(input),
    openspecOp: async (input) => executeOpenSpecOp(input, { hostDataDir: dataDir }),
    readRepoPresets: async (input) => readRepoPresets(input),
    writeRepoPreset: async (input) => writeRepoPreset(input),
    deleteRepoPreset: async (input) => deleteRepoPreset(input),
  };
}

type ToolDef = { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> };
interface FakeSdk {
  readonly threads?: Record<string, unknown>;
  readonly environments?: Record<string, unknown>;
}
function makeFakeBb(db: DatabaseSync, dataDir: string, tools: Map<string, ToolDef>, sdk: FakeSdk = {}) {
  return {
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    storage: {
      database: () => db,
      migrate: (target: DatabaseSync, statements: string[]) => { for (const sql of statements) target.exec(sql); },
      experimental_directory: () => dataDir,
    },
    realtime: { publish: () => undefined },
    background: { schedule: () => undefined },
    agents: {
      configure: () => undefined,
      registerTool: (def: { name: string; execute: ToolDef["execute"] }) => { tools.set(def.name, def); },
    },
    rpc: { register: () => undefined },
    cli: { register: () => undefined },
    events: { on: () => undefined },
    ui: { registerMentionProvider: () => undefined },
    onDispose: () => undefined,
    sdk: {
      projects: { list: async () => [], get: async () => ({ sources: [] }) },
      hosts: { list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }] },
      environments: sdk.environments ?? { list: async () => [], get: async () => undefined },
      threads: sdk.threads ?? {},
    },
  };
}
function makeThreads(): ReviewThreadPort {
  return {
    spawnSeat: async (req) => ({ threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model }),
    send: async () => undefined,
    get: async (threadId) => ({ threadId, status: "running", output: null }),
    stop: async () => undefined,
  };
}
function makeRuntime(input: { readonly dataDir: string; readonly sdk?: FakeSdk; readonly threads?: ReviewThreadPort }) {
  const db = new DatabaseSync(":memory:");
  const tools = new Map<string, ToolDef>();
  const bb = makeFakeBb(db, input.dataDir, tools, input.sdk ?? {});
  const runtime = createWorkflowServerRuntime({
    bb: bb as never,
    db,
    dataDir: input.dataDir,
    host: makeHostPort(input.dataDir),
    threads: input.threads ?? makeThreads(),
    skills: { resolveSkills: async () => [] },
    startupReconcileDelayMs: 0,
  });
  return { runtime, db, tools, bb };
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("Wave 3 · Pillar 5 wave lineage, concise budget, and safe session.rebind", () => {
  it("auto-links ancestors, aggregates descendants, filters clean archived lanes, and keeps concise output <= 1500 chars", async () => {
    const repo = makeRepo({ "src/app.ts": "export const app = 1;\n" });
    const dataDir = tempDir("wh-wave3-lineage-");
    const archivedThreads = new Set(["thr_desc_active_arch", "thr_desc_blocked_arch", "thr_desc_clean_arch"]);
    const ancestorMap: Record<string, string[]> = { thr_child_auto: ["thr_parent_auto", "thr_grand"] };
    const descendantIds = [
      "thr_desc_active", "thr_desc_active_arch", "thr_desc_blocked_arch", "thr_desc_clean_arch",
      "thr_desc_extra_1", "thr_desc_extra_2", "thr_desc_extra_3",
      "thr_desc_extra_4", "thr_desc_extra_5", "thr_desc_extra_6",
    ];
    const sdk: FakeSdk = {
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          projectId: "proj_sample0001", deletedAt: null,
          archivedAt: archivedThreads.has(threadId) ? 1_000 : null,
        }),
        experimental_listAncestors: async ({ threadIds }: { threadIds: readonly string[] }) => ({
          threads: threadIds.map((threadId) => ({ threadId, ancestorIds: ancestorMap[threadId] ?? [] })),
        }),
        experimental_listDescendants: async ({ threadIds }: { threadIds: readonly string[] }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            descendantIds: threadId === "thr_root" ? descendantIds : [],
          })),
        }),
        list: async ({ threadIds }: { threadIds?: readonly string[] }) => (threadIds ?? []).map((id) => ({
          id, archivedAt: archivedThreads.has(id) ? 1_000 : null,
        })),
      },
    };
    const { runtime, db, tools } = makeRuntime({ dataDir, sdk });
    const agent = agentCallerContext({ threadId: "thr_root", projectId: "proj_sample0001" });
    try {
      const root = await runtime.executeAction("session.start", {
        task: "root wave", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_root",
      }, agent) as { session: { sessionId: string } };
      const rootId = root.session.sessionId;
      const started = new Map<string, string>();
      for (const threadId of descendantIds) {
        const res = await runtime.executeAction("session.start", {
          task: `lane ${threadId}`, projectId: "proj_sample0001", repoPath: repo, threadId,
          waveLabel: threadId.replace("thr_desc_", ""),
        }, agentCallerContext({ threadId, projectId: "proj_sample0001" })) as { session: { sessionId: string } };
        started.set(threadId, res.session.sessionId);
      }
      // One explicit parent link also exercises listChildSessionsByParent.
      const explicitChild = await runtime.executeAction("session.start", {
        task: "explicit child", projectId: "proj_sample0001", repoPath: repo,
        threadId: "thr_explicit_child", parentSessionId: rootId, waveLabel: "explicit",
      }, agentCallerContext({ threadId: "thr_explicit_child", projectId: "proj_sample0001" })) as { session: { sessionId: string } };

      const blockedId = started.get("thr_desc_blocked_arch")!;
      runtime.store.putSession({ ...runtime.store.getSession(blockedId)!, status: "completed", updatedAt: 2_000 });
      runtime.store.putFinding(blockedId, {
        findingKey: "tests/blocker.test.ts:1-p0", chainKey: "blocker-p0", severity: "P0", status: "open",
        title: "blocking defect", detail: "must stay visible", file: "tests/blocker.test.ts", line: 1,
        proof: null, raisedBy: ["seat"], disputeCount: 0, closedBy: null, updatedAt: 2_000,
      });
      const cleanId = started.get("thr_desc_clean_arch")!;
      runtime.store.putSession({ ...runtime.store.getSession(cleanId)!, status: "completed", updatedAt: 2_000 });

      // Ancestor auto-link: child session inherits nearest active ancestor session.
      const parentAuto = await runtime.executeAction("session.start", {
        task: "auto parent", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent_auto",
      }, agentCallerContext({ threadId: "thr_parent_auto", projectId: "proj_sample0001" })) as { session: { sessionId: string } };
      const childAuto = await runtime.executeAction("session.start", {
        task: "auto child", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_child_auto",
      }, agentCallerContext({ threadId: "thr_child_auto", projectId: "proj_sample0001" })) as { session: { sessionId: string } };
      assert.equal(runtime.store.getSessionLineage(childAuto.session.sessionId)?.parentSessionId, parentAuto.session.sessionId);

      runtime.store.putCommit({
        id: "cmt_root", sessionId: rootId, sha: "abcdef1", message: "feat: root commit",
        paths: ["src/app.ts"], gateLedgerId: null, createdAt: 2_000,
      });
      const detail = await runtime.executeAction("session.status", { sessionId: rootId }, agent) as {
        waveLanes?: { sessionId: string; originThreadId: string | null; openBlockingCount: number; auditStatus: string }[];
      };
      const lanes = detail.waveLanes ?? [];
      assert.ok(lanes.length >= 8, `expected >=8 lanes, got ${lanes.length}`);
      assert.ok(lanes.some((lane) => lane.sessionId === explicitChild.session.sessionId));
      assert.ok(lanes.some((lane) => lane.sessionId === started.get("thr_desc_active_arch")));
      const blockedLane = lanes.find((lane) => lane.sessionId === blockedId);
      assert.ok(blockedLane);
      assert.equal(blockedLane.openBlockingCount, 1);
      assert.equal(blockedLane.auditStatus, "open_blocking_findings");
      assert.ok(!lanes.some((lane) => lane.sessionId === cleanId), "clean archived lane must be hidden");
      assert.ok(!lanes.some((lane) => lane.sessionId === rootId), "root session is not its own child lane");

      const withoutDescendants = await runtime.executeAction("session.status", {
        sessionId: rootId, includeDescendants: false,
      }, agent) as { waveLanes?: unknown };
      assert.equal(withoutDescendants.waveLanes, undefined);

      const concise = await tools.get("wh_session")!.execute(
        { action: "status", sessionId: rootId },
        { threadId: "thr_root", projectId: "proj_sample0001" },
      );
      assert.ok(concise.length <= 1_500, `concise status too long: ${concise.length}`);
      assert.ok(concise.includes("latest_commit:"));
      assert.ok(concise.includes("next:"));
      assert.ok(concise.includes("wave_lanes["));
      assert.ok(concise.includes("... (+") && concise.includes('format="detailed"'));
      const laneRows = concise.split("\n").filter((line) => line.startsWith("  ses_"));
      assert.ok(laneRows.length <= 4, `expected <=4 lane rows, got ${laneRows.length}`);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("rebinds origin_thread_id safely and rejects seats, archived/deleted, cross-project, and missing threads", async () => {
    const repo = makeRepo({ "src/app.ts": "export const app = 1;\n" });
    const dataDir = tempDir("wh-wave3-rebind-");
    const threadRecords: Record<string, { projectId: string; deletedAt: number | null; archivedAt: number | null }> = {
      thr_origin: { projectId: "proj_sample0001", deletedAt: null, archivedAt: null },
      thr_target_ok: { projectId: "proj_sample0001", deletedAt: null, archivedAt: null },
      thr_target_caller: { projectId: "proj_sample0001", deletedAt: null, archivedAt: null },
      thr_target_archived: { projectId: "proj_sample0001", deletedAt: null, archivedAt: 123 },
      thr_target_deleted: { projectId: "proj_sample0001", deletedAt: 123, archivedAt: null },
      thr_target_other: { projectId: "proj_other", deletedAt: null, archivedAt: null },
      thr_seat: { projectId: "proj_sample0001", deletedAt: null, archivedAt: null },
    };
    const sdk: FakeSdk = {
      threads: {
        get: async ({ threadId }: { threadId: string }) => threadRecords[threadId],
      },
    };
    const { runtime, db } = makeRuntime({ dataDir, sdk });
    const agent = agentCallerContext({ threadId: "thr_origin", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "rebind sample", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_origin",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      runtime.store.putReviewSeat({
        id: "seat_rebind", roundId: "rev_rebind", sessionId, seatKey: "alpha", angle: "review",
        fence: 1, status: "running", threadId: "thr_seat", providerId: "pi", model: "m",
        vendorFamily: "pi", degraded: false, verdict: null, error: null, startedAt: 1, finishedAt: null,
      });
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId, targetThreadId: "thr_seat" }, agent),
        /REBIND_FORBIDDEN_SEAT/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId, targetThreadId: "thr_target_archived" }, agent),
        /TARGET_THREAD_INVALID/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId, targetThreadId: "thr_target_deleted" }, agent),
        /TARGET_THREAD_INVALID/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId, targetThreadId: "thr_target_other" }, agent),
        /CROSS_PROJECT_REBIND_FORBIDDEN/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId, targetThreadId: "thr_missing" }, agent),
        /TARGET_THREAD_INVALID/u,
      );
      await assert.rejects(
        () => runtime.executeAction("session.rebind", { sessionId }, agentCallerContext({ projectId: "proj_sample0001" })),
        /MISSING_TARGET_THREAD/u,
      );
      const rebound = await runtime.executeAction("session.rebind", {
        sessionId, targetThreadId: "thr_target_ok",
      }, agent) as {
        session: { originThreadId: string | null }; previousOriginThreadId: string | null; handoffSummary: string;
      };
      assert.equal(rebound.session.originThreadId, "thr_target_ok");
      assert.equal(rebound.previousOriginThreadId, "thr_origin");
      assert.ok(rebound.handoffSummary.includes("rebound"));
      assert.ok(rebound.handoffSummary.includes("audit="));
      assert.equal(runtime.store.getSession(sessionId)?.originThreadId, "thr_target_ok");
      assert.ok(runtime.store.listEvents(sessionId, 50).some((event) =>
        event.eventType === "session_rebound" && event.payload["targetThreadId"] === "thr_target_ok"));

      const viaCaller = await runtime.executeAction("session.rebind", { sessionId },
        agentCallerContext({ threadId: "thr_target_caller", projectId: "proj_sample0001" })) as {
        session: { originThreadId: string | null }; previousOriginThreadId: string | null;
      };
      assert.equal(viaCaller.session.originThreadId, "thr_target_caller");
      assert.equal(viaCaller.previousOriginThreadId, "thr_target_ok");
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});

describe("Wave 3 · Pillar 6 multi-language lexer and Anti-Goodhart wiring", () => {
  it("keeps 1:1 line alignment and blocks spoofed JS/TS/Rust/Go/Python skips while catching real ones", async () => {
    const jsSource = "const s = \"it.skip('fake')\";\n// @ts-ignore\nconst t = `x ${ { a: 1 } }`;\n";
    const lexedJs = lexSourceForAudit(jsSource, "src/a.ts");
    assert.equal(lexedJs.codeLines.length, jsSource.split("\n").length);
    assert.equal(lexedJs.commentLines.length, jsSource.split("\n").length);
    assert.ok(!lexedJs.codeLines.join("\n").includes("it.skip"));
    assert.ok(lexedJs.commentLines[1]?.includes("@ts-ignore"));

    const repo = makeRepo({
      "tests/sample.test.ts": "export {};\n",
      "tests/test_assert_sample.py": "def test_a():\n    assert 1 == 1\n    assert 2 == 2\n    assert 3 == 3\n    assert 4 == 4\n",
    });
    const scan = () => evaluateAntiGoodhart({ repoPath: repo, base: "head", scopeGlobs: [], justifications: [] });

    writeRepoFile(repo, "tests/sample.test.ts", "const fake = \"it.skip('fake')\";\n// it.skip('fake')\nexport {};\n");
    let report = await scan();
    assert.equal(report.violations.some((v) => v.ruleId === "test_skipped"), false);
    writeRepoFile(repo, "tests/sample.test.ts", "it.skip(\"real\", () => {});\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.severity === "P0"));
    writeRepoFile(repo, "tests/sample.test.ts", "const x = a / b; it.skip(\"real\"); const y = c / d;\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.severity === "P0"));
    writeRepoFile(repo, "tests/sample.test.ts", "const t = `x ${ { a: 1 }; it.skip(\"real\") }`;\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.severity === "P0"));

    writeRepoFile(repo, "src/type.ts", "export const s = \"// @ts-ignore\";\n");
    report = await scan();
    assert.equal(report.violations.some((v) => v.ruleId === "type_escape"), false);
    writeRepoFile(repo, "src/type.ts", "// @ts-ignore\nexport const x = 1;\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "type_escape" && v.severity === "P2"));

    writeRepoFile(repo, "tests/rust_sample.rs", "fn foo<'a>(s: &'a str) -> &'a str {\n    s\n}\n#[ignore]\nfn skipped() {}\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.path === "tests/rust_sample.rs"));
    writeRepoFile(repo, "tests/rust_sample.rs", "fn demo() {\n    let s = r#\"#[ignore]\"#;\n    let _ = s;\n}\n");
    report = await scan();
    assert.equal(report.violations.some((v) => v.path === "tests/rust_sample.rs" && v.ruleId === "test_skipped"), false);

    writeRepoFile(repo, "tests/go_sample_test.go", [
      "package sample",
      "func demo() {",
      "  s := `foo\\`",
      "  t.Skip(\"real\")",
      "  _ = s",
      "}",
    ].join("\n"));
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.path === "tests/go_sample_test.go"));

    writeRepoFile(repo, "tests/large.test.ts", `${"// "}${"a".repeat(520_000)}\nit.skip("real");\n`);
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.path === "tests/large.test.ts"));

    writeRepoFile(repo, "tests/py_sample.py", "s = \"\"\"@pytest.mark.skip\"\"\"\n");
    report = await scan();
    assert.equal(report.violations.some((v) => v.ruleId === "test_skipped" && v.path === "tests/py_sample.py"), false);
    writeRepoFile(repo, "tests/py_sample.py", "@pytest.mark.skip\ndef test_x():\n    pass\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "test_skipped" && v.path === "tests/py_sample.py"));

    writeRepoFile(repo, "tests/test_assert_sample.py", "def test_a():\n    assert 1 == 1\n");
    report = await scan();
    assert.ok(report.violations.some((v) => v.ruleId === "assertions_reduced" && v.severity === "P1"));
    writeRepoFile(repo, "tests/test_assert_sample.py", "def test_a():\n    for x in [1, 2, 3, 4]:\n        assert x == x\n");
    report = await scan();
    assert.equal(report.violations.some((v) => v.ruleId === "assertions_reduced"), false);
  });

  it("captures frozen sibling hashes, blocks sibling drift, clears on finish, and honors scope justifications", { timeout: 40_000 }, async () => {
    const repo = makeRepo({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
    });
    const dataDir = tempDir("wh-wave3-frozen-");
    const { runtime, db } = makeRuntime({ dataDir });
    const agent = agentCallerContext({ threadId: "thr_lane", projectId: "proj_sample0001" });
    try {
      await runtime.executeAction("policy.update", {
        scope: "project", projectId: "proj_sample0001",
        project: { gates: { fast: ["node -e 'process.exit(0)'"] } },
      }, agent);
      const startLane = async (task: string, threadId: string, scopeGlobs: string[]) =>
        (await runtime.executeAction("session.start", {
          task, projectId: "proj_sample0001", repoPath: repo, threadId, scopeGlobs,
        }, agentCallerContext({ threadId, projectId: "proj_sample0001" })) as { session: { sessionId: string } }).session.sessionId;
      const sessionA = await startLane("lane a", "thr_lane_a", ["src/a.ts"]);
      const sessionB = await startLane("lane b", "thr_lane_b", ["src/**"]);

      writeRepoFile(repo, "src/a.ts", "export const a = 10;\n");
      await runtime.executeAction("gate.run", { sessionId: sessionA, tier: "fast", waitSec: 15 }, agentCallerContext({ threadId: "thr_lane_a" }));
      const commitA = await runtime.executeAction("workspace.commit", {
        sessionId: sessionA, message: "feat: update a",
      }, agentCallerContext({ threadId: "thr_lane_a" })) as { sha: string };
      assert.ok(commitA.sha.length >= 7);
      assert.ok(runtime.store.listActiveSiblingScopeHashes(repo, sessionB).some((entry) => entry.sessionId === sessionA));

      writeRepoFile(repo, "src/a.ts", "export const a = 999;\n");
      await runtime.executeAction("gate.run", { sessionId: sessionB, tier: "fast", waitSec: 15 }, agentCallerContext({ threadId: "thr_lane_b" }));
      await assert.rejects(
        () => runtime.executeAction("workspace.commit", {
          sessionId: sessionB, message: "feat: clobber sibling",
        }, agentCallerContext({ threadId: "thr_lane_b" })),
        /frozen_sibling_modified/u,
      );

      await runtime.executeAction("session.finish", { sessionId: sessionA, status: "completed" }, agentCallerContext({ threadId: "thr_lane_a" }));
      assert.equal(runtime.store.listActiveSiblingScopeHashes(repo, sessionB).length, 0);
      const commitB = await runtime.executeAction("workspace.commit", {
        sessionId: sessionB, message: "feat: land after sibling finished",
      }, agentCallerContext({ threadId: "thr_lane_b" })) as { sha: string };
      assert.ok(commitB.sha.length >= 7);
      await runtime.executeAction("session.finish", { sessionId: sessionB, status: "completed" }, agentCallerContext({ threadId: "thr_lane_b" }));

      const sessionC = await startLane("lane c", "thr_lane_c", ["src/a.ts"]);
      writeRepoFile(repo, "src/a.ts", "export const a = 77;\n");
      writeRepoFile(repo, "src/b.ts", "export const b = 88;\n");
      await runtime.executeAction("gate.run", { sessionId: sessionC, tier: "fast", waitSec: 15 }, agentCallerContext({ threadId: "thr_lane_c" }));
      await assert.rejects(
        () => runtime.executeAction("workspace.commit", {
          sessionId: sessionC, message: "feat: out of scope",
        }, agentCallerContext({ threadId: "thr_lane_c" })),
        /out_of_scope:src\/b\.ts/u,
      );
      const commitC = await runtime.executeAction("workspace.commit", {
        sessionId: sessionC, message: "feat: justified scope expansion",
        justifications: ["src/b.ts: required shared helper update"],
      }, agentCallerContext({ threadId: "thr_lane_c" })) as { sha: string; warnings?: string[] };
      assert.ok(commitC.sha.length >= 7);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("surfaces P1 assertions_reduced warnings and treats renamed test files as moves, not deletions", { timeout: 30_000 }, async () => {
    const repo = makeRepo({
      "tests/assert.test.ts": [
        "import assert from 'node:assert/strict';",
        "export function testA() {",
        "  assert.equal(1, 1);",
        "  assert.equal(2, 2);",
        "  assert.equal(3, 3);",
        "  assert.equal(4, 4);",
        "}",
      ].join("\n") + "\n",
      "tests/rename_me.test.ts": "export const moved = true;\n",
    });
    const dataDir = tempDir("wh-wave3-warnings-");
    const prompts: string[] = [];
    const threads = makeThreads();
    threads.spawnSeat = async (req) => {
      prompts.push(req.prompt);
      return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
    };
    const { runtime, db } = makeRuntime({ dataDir, threads });
    const agent = agentCallerContext({ threadId: "thr_warn", projectId: "proj_sample0001" });
    try {
      await runtime.executeAction("policy.update", {
        scope: "project", projectId: "proj_sample0001",
        project: { gates: { fast: ["node -e 'process.exit(0)'"] } },
      }, agent);
      const started = await runtime.executeAction("session.start", {
        task: "warnings", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_warn",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      writeRepoFile(repo, "tests/assert.test.ts", [
        "import assert from 'node:assert/strict';",
        "export function testA() {",
        "  assert.equal(1, 1);",
        "}",
      ].join("\n") + "\n");
      await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent);
      const commit = await runtime.executeAction("workspace.commit", {
        sessionId, message: "test: trim assertions",
      }, agent) as { sha: string; warnings?: string[] };
      assert.ok(commit.sha.length >= 7);
      assert.ok((commit.warnings ?? []).some((warning) => warning.includes("assertions_reduced") && warning.includes("tests/assert.test.ts")));
      const event = runtime.store.listEvents(sessionId, 50).find((entry) => entry.eventType === "local_commit_created");
      assert.ok(Array.isArray(event?.payload["warnings"]));
      await runtime.executeAction("review.start", {
        sessionId, seats: ["alpha"], heterogeneity: "none",
      }, agent);
      assert.ok(prompts.some((prompt) =>
        prompt.includes("Recent Anti-Goodhart Commit Warnings") && prompt.includes("assertions_reduced")));

      git(repo, "mv", "tests/rename_me.test.ts", "tests/renamed.test.ts");
      const renamedReport = await evaluateAntiGoodhart({ repoPath: repo, base: "head", scopeGlobs: [], justifications: [] });
      assert.equal(renamedReport.violations.some((v) => v.ruleId === "test_deleted"), false);
      git(repo, "commit", "-qm", "rename test file");
      rmSync(path.join(repo, "tests/renamed.test.ts"));
      const deletedReport = await evaluateAntiGoodhart({ repoPath: repo, base: "head", scopeGlobs: [], justifications: [] });
      assert.ok(deletedReport.violations.some((v) => v.ruleId === "test_deleted" && v.path === "tests/renamed.test.ts"));
      const exemptReport = await evaluateAntiGoodhart({
        repoPath: repo, base: "head", scopeGlobs: [], justifications: [],
        exemptDeletedPaths: ["tests/renamed.test.ts"],
      });
      assert.equal(exemptReport.violations.some((v) => v.ruleId === "test_deleted"), false);
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});
