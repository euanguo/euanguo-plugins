import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync,
  utimesSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import { disposeAllJobs, hostJobCancel, hostJobPoll, hostJobStart } from "../host/gates/host-job-manager.ts";
import {
  createCheckpoint, localCommitOnly, rollbackCheckpoint,
} from "../host/git/commit-checkpoint.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff, readTreeDiff } from "../host/git/read-diff.ts";
import { extractSymbolAnchors } from "../host/git/symbol-anchor.ts";
import { executeOpenSpecOp } from "../host/openspec/index.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import {
  cleanupWorktree, createWorktree, deleteWorktreeBranch, prepareNativeWorktree,
} from "../host/worktree/lifecycle.ts";
import { isInsideBbManagedStorage, reviewSnapshotRoot, worktreeRoot } from "../host/worktree/paths.ts";
import {
  cleanupReviewSnapshot, createReviewSnapshot, pruneReviewSnapshots,
} from "../host/worktree/review-snapshot.ts";
import { mergeWorktree } from "../host/worktree/seed-and-merge.ts";
import { reduceReviewVerdict } from "../kernel/finding-reducer.ts";
import type { FindingState } from "../lib/domain-types.ts";
import { DEFAULT_GLOBAL_POLICY, mergePoliciesMonotonic } from "../lib/policy-schema.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { agentCallerContext } from "../server/action-router.ts";
import type { ReviewSeatSpawnRequest, ReviewThreadPort, WorkflowHostPort, WorkflowSkillPort } from "../server/ports.ts";
import { DEFAULT_SEAT_SPAWN_STAGGER_MS, MIN_CASCADE_WINDOW_MS, planSeatDeadlines } from "../server/review-lifecycle.ts";

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}
function gitOk(cwd: string, ...args: string[]): boolean {
  try { execFileSync("git", args, { cwd, stdio: "ignore" }); return true; } catch { return false; }
}
function sleep(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function waitFor<T>(probe: () => Promise<T> | T, accept: (value: T) => boolean, timeoutMs = 6_000, intervalMs = 20): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await sleep(intervalMs);
  }
}

function makeRepo(appContent = "export function computeValue(input: number): number {\n  return input + 1;\n}\n"): string {
  const parent = tempDir("wh-wave2-parent-");
  const repo = path.join(parent, "acme-app");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Sample Dev");
  git(repo, "config", "user.email", "dev@example.invalid");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "app.ts"), appContent);
  writeFileSync(path.join(repo, "src.txt"), "hello\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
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
  readonly environments?: Record<string, unknown>;
  readonly threads?: Record<string, unknown>;
  readonly subscribe?: (args: { event: string; callback: (event: { id?: string; changes?: readonly string[] }) => void }) => (() => void) | void;
}
interface FakeBbOptions {
  readonly tools: Map<string, ToolDef>;
  readonly schedules: { name: string; cron: string; fn: () => void | Promise<void> }[];
  readonly sdk?: FakeSdk;
}
function makeFakeBb(db: DatabaseSync, dataDir: string, options: FakeBbOptions) {
  return {
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    storage: {
      database: () => db,
      migrate: (target: DatabaseSync, statements: string[]) => { for (const sql of statements) target.exec(sql); },
      experimental_directory: () => dataDir,
    },
    realtime: { publish: () => undefined },
    background: { schedule: (name: string, cron: string, fn: () => void | Promise<void>) => { options.schedules.push({ name, cron, fn }); } },
    agents: {
      configure: () => undefined,
      registerTool: (def: { name: string; execute: ToolDef["execute"] }) => { options.tools.set(def.name, def); },
    },
    rpc: { register: () => undefined },
    cli: { register: () => undefined },
    events: { on: () => undefined },
    ui: { registerMentionProvider: () => undefined },
    onDispose: () => undefined,
    sdk: {
      projects: { list: async () => [], get: async () => ({ sources: [] }) },
      hosts: { list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }] },
      environments: options.sdk?.environments ?? { list: async () => [], get: async () => undefined },
      threads: options.sdk?.threads ?? {},
      ...(options.sdk?.subscribe ? { subscribe: options.sdk.subscribe } : {}),
    },
  };
}

interface ThreadsHarness {
  readonly port: ReviewThreadPort;
  readonly spawned: ReviewSeatSpawnRequest[];
  readonly sent: { threadId: string; prompt: string }[];
  readonly stopped: string[];
}
function makeThreads(hooks: { onStop?: (threadId: string) => void | Promise<void>; onSpawn?: (req: ReviewSeatSpawnRequest) => void | Promise<void> } = {}): ThreadsHarness {
  const spawned: ReviewSeatSpawnRequest[] = [];
  const sent: { threadId: string; prompt: string }[] = [];
  const stopped: string[] = [];
  const port: ReviewThreadPort = {
    spawnSeat: async (req) => {
      // Mirror BB host HTTP 409 contract: unmanaged thread workspaces cannot live inside BB-managed storage.
      if (req.environmentId === "" && isInsideBbManagedStorage(req.repoPath)) {
        throw new Error(`HTTP 409: Folder path is inside bb-managed storage but is not a folder of this project (${req.repoPath})`);
      }
      await hooks.onSpawn?.(req);
      spawned.push(req);
      return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
    },
    send: async (threadId, prompt) => { sent.push({ threadId, prompt }); },
    get: async (threadId) => ({ threadId, status: "running", output: null }),
    stop: async (threadId) => { stopped.push(threadId); await hooks.onStop?.(threadId); },
  };
  return { port, spawned, sent, stopped };
}

function makeRuntime(input: {
  readonly dataDir: string; readonly host: WorkflowHostPort; readonly threads: ReviewThreadPort;
  readonly sdk?: FakeSdk; readonly softTimeoutMsFor?: (minutes: number) => number;
  readonly skills?: WorkflowSkillPort;
  readonly seatSpawnStaggerMs?: number; readonly sleep?: (ms: number) => Promise<void>;
}) {
  const db = new DatabaseSync(":memory:");
  const tools = new Map<string, ToolDef>();
  const schedules: { name: string; cron: string; fn: () => void | Promise<void> }[] = [];
  const bb = makeFakeBb(db, input.dataDir, {
    tools, schedules, ...(input.sdk ? { sdk: input.sdk } : {}),
  });
  const runtime = createWorkflowServerRuntime({
    bb: bb as never, db, dataDir: input.dataDir, host: input.host, threads: input.threads,
    skills: input.skills ?? { resolveSkills: async () => [] },
    startupReconcileDelayMs: 0,
    ...(input.softTimeoutMsFor ? { softTimeoutMsFor: input.softTimeoutMsFor } : {}),
    ...(input.seatSpawnStaggerMs !== undefined ? { seatSpawnStaggerMs: input.seatSpawnStaggerMs } : {}),
    ...(input.sleep ? { sleep: input.sleep } : {}),
  });
  return { runtime, db, tools, schedules, bb };
}

function submitVerdict(
  runtime: ReturnType<typeof makeRuntime>["runtime"],
  roundId: string,
  seatKey: string,
  fence: number,
  output: unknown,
) {
  return runtime.reviews.submitReview({
    callerThreadId: `thr_${seatKey}_f${fence}`, roundId, seatKey, fence, output,
  });
}

afterEach(async () => {
  await disposeAllJobs();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("Wave 2 · Pillar 1 native BB git-worktree environments", () => {
  it("creates via experimental_create hold=user, seeds in place without branch drift, merges with validation, paginates cleanup, and syncs environment events", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const commit1 = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(path.join(repo, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 2;\n}\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "second");
    const commit2 = git(repo, "rev-parse", "HEAD").trim();
    const dataDir = tempDir("wh-wave2-native-data-");
    const poolDir = tempDir("wh-wave2-native-pool-");
    const envs = new Map<string, { id: string; path: string; branchName: string; hostId: string; status: string }>();
    const updates: { environmentId: string; mergeBaseBranch?: string | null }[] = [];
    const archived: string[] = [];
    const threadPages: { id: string; status: string }[][] = [[], []];
    let listCalls = 0;
    let envCounter = 0;
    let mismatchNext = false;
    const createdArgs: unknown[] = [];
    const sdk: FakeSdk = {
      environments: {
        list: async () => [...envs.values()],
        get: async ({ environmentId }: { environmentId: string }) => envs.get(environmentId),
        experimental_create: async (args: { projectId: string; hostId: string }) => {
          createdArgs.push(args);
          envCounter += 1;
          const id = `env_wt_${envCounter}`;
          const branch = mismatchNext ? `wrong-branch-${envCounter}` : `bb-wt-${envCounter}`;
          mismatchNext = false;
          const wtPath = path.join(poolDir, `wt-${envCounter}`);
          git(repo, "worktree", "add", "-q", "-b", branch, wtPath, commit1);
          const env = { id, path: wtPath, branchName: `bb-wt-${envCounter}`, hostId: "host_local", status: "ready" };
          envs.set(id, env);
          return env;
        },
        update: async (args: { environmentId: string; mergeBaseBranch?: string | null }) => { updates.push(args); return envs.get(args.environmentId); },
        delete: async ({ environmentId }: { environmentId: string }) => {
          const env = envs.get(environmentId);
          if (env) {
            git(repo, "worktree", "remove", "--force", env.path);
            git(repo, "worktree", "prune");
            envs.delete(environmentId);
          }
          return { ok: true };
        },
        archiveThreads: async ({ environmentId }: { environmentId: string }) => { archived.push(environmentId); return { ok: true }; },
      },
      threads: {
        list: async ({ offset }: { environmentId: string; archived: boolean; limit: number; offset: number }) => {
          listCalls += 1;
          return threadPages[offset === 0 ? 0 : 1] ?? [];
        },
      },
    };
    const threads = makeThreads();
    const { runtime, db, schedules } = makeRuntime({ dataDir, host: makeHostPort(dataDir), threads: threads.port, sdk });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      assert.ok(schedules.some((entry) => entry.name === "wh-prune-review-snapshots" && entry.cron === "0 4 * * *"));
      const started = await runtime.executeAction("session.start", {
        task: "native env", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;

      // Rollback when prepareNativeWorktree fails (branch mismatch).
      mismatchNext = true;
      await assert.rejects(
        () => runtime.executeAction("workspace.worktree_create", { sessionId, label: "broken" }, agent),
        /WORKTREE_BRANCH_MISMATCH/u,
      );
      assert.equal(envs.size, 0);
      assert.equal(runtime.store.listWorktrees(sessionId).length, 0);

      // Seed dirty tracked + untracked via working_tree_snapshot in a native env.
      writeFileSync(path.join(repo, "src.txt"), "dirty-seed\n");
      writeFileSync(path.join(repo, "untracked.txt"), "new-untracked\n");
      const seeded = await runtime.executeAction("workspace.worktree_create", {
        sessionId, label: "seeded", baseRef: "HEAD", seedMode: "working_tree_snapshot",
      }, agent) as { worktree: { id: string; path: string; branch: string; backing: string; environmentId: string } };
      assert.equal(seeded.worktree.backing, "bb_environment");
      assert.match(seeded.worktree.branch, /^bb-wt-\d+$/u);
      assert.equal(seeded.worktree.branch, git(seeded.worktree.path, "rev-parse", "--abbrev-ref", "HEAD").trim());
      assert.equal(readFileSync(path.join(seeded.worktree.path, "src.txt"), "utf8"), "dirty-seed\n");
      assert.equal(readFileSync(path.join(seeded.worktree.path, "untracked.txt"), "utf8"), "new-untracked\n");
      assert.equal(readFileSync(path.join(repo, "src.txt"), "utf8"), "dirty-seed\n");
      assert.equal(git(seeded.worktree.path, "rev-parse", "HEAD").trim(), commit2);
      assert.equal(git(repo, "branch", "--list", "wh/*").trim(), "");
      assert.equal(updates.some((u) => u.environmentId === seeded.worktree.environmentId && u.mergeBaseBranch === "main"), true);
      const cleanedSeed = await runtime.executeAction("workspace.worktree_cleanup", { sessionId, worktreeId: seeded.worktree.id }, agent) as { cleaned: boolean; branchDeleted: boolean };
      assert.equal(cleanedSeed.cleaned, true);
      assert.equal(cleanedSeed.branchDeleted, true);
      git(repo, "checkout", "--", "src.txt");
      rmSync(path.join(repo, "untracked.txt"), { force: true });

      // Reset --hard onto baseRef keeps BB branch and leaves zero dangling wh/* branch.
      const native = await runtime.executeAction("workspace.worktree_create", {
        sessionId, label: "slice-a", baseRef: "HEAD", seedMode: "head",
      }, agent) as { worktree: { id: string; path: string; branch: string; environmentId: string } };
      assert.equal(createdArgs.some((arg) => (arg as { hold?: string }).hold === "user"
        && (arg as { provider?: { id?: string; inputs?: { branch?: { kind?: string } } } }).provider?.id === "git-worktree"
        && (arg as { provider?: { inputs?: { branch?: { kind?: string } } } }).provider?.inputs?.branch?.kind === "default"), true);
      assert.equal(git(native.worktree.path, "rev-parse", "HEAD").trim(), commit2);
      assert.equal(git(native.worktree.path, "rev-parse", "--abbrev-ref", "HEAD").trim(), native.worktree.branch);
      assert.equal(git(repo, "branch", "--list", "wh/*").trim(), "");

      // Merge validation: unregistered worktree and expectedBranch mismatch are rejected.
      const stray = tempDir("wh-wave2-stray-");
      await assert.rejects(
        () => mergeWorktree({ repoPath: repo, worktreePath: stray, selectionKey: "s", strategy: "fail_fast", message: "x" }),
        /WORKTREE_NOT_REGISTERED/u,
      );
      await assert.rejects(
        () => mergeWorktree({
          repoPath: repo, worktreePath: native.worktree.path, selectionKey: "s", strategy: "fail_fast",
          message: "x", backing: "bb_environment", expectedBranch: "wrong-branch",
        }),
        /WORKTREE_BRANCH_MISMATCH/u,
      );
      writeFileSync(path.join(native.worktree.path, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 99;\n}\n");
      await localCommitOnly({ repoPath: native.worktree.path, runId: sessionId, message: "feat: native slice edit" });
      const merged = await runtime.executeAction("workspace.worktree_merge", { sessionId, worktreeId: native.worktree.id }, agent) as { merged: boolean };
      assert.equal(merged.merged, true);
      assert.match(readFileSync(path.join(repo, "src", "app.ts"), "utf8"), /input \+ 99/u);

      // Paginated thread blocking + archiveThreads + environment/branch deletion.
      threadPages[0] = Array.from({ length: 100 }, (_, index) => ({ id: `thr_idle_${index}`, status: "idle" }));
      threadPages[1] = [{ id: "thr_active_101", status: "active" }];
      await assert.rejects(
        () => runtime.executeAction("workspace.worktree_cleanup", { sessionId, worktreeId: native.worktree.id }, agent),
        (error: Error) => error.message.includes("WORKTREE_HAS_ACTIVE_THREADS") && error.message.includes("thr_active_101"),
      );
      threadPages[1] = [{ id: "thr_idle_101", status: "idle" }];
      await assert.rejects(
        () => runtime.executeAction("workspace.worktree_cleanup", { sessionId, worktreeId: native.worktree.id }, agent),
        /WORKTREE_HAS_UNARCHIVED_THREADS/u,
      );
      const cleaned = await runtime.executeAction("workspace.worktree_cleanup", {
        sessionId, worktreeId: native.worktree.id, archiveThreads: true,
      }, agent) as { cleaned: boolean; branchDeleted: boolean };
      assert.equal(cleaned.cleaned, true);
      assert.equal(cleaned.branchDeleted, true);
      assert.ok(listCalls >= 4);
      assert.deepEqual(archived, [native.worktree.environmentId]);
      assert.equal(envs.has(native.worktree.environmentId), false);
      assert.equal(git(repo, "branch", "--list", native.worktree.branch).trim(), "");
      assert.equal(runtime.store.getReviewRound("nope"), null);
      assert.equal(runtime.store.listWorktrees(sessionId).find((w) => w.id === native.worktree.id)?.state, "cleaned");

      // Bidirectional sync: environment-deleted and status-changed -> destroyed converge to cleaned.
      const envSync: { subscriber: ((event: { id?: string; changes?: readonly string[] }) => void) | null } = { subscriber: null };
      const syncThreads = makeThreads();
      const dataDir2 = tempDir("wh-wave2-sync-data-");
      const poolDir2 = tempDir("wh-wave2-sync-pool-");
      const envs2 = new Map<string, { id: string; path: string; branchName: string; hostId: string; status: string }>();
      let counter2 = 0;
      const sdk2: FakeSdk = {
        environments: {
          list: async () => [...envs2.values()],
          get: async ({ environmentId }: { environmentId: string }) => envs2.get(environmentId),
          experimental_create: async () => {
            counter2 += 1;
            const id = `env_sync_${counter2}`;
            const branch = `bb-sync-${counter2}`;
            const wtPath = path.join(poolDir2, `wt-${counter2}`);
            git(repo, "worktree", "add", "-q", "-b", branch, wtPath, "HEAD");
            const env = { id, path: wtPath, branchName: branch, hostId: "host_local", status: "ready" };
            envs2.set(id, env);
            return env;
          },
          update: async () => ({ ok: true }),
          delete: async ({ environmentId }: { environmentId: string }) => {
            const env = envs2.get(environmentId);
            if (env) { git(repo, "worktree", "remove", "--force", env.path); envs2.delete(environmentId); }
            return { ok: true };
          },
        },
        subscribe: (args) => {
          if (args.event === "environment:changed") envSync.subscriber = args.callback;
          return () => { envSync.subscriber = null; };
        },
      };
      const sync = makeRuntime({ dataDir: dataDir2, host: makeHostPort(dataDir2), threads: syncThreads.port, sdk: sdk2 });
      try {
        const start2 = await sync.runtime.executeAction("session.start", {
          task: "sync env", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent02",
        }, agent) as { session: { sessionId: string } };
        const ses2 = start2.session.sessionId;
        const wt1 = await sync.runtime.executeAction("workspace.worktree_create", { sessionId: ses2, label: "one" }, agent) as { worktree: { id: string; environmentId: string } };
        assert.ok(envSync.subscriber);
        envSync.subscriber({ id: wt1.worktree.environmentId, changes: ["environment-deleted"] });
        await waitFor(() => sync.runtime.store.listWorktrees(ses2).find((w) => w.id === wt1.worktree.id)?.state, (state) => state === "cleaned");
        assert.ok(sync.runtime.store.listEvents(ses2).some((event) => event.eventType === "worktree_external_cleaned"));
        const wt2 = await sync.runtime.executeAction("workspace.worktree_create", { sessionId: ses2, label: "two" }, agent) as { worktree: { id: string; environmentId: string } };
        const env2 = envs2.get(wt2.worktree.environmentId)!;
        env2.status = "destroyed";
        envSync.subscriber({ id: wt2.worktree.environmentId, changes: ["status-changed"] });
        await waitFor(() => sync.runtime.store.listWorktrees(ses2).find((w) => w.id === wt2.worktree.id)?.state, (state) => state === "cleaned");
      } finally {
        sync.runtime.dispose();
        sync.db.close();
      }
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});

describe("Wave 2 · Pillar 4 snapshot isolation, timeouts, queue, incremental diff, and symbolAnchor", () => {
  it("isolates blind review from main-tree edits, fails closed on snapshot tamper or missing .git, keeps symlinks safe, preserves binary dirty files, and cleans snapshots/refs", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const dataDir = tempDir("wh-wave2-snap-data-");
    const threads = makeThreads();
    const { runtime, db } = makeRuntime({ dataDir, host: makeHostPort(dataDir), threads: threads.port });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "snapshot review", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      writeFileSync(path.join(repo, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 5;\n}\n");

      const r1 = await runtime.executeAction("review.start", { sessionId, seats: ["snap-a"], heterogeneity: "none" }, agent) as {
        round: { id: string; isolationMode: string; snapshotPath: string; repoPath: string };
      };
      assert.equal(r1.round.isolationMode, "snapshot");
      assert.equal(r1.round.repoPath, repo);
      assert.ok(r1.round.snapshotPath.includes("review-snapshots"));
      const seat1 = threads.spawned.find((s) => s.roundId === r1.round.id)!;
      assert.equal(seat1.repoPath, r1.round.snapshotPath);
      assert.ok(seat1.prompt.includes("ISOLATED READ-ONLY SNAPSHOT"));
      writeFileSync(path.join(repo, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 6;\n}\n");
      const ok1 = await submitVerdict(runtime, r1.round.id, "snap-a", 1, { verdict: "pass", summary: "clean", findings: [], closures: [] });
      assert.equal(ok1.accepted, true);
      assert.equal(existsSync(r1.round.snapshotPath), false);
      assert.equal(gitOk(repo, "show-ref", "--verify", `refs/wh-review/${sessionId}/${r1.round.id}`), true);

      const r2 = await runtime.executeAction("review.start", { sessionId, seats: ["snap-b"], heterogeneity: "none" }, agent) as {
        round: { id: string; snapshotPath: string };
      };
      const snapshotFile = path.join(r2.round.snapshotPath, "src", "app.ts");
      chmodSync(snapshotFile, 0o644);
      writeFileSync(snapshotFile, "tampered inside snapshot\n");
      const bad2 = await submitVerdict(runtime, r2.round.id, "snap-b", 1, { verdict: "pass", summary: "ok", findings: [], closures: [] });
      assert.equal(bad2.accepted, false);
      assert.equal(bad2.error, "READONLY_VIOLATION");
      assert.match(readFileSync(path.join(repo, "src", "app.ts"), "utf8"), /input \+ 6/u);
      assert.equal(existsSync(r2.round.snapshotPath), false);

      const r3 = await runtime.executeAction("review.start", { sessionId, seats: ["snap-c"], heterogeneity: "none" }, agent) as {
        round: { id: string; snapshotPath: string };
      };
      rmSync(path.join(r3.round.snapshotPath, ".git"), { force: true });
      const bad3 = await submitVerdict(runtime, r3.round.id, "snap-c", 1, { verdict: "pass", summary: "ok", findings: [], closures: [] });
      assert.equal(bad3.accepted, false);
      assert.equal(bad3.error, "READONLY_VIOLATION");

      const r4 = await runtime.executeAction("review.start", { sessionId, seats: ["cancel-seat"], heterogeneity: "none" }, agent) as {
        round: { id: string; snapshotPath: string };
      };
      await runtime.executeAction("review.cancel", { sessionId, roundId: r4.round.id, reason: "abort snapshot" }, agent);
      assert.equal(existsSync(r4.round.snapshotPath), false);

      // Session finish removes review refs.
      await runtime.executeAction("session.finish", { sessionId, status: "completed" }, agent);
      assert.equal(gitOk(repo, "show-ref", "--verify", `refs/wh-review/${sessionId}/${r1.round.id}`), false);

      // Direct host snapshot: binary dirty fallback, symlink outside not chmodded, exec-bit preservation, prune.
      mkdirSync(path.join(repo, "scripts"), { recursive: true });
      const trackedExec = path.join(repo, "scripts", "run-tool.sh");
      writeFileSync(trackedExec, "#!/bin/sh\necho ok\n");
      chmodSync(trackedExec, 0o755);
      writeFileSync(path.join(repo, "bin.dat"), Buffer.from([0, 1, 2, 3]));
      git(repo, "add", "bin.dat", "scripts/run-tool.sh");
      git(repo, "commit", "-qm", "binary file and executable script");
      writeFileSync(path.join(repo, "bin.dat"), Buffer.from([0, 255, 254, 3, 4]));
      const untrackedExec = path.join(repo, "scripts", "untracked-tool.sh");
      writeFileSync(untrackedExec, "#!/bin/sh\necho u\n");
      chmodSync(untrackedExec, 0o755);
      const outsideDir = tempDir("wh-wave2-outside-");
      const outsideFile = path.join(outsideDir, "secret.txt");
      writeFileSync(outsideFile, "outside\n");
      chmodSync(outsideFile, 0o600);
      symlinkSync(outsideFile, path.join(repo, "escape-link.txt"));
      writeFileSync(path.join(repo, "huge-untracked.txt"), "x".repeat(128));
      const snap = await createReviewSnapshot({
        repoPath: repo, roundId: "rev_direct", sessionId: "ses_sample0001", maxUntrackedFileBytes: 64,
      }, { hostDataDir: dataDir });
      assert.equal(snap.skippedUntrackedCount, 2);
      assert.deepEqual(readFileSync(path.join(snap.snapshotPath, "bin.dat")), Buffer.from([0, 255, 254, 3, 4]));
      assert.equal(existsSync(path.join(snap.snapshotPath, "escape-link.txt")), false);
      assert.equal(statSync(outsideFile).mode & 0o777, 0o600);
      assert.equal(statSync(path.join(snap.snapshotPath, "src.txt")).mode & 0o777, 0o444);
      assert.equal(statSync(path.join(snap.snapshotPath, "scripts", "run-tool.sh")).mode & 0o777, 0o555);
      assert.equal(statSync(path.join(snap.snapshotPath, "scripts", "untracked-tool.sh")).mode & 0o777, 0o555);
      assert.equal(git(snap.snapshotPath, "diff", "--summary").trim(), "");
      assert.match(snap.snapshotTreeSha, /^[0-9a-f]{40}$/u);
      assert.equal((await cleanupReviewSnapshot({ repoPath: repo, snapshotPath: snap.snapshotPath }, { hostDataDir: dataDir })).cleaned, true);

      const oldSnap = await createReviewSnapshot({ repoPath: repo, roundId: "rev_old" }, { hostDataDir: dataDir });
      const activeSnap = await createReviewSnapshot({ repoPath: repo, roundId: "rev_active" }, { hostDataDir: dataDir });
      const oldTime = new Date(Date.now() - 48 * 3600 * 1000);
      utimesSync(oldSnap.snapshotPath, oldTime, oldTime);
      utimesSync(activeSnap.snapshotPath, oldTime, oldTime);
      const pruned = await pruneReviewSnapshots({ maxAgeMs: 24 * 3600 * 1000, activeRoundIds: ["rev_active"] }, { hostDataDir: dataDir });
      assert.equal(pruned.prunedCount, 1);
      assert.equal(existsSync(oldSnap.snapshotPath), false);
      assert.equal(existsSync(activeSnap.snapshotPath), true);
      await cleanupReviewSnapshot({ repoPath: repo, snapshotPath: activeSnap.snapshotPath }, { hostDataDir: dataDir });
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("nudges once on soft timeout, cascades hard timeout with original instructions and fresh deadlines, stops outside the lock, dedupes simultaneous failures, and rearms persisted deadlines", { timeout: 30_000 }, async () => {
    const now = 1_000_000;
    const oneMin = planSeatDeadlines({ now, maxActiveDurationMin: 1, roundHardCapAt: now + 60_000 });
    assert.equal(oneMin.softTimeoutMin, null);
    assert.equal(oneMin.softDeadlineAt, null);
    assert.equal(oneMin.hardTimeoutMin, 1);
    const clamped = planSeatDeadlines({ now, maxActiveDurationMin: 2, requestedSoftMin: 5, requestedHardMin: 5, roundHardCapAt: now + 120_000 });
    assert.equal(clamped.softTimeoutMin, 1);
    assert.equal(clamped.hardTimeoutMin, 2);
    assert.ok((clamped.softDeadlineAt ?? 0) < clamped.hardDeadlineAt);
    const capped = planSeatDeadlines({ now, maxActiveDurationMin: 240, requestedSoftMin: 12, requestedHardMin: 13, roundHardCapAt: now + 120_000 });
    assert.ok(capped.hardDeadlineAt <= now + 120_000);
    assert.ok((capped.softDeadlineAt ?? 0) < capped.hardDeadlineAt);
    assert.ok(MIN_CASCADE_WINDOW_MS === 120_000);

    const repo = makeRepo();
    const dataDir = tempDir("wh-wave2-timeout-data-");
    const stopSnapshots: { threadId: string; oldStatus: string | undefined; newSeatExists: boolean }[] = [];
    const threads = makeThreads({
      onStop: (threadId) => {
        const round = runtime.store.getReviewRound(activeRoundId) ?? runtime.store.listReviewRounds(sessionId)[0];
        stopSnapshots.push({
          threadId,
          oldStatus: round?.seats.find((s) => s.threadId === threadId)?.status,
          newSeatExists: Boolean(round?.seats.some((s) => s.seatKey === "alpha" && s.fence === 2 && s.status === "running")),
        });
      },
    });
    let activeRoundId = "";
    let sessionId = "";
    const { runtime, db } = makeRuntime({
      dataDir, host: makeHostPort(dataDir), threads: threads.port, softTimeoutMsFor: () => 25, seatSpawnStaggerMs: 0,
    });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "timeouts", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      sessionId = started.session.sessionId;
      const roundRes = await runtime.executeAction("review.start", {
        sessionId, seats: ["alpha", "beta"], heterogeneity: "none",
        instructions: "ORIGINAL INSTRUCTIONS KEEP ME", softTimeoutMin: 1,
      }, agent) as { round: { id: string; snapshotPath: string; roundHardCapAt: number } };
      activeRoundId = roundRes.round.id;
      const round1 = runtime.store.getReviewRound(activeRoundId)!;
      const alphaSeat = round1.seats.find((s) => s.seatKey === "alpha")!;
      const betaSeat = round1.seats.find((s) => s.seatKey === "beta")!;
      await waitFor(() => threads.sent.filter((m) => m.threadId === alphaSeat.threadId && m.prompt.includes("Time budget notice")).length, (n) => n === 1);
      const afterNudge = runtime.store.getReviewRound(activeRoundId)!;
      assert.notEqual(afterNudge.seats.find((s) => s.id === alphaSeat.id)?.nudgedAt, null);
      const sentBefore = threads.sent.filter((m) => m.threadId === alphaSeat.threadId).length;
      await runtime.reviews.handleSoftTimeout({ roundId: activeRoundId, seatId: alphaSeat.id });
      assert.equal(threads.sent.filter((m) => m.threadId === alphaSeat.threadId).length, sentBefore);

      const betaHardBefore = betaSeat.hardDeadlineAt;
      await runtime.reviews.handleHardTimeout({ roundId: activeRoundId, seatId: alphaSeat.id });
      const afterHard = runtime.store.getReviewRound(activeRoundId)!;
      const oldAlpha = afterHard.seats.find((s) => s.id === alphaSeat.id)!;
      const newAlpha = afterHard.seats.find((s) => s.seatKey === "alpha" && s.fence === 2)!;
      assert.equal(oldAlpha.status, "stale");
      assert.equal(newAlpha.status, "running");
      assert.ok(stopSnapshots.some((snap) => snap.threadId === alphaSeat.threadId && snap.oldStatus === "stale" && snap.newSeatExists));
      const alphaSpawn = threads.spawned.find((s) => s.seatKey === "alpha" && s.fence === 2)!;
      assert.ok(alphaSpawn.prompt.includes("ORIGINAL INSTRUCTIONS KEEP ME"));
      assert.equal(alphaSpawn.repoPath, roundRes.round.snapshotPath);
      assert.ok(alphaSpawn.prompt.includes(roundRes.round.snapshotPath));
      const alphaMeta = runtime.store.getReviewRound(activeRoundId)!.seats.find((s) => s.id === newAlpha.id)!;
      assert.ok((alphaMeta.softDeadlineAt ?? 0) > Date.now() - 5_000);
      assert.ok((alphaMeta.hardDeadlineAt ?? 0) > Date.now());
      assert.ok((alphaMeta.hardDeadlineAt ?? 0) <= roundRes.round.roundHardCapAt);
      assert.equal(afterHard.seats.find((s) => s.id === betaSeat.id)?.hardDeadlineAt, betaHardBefore);

      // Simultaneous thread.failed + turn.failed -> exactly ONE cascade.
      const spawnsBefore = threads.spawned.filter((s) => s.seatKey === "beta").length;
      await Promise.all([
        runtime.handleThreadFailed({ threadId: betaSeat.threadId!, error: "thread.failed" }),
        runtime.handleThreadFailed({ threadId: betaSeat.threadId!, error: "turn.failed" }),
      ]);
      const afterDouble = runtime.store.getReviewRound(activeRoundId)!;
      assert.equal(threads.spawned.filter((s) => s.seatKey === "beta").length, spawnsBefore + 1);
      assert.equal(afterDouble.seats.find((s) => s.id === betaSeat.id)?.status, "stale");
      assert.ok(afterDouble.seats.some((s) => s.seatKey === "beta" && s.fence === 2 && s.status === "running"));

      // Budget below MIN_CASCADE_WINDOW_MS fails instead of cascading.
      const round3 = await runtime.executeAction("review.start", { sessionId, seats: ["gamma"], heterogeneity: "none" }, agent) as { round: { id: string } };
      const gammaRound = runtime.store.getReviewRound(round3.round.id)!;
      runtime.store.putReviewRoundRuntime(gammaRound.id, {
        instructions: gammaRound.instructions ?? null, isolationMode: gammaRound.isolationMode ?? "inplace",
        snapshotPath: gammaRound.snapshotPath ?? null, snapshotTreeSha: gammaRound.snapshotTreeSha ?? null,
        prevRoundId: gammaRound.prevRoundId ?? null, prevRoundTreeSha: gammaRound.prevRoundTreeSha ?? null,
        diffSpillPath: gammaRound.diffSpillPath ?? null, softTimeoutMin: gammaRound.softTimeoutMin ?? null,
        hardTimeoutMin: gammaRound.hardTimeoutMin ?? null, roundHardCapAt: Date.now() + 30_000,
      });
      const gammaSeat = gammaRound.seats[0]!;
      await runtime.reviews.handleHardTimeout({ roundId: gammaRound.id, seatId: gammaSeat.id });
      assert.equal(runtime.store.getReviewRound(gammaRound.id)?.status, "incomplete");
      assert.equal(threads.spawned.filter((s) => s.seatKey === "gamma").length, 1);
    } finally {
      runtime.dispose();
      db.close();
    }

    // rearmTimer uses persisted remaining deadline after reload.
    const dataDir2 = tempDir("wh-wave2-rearm-data-");
    const threads2 = makeThreads();
    const second = makeRuntime({
      dataDir: dataDir2, host: makeHostPort(dataDir2), threads: threads2.port, softTimeoutMsFor: () => 5_000_000,
    });
    try {
      const started = await second.runtime.executeAction("session.start", {
        task: "rearm", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent02",
      }, agentCallerContext({ threadId: "thr_parent02", projectId: "proj_sample0001" })) as { session: { sessionId: string } };
      const rev = await second.runtime.executeAction("review.start", {
        sessionId: started.session.sessionId, seats: ["rearm"], heterogeneity: "none", softTimeoutMin: 1,
      }, agentCallerContext({ threadId: "thr_parent02", projectId: "proj_sample0001" })) as { round: { id: string } };
      const seat = second.runtime.store.getReviewRound(rev.round.id)!.seats[0]!;
      const nowMs = Date.now();
      second.runtime.store.putReviewSeatMeta({
        seatId: seat.id, softDeadlineAt: nowMs + 40, hardDeadlineAt: nowMs + 5_000, nudgedAt: null, cascadeReason: null,
      });
      second.runtime.reviews.rearmTimer(rev.round.id);
      await waitFor(() => threads2.sent.filter((m) => m.threadId === seat.threadId && m.prompt.includes("Time budget notice")).length, (n) => n === 1, 2_000);
      assert.notEqual(second.runtime.store.getReviewRound(rev.round.id)?.seats[0]?.nudgedAt, null);
    } finally {
      second.runtime.dispose();
      second.db.close();
    }
  });

  it("produces content-tree incremental diffs across uncommitted rounds and preserves finding identity/cross-seat veto via symbolAnchor", { timeout: 30_000 }, async () => {
    const baseApp = "export function computeValue(input: number): number {\n  return input + 1;\n}\n";
    const repo = makeRepo(baseApp);
    const dataDir = tempDir("wh-wave2-incr-data-");
    const threads = makeThreads();
    const { runtime, db } = makeRuntime({ dataDir, host: makeHostPort(dataDir), threads: threads.port });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "incremental", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const headBefore = git(repo, "rev-parse", "HEAD").trim();
      writeFileSync(path.join(repo, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 2;\n}\n");
      const r1 = await runtime.executeAction("review.start", { sessionId, seats: ["r1"], heterogeneity: "none" }, agent) as {
        round: { id: string; snapshotTreeSha: string; snapshotPath: string };
      };
      const sub1 = await submitVerdict(runtime, r1.round.id, "r1", 1, {
        verdict: "fail", summary: "found bug",
        findings: [{
          findingKey: "src/app.ts:2-off-by-one", severity: "P1", status: "open",
          title: "computeValue off by one", detail: "Return value is off by one for positive input.",
          file: "src/app.ts", line: 2,
        }],
        closures: [],
      });
      assert.equal(sub1.accepted, true);
      const stored1 = runtime.store.listFindings(sessionId);
      assert.equal(stored1.length, 1);
      assert.equal(stored1[0]?.symbolAnchor, "computeValue");

      // Move the function 40 lines down with a new uncommitted edit on the same HEAD.
      const filler = Array.from({ length: 40 }, (_, i) => `// filler line ${i + 1}`).join("\n");
      writeFileSync(path.join(repo, "src", "app.ts"), `${filler}\nexport function computeValue(input: number): number {\n  return input + 3;\n}\n`);
      assert.equal(git(repo, "rev-parse", "HEAD").trim(), headBefore);
      const r2 = await runtime.executeAction("review.start", { sessionId, seats: ["r2"], heterogeneity: "none" }, agent) as {
        round: { id: string; prevRoundId: string | null; prevRoundTreeSha: string | null; snapshotTreeSha: string };
      };
      assert.equal(r2.round.prevRoundId, r1.round.id);
      assert.equal(r2.round.prevRoundTreeSha, r1.round.snapshotTreeSha);
      assert.notEqual(r2.round.snapshotTreeSha, r1.round.snapshotTreeSha);
      const spawn2 = threads.spawned.find((s) => s.roundId === r2.round.id)!;
      assert.ok(spawn2.prompt.includes("## Changes Since Previous Round"));
      assert.ok(spawn2.prompt.includes("return input + 3"));
      assert.ok(spawn2.prompt.indexOf("## Changes Since Previous Round") < spawn2.prompt.indexOf("# Diff"));

      const sub2 = await submitVerdict(runtime, r2.round.id, "r2", 1, {
        verdict: "fail", summary: "still broken",
        findings: [{
          findingKey: "src/app.ts:42-computeValue-off-by-one", severity: "P1", status: "open",
          title: "computeValue off by one", detail: "Return value is still off by one after the move.",
          file: "src/app.ts", line: 42,
        }],
        closures: [],
      });
      assert.equal(sub2.accepted, true);
      const stored2 = runtime.store.listFindings(sessionId);
      assert.equal(stored2.length, 1);
      assert.equal(stored2[0]?.findingKey, "src/app.ts:2-off-by-one");
      assert.deepEqual([...(stored2[0]?.raisedBy ?? [])].sort(), ["r1", "r2"]);
      assert.equal(stored2[0]?.symbolAnchor, "computeValue");
    } finally {
      runtime.dispose();
      db.close();
    }

    // Kernel cross-seat veto via symbolAnchor even when the line moved 40 lines.
    const existing: FindingState = {
      findingKey: "src/app.ts:10-null-check", chainKey: "chain-null-check", severity: "P1", status: "open",
      title: "Missing null check in computeValue parser", detail: "Optional input is dereferenced without a guard.",
      file: "src/app.ts", line: 10, proof: null, symbolAnchor: "computeValue",
      raisedBy: ["seat-a"], disputeCount: 0, closedBy: null, updatedAt: 100,
    };
    const movedFinding = {
      findingKey: "src/app.ts:50-null-check-moved", severity: "P1" as const, status: "open" as const,
      title: "Missing null check in computeValue parser", detail: "Still dereferenced without a guard.",
      file: "src/app.ts", line: 50, symbolAnchor: "computeValue",
    };
    const deduped = reduceReviewVerdict({
      existing: [existing], now: 200,
      verdicts: [{ seatKey: "seat-b", verdict: { verdict: "fail", summary: "same bug", findings: [movedFinding], closures: [] } }],
    });
    assert.equal(deduped.findings.length, 1);
    assert.equal(deduped.findings[0]?.findingKey, existing.findingKey);
    assert.equal(deduped.findings[0]?.line, 50);
    const vetoed = reduceReviewVerdict({
      existing: [existing], now: 200,
      verdicts: [
        { seatKey: "seat-a", verdict: { verdict: "fail", summary: "closing", findings: [], closures: [{ findingKey: existing.findingKey, proof: "Verified guard and test coverage added." }] } },
        { seatKey: "seat-b", verdict: { verdict: "fail", summary: "still open", findings: [movedFinding], closures: [] } },
      ],
    });
    assert.equal(vetoed.findings[0]?.status, "open");
    assert.ok(vetoed.rejectedClosures.some((closure) => closure.reason === "cross_seat_veto"));

    // Multi-language symbol anchor scan.
    const anchorRepo = tempDir("wh-wave2-anchor-");
    mkdirSync(path.join(anchorRepo, "src"), { recursive: true });
    writeFileSync(path.join(anchorRepo, "src", "sample.ts"), [
      "export function fnAlpha() {", "  return 1;", "}", "const arrowBeta = (x: number) => {", "  return x;", "};",
      "export class Gamma {", "  methodDelta() {", "    return 2;", "  }", "}", "",
    ].join("\n"));
    writeFileSync(path.join(anchorRepo, "src", "sample.py"), "def py_fn():\n    return 1\n");
    writeFileSync(path.join(anchorRepo, "src", "sample.rs"), "pub fn rs_fn() {\n    let x = 1;\n}\n");
    writeFileSync(path.join(anchorRepo, "src", "sample.go"), "package main\nfunc goFn() {\n}\n");
    const anchors = await extractSymbolAnchors({
      repoPath: anchorRepo,
      locations: [
        { file: "src/sample.ts", line: 2 }, { file: "src/sample.ts", line: 5 },
        { file: "src/sample.ts", line: 9 }, { file: "src/sample.py", line: 2 },
        { file: "src/sample.rs", line: 2 }, { file: "src/sample.go", line: 3 },
      ],
    });
    assert.equal(anchors.anchors["src/sample.ts:2"], "fnAlpha");
    assert.equal(anchors.anchors["src/sample.ts:5"], "arrowBeta");
    assert.equal(anchors.anchors["src/sample.ts:9"], "methodDelta");
    assert.equal(anchors.anchors["src/sample.py:2"], "py_fn");
    assert.equal(anchors.anchors["src/sample.rs:2"], "rs_fn");
    assert.equal(anchors.anchors["src/sample.go:3"], "goFn");
  });

  it("staggers multi-seat launches, keeps pending seats from premature settle, and honors cancel mid-stagger", async () => {
    assert.equal(DEFAULT_SEAT_SPAWN_STAGGER_MS, 1_500);
    const repo = makeRepo();
    const dataDir = tempDir("wh-wave2-stagger-");
    const threads = makeThreads();
    const sleepCalls: number[] = [];
    let onFirstStagger: (() => Promise<void>) | null = null;
    const { runtime, db } = makeRuntime({
      dataDir, host: makeHostPort(dataDir), threads: threads.port,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        const hook = onFirstStagger;
        if (hook) { onFirstStagger = null; await hook(); }
      },
    });
    const agent = agentCallerContext({ threadId: "thr_parent_stagger", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "stagger check", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent_stagger",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;

      // Single-seat round has zero stagger delay.
      const r1 = await runtime.executeAction("review.start", {
        sessionId, seats: ["solo"], heterogeneity: "none", isolationMode: "inplace",
      }, agent) as { round: { id: string } };
      assert.deepEqual(sleepCalls, []);
      await runtime.executeAction("review.cancel", { sessionId, roundId: r1.round.id, reason: "done" }, agent);

      // Multi-seat round pre-registers pending seats so early seat-0 submit during stagger does NOT settle early.
      let earlySubmitAccepted = false;
      let statusDuringStagger = "";
      onFirstStagger = async () => {
        const running = runtime.store.listRunningReviewRounds()[0]!;
        assert.equal(running.seats.length, 3);
        assert.deepEqual(running.seats.map((s) => s.status), ["running", "pending", "pending"]);
        const res = await submitVerdict(runtime, running.id, "alpha", 1, {
          verdict: "pass", summary: "fast seat", findings: [], closures: [],
        });
        earlySubmitAccepted = res.accepted;
        statusDuringStagger = runtime.store.getReviewRound(running.id)!.status;
      };
      const r2 = await runtime.executeAction("review.start", {
        sessionId, seats: ["alpha", "beta", "gamma"], heterogeneity: "none", isolationMode: "inplace",
      }, agent) as { round: { id: string } };
      assert.deepEqual(sleepCalls, [1_500, 1_500]);
      assert.equal(earlySubmitAccepted, true);
      assert.equal(statusDuringStagger, "running");
      assert.equal(threads.sent.length, 0);
      await submitVerdict(runtime, r2.round.id, "beta", 1, { verdict: "pass", summary: "ok", findings: [], closures: [] });
      await submitVerdict(runtime, r2.round.id, "gamma", 1, { verdict: "pass", summary: "ok", findings: [], closures: [] });
      assert.equal(runtime.store.getReviewRound(r2.round.id)!.status, "passed");
      assert.equal(threads.sent.length, 1);

      // Cancelling during stagger stops spawning remaining seats cleanly.
      sleepCalls.length = 0;
      const spawnedBeforeCancel = threads.spawned.length;
      onFirstStagger = async () => {
        const running = runtime.store.listRunningReviewRounds()[0]!;
        await runtime.executeAction("review.cancel", { sessionId, roundId: running.id, reason: "abort mid-stagger" }, agent);
      };
      const r3 = await runtime.executeAction("review.start", {
        sessionId, seats: ["first", "second", "third"], heterogeneity: "none", isolationMode: "inplace",
      }, agent) as { round: { id: string; status: string } };
      assert.equal(r3.round.status, "cancelled");
      assert.deepEqual(sleepCalls, [1_500]);
      assert.equal(threads.spawned.length, spawnedBeforeCancel + 1);
      const eventsForR3 = runtime.store.listEvents(sessionId, 50).filter((ev) => ev.payload["roundId"] === r3.round.id);
      assert.ok(eventsForR3.some((ev) => ev.eventType === "review_cancelled"));
      assert.ok(!eventsForR3.some((ev) => ev.eventType === "review_started"));
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("defaults to main-repo sibling .wh-workspaces (even from BB worktrees), supports cache/custom policy modes, and blocks BB-managed custom paths", async () => {
    const repo = makeRepo();
    const repoParent = path.dirname(repo);
    const fakeHomeBb = path.join(tempDir("wh-wave2-bb-managed-"), ".bb", "plugins", "workflow-harness", "host-data");
    mkdirSync(fakeHomeBb, { recursive: true });
    assert.equal(isInsideBbManagedStorage(fakeHomeBb), true);
    assert.equal(isInsideBbManagedStorage(reviewSnapshotRoot(fakeHomeBb)), false);
    assert.equal(isInsideBbManagedStorage(worktreeRoot(fakeHomeBb)), false);

    // Policy defaults to repo_sibling and allows project override without security relaxation warnings.
    assert.equal(DEFAULT_GLOBAL_POLICY.workspaceRootMode, "repo_sibling");
    assert.equal(DEFAULT_GLOBAL_POLICY.workspaceSiblingDirName, ".wh-workspaces");
    const mergedCustom = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, {
      workspaceRootMode: "custom", workspaceSiblingDirName: ".custom-wh", workspaceCustomRoot: "/repos/.wh-custom",
    });
    assert.equal(mergedCustom.workspaceRootMode, "custom");
    assert.equal(mergedCustom.workspaceSiblingDirName, ".custom-wh");
    assert.equal(mergedCustom.workspaceCustomRoot, "/repos/.wh-custom");
    assert.equal(mergedCustom.relaxationWarnings.length, 0);

    // 1. Default repo_sibling places snapshots beside main repo, EVEN when review runs from a worktree inside ~/.bb/.
    const bbNativeWtParent = path.join(tempDir("wh-wave2-bb-wt-"), ".bb", "plugins", "environment-git-worktree", "host-data", "worktrees", "thr_lane1");
    mkdirSync(bbNativeWtParent, { recursive: true });
    const bbNativeWt = path.join(bbNativeWtParent, "acme-app");
    git(repo, "worktree", "add", "-b", "feat/lane-in-bb", bbNativeWt, "HEAD");
    writeFileSync(path.join(bbNativeWt, "src", "app.ts"), "export function computeValue(input: number): number {\n  return input + 9;\n}\n");

    const threads = makeThreads();
    const { runtime, db } = makeRuntime({
      dataDir: fakeHomeBb, host: makeHostPort(fakeHomeBb), threads: threads.port, seatSpawnStaggerMs: 0,
    });
    const agent = agentCallerContext({ threadId: "thr_parent_409", projectId: "proj_sample0001" });
    try {
      const started = await runtime.executeAction("session.start", {
        task: "repo-sibling default", projectId: "proj_sample0001", repoPath: bbNativeWt, threadId: "thr_parent_409",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const roundRes = await runtime.executeAction("review.start", {
        sessionId, seats: ["blast-radius"], heterogeneity: "none",
      }, agent) as { round: { id: string; isolationMode: string; snapshotPath: string } };
      assert.equal(roundRes.round.isolationMode, "snapshot");
      assert.equal(isInsideBbManagedStorage(roundRes.round.snapshotPath), false);
      assert.ok(roundRes.round.snapshotPath.includes(path.join(path.basename(repoParent), ".wh-workspaces", "acme-app", "review-snapshots")));
      assert.equal(existsSync(roundRes.round.snapshotPath), true);

      // Even after policy switches to cache mid-round, cleanup still succeeds via registered roots.
      await runtime.executeAction("policy.update", {
        scope: "project", projectId: "proj_sample0001", project: { workspaceRootMode: "cache" },
      }, agent);
      await runtime.executeAction("review.cancel", { sessionId, roundId: roundRes.round.id, reason: "cleanup" }, agent);
      assert.equal(existsSync(roundRes.round.snapshotPath), false);

      // 2. Custom mode with custom directory works and rejects BB-managed storage paths.
      const customRoot = tempDir("wh-wave2-custom-root-");
      const customSnap = await createReviewSnapshot({
        repoPath: bbNativeWt, roundId: "rev_custom_ok",
        workspaceRoot: { mode: "custom", customRoot },
      }, { hostDataDir: fakeHomeBb });
      assert.ok(customSnap.snapshotPath.includes(path.join(path.basename(customRoot), "acme-app", "review-snapshots")));
      await cleanupReviewSnapshot({ repoPath: bbNativeWt, snapshotPath: customSnap.snapshotPath }, { hostDataDir: fakeHomeBb });
      await assert.rejects(
        () => createReviewSnapshot({
          repoPath: bbNativeWt, roundId: "rev_custom_bad",
          workspaceRoot: { mode: "custom", customRoot: fakeHomeBb },
        }, { hostDataDir: fakeHomeBb }),
        /WORKSPACE_ROOT_INVALID/u,
      );

      // 3. Legacy worktree also defaults to main-repo sibling outside BB-managed storage.
      const createdWt = await createWorktree({
        repoPath: bbNativeWt, runId: sessionId, nodeExecId: "n1", itemKey: "lane1",
        branch: `wh/${sessionId}/lane1`, baseRef: "HEAD", seedMode: "head",
        workspaceRoot: { mode: "repo_sibling", siblingDirName: ".custom-sib" },
      }, { hostDataDir: fakeHomeBb });
      assert.equal(isInsideBbManagedStorage(createdWt.worktreePath), false);
      assert.ok(createdWt.worktreePath.includes(path.join(".custom-sib", "acme-app", "worktrees")));
      await cleanupWorktree({ repoPath: bbNativeWt, worktreePath: createdWt.worktreePath, deleteBranch: true }, { hostDataDir: fakeHomeBb });
      assert.equal(existsSync(createdWt.worktreePath), false);

      // 4. Spawn failure preserves real error message in cancelled round summary.
      const failThreads = makeThreads({ onSpawn: () => { throw new Error("HTTP 409: simulated host rejection"); } });
      const failRt = makeRuntime({
        dataDir: fakeHomeBb, host: makeHostPort(fakeHomeBb), threads: failThreads.port, seatSpawnStaggerMs: 0,
      });
      try {
        const s2 = await failRt.runtime.executeAction("session.start", {
          task: "spawn error", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent_409_err",
        }, agent) as { session: { sessionId: string } };
        await assert.rejects(
          () => failRt.runtime.executeAction("review.start", { sessionId: s2.session.sessionId, seats: ["alpha"], heterogeneity: "none" }, agent),
          /HTTP 409: simulated host rejection/u,
        );
        const rounds = failRt.runtime.store.listReviewRounds(s2.session.sessionId);
        assert.equal(rounds[0]?.status, "cancelled");
        assert.match(rounds[0]?.summary ?? "", /HTTP 409: simulated host rejection/u);
      } finally {
        failRt.runtime.dispose();
        failRt.db.close();
      }
    } finally {
      runtime.dispose();
      db.close();
      git(repo, "worktree", "remove", "--force", bbNativeWt);
    }
  });
});
