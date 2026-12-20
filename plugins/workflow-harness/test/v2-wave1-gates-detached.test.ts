import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import {
  disposeAllJobs, hostJobCancel, hostJobPoll, hostJobStart, type HostJobProgressEvent,
} from "../host/gates/host-job-manager.ts";
import { createCheckpoint, localCommitOnly, rollbackCheckpoint } from "../host/git/commit-checkpoint.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { inspectWorkspace } from "../host/git/inspect.ts";
import { readDiff, readTreeDiff } from "../host/git/read-diff.ts";
import { extractSymbolAnchors } from "../host/git/symbol-anchor.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import {
  cleanupWorktree, createWorktree, deleteWorktreeBranch, listPluginWorktrees, prepareNativeWorktree,
} from "../host/worktree/lifecycle.ts";
import {
  cleanupReviewSnapshot, createReviewSnapshot, pruneReviewSnapshots,
} from "../host/worktree/review-snapshot.ts";
import { mergeWorktree, prepareAndReverseMerge } from "../host/worktree/seed-and-merge.ts";
import { executeOpenSpecOp } from "../host/openspec/index.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, mergePoliciesMonotonic } from "../lib/policy-schema.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { agentCallerContext } from "../server/action-router.ts";
import { extractGateFailureSummary, formatGateLedger } from "../server/agent-format.ts";
import type { ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter } from "../server/ports.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  probe: () => Promise<T> | T,
  accept: (value: T) => boolean,
  timeoutMs = 8_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await sleep(intervalMs);
  }
}

function makeRepo(): string {
  const repo = makeTempDir("wh-wave1-repo-");
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Sample Dev"]);
  git(["config", "user.email", "dev@example.invalid"]);
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "acme-app" }));
  writeFileSync(path.join(repo, "src.txt"), "hello\n");
  git(["add", "."]);
  git(["commit", "-qm", "init"]);
  return repo;
}

interface HostHooks {
  readonly onStart?: () => void;
  readonly onProgress?: (event: HostJobProgressEvent) => void;
}

function makeHostPort(dataDir: string, hooks: HostHooks = {}): WorkflowHostPort {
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
    prepareNativeWorktree: (input) => prepareNativeWorktree(input),
    deleteWorktreeBranch: (input) => deleteWorktreeBranch(input),
    createReviewSnapshot: (input) => createReviewSnapshot(input, { hostDataDir: dataDir }),
    cleanupReviewSnapshot: (input) => cleanupReviewSnapshot(input, { hostDataDir: dataDir }),
    pruneReviewSnapshots: (input) => pruneReviewSnapshots(input, { hostDataDir: dataDir }),
    readTreeDiff: (input) => readTreeDiff(input),
    extractSymbolAnchors: (input) => extractSymbolAnchors(input),
    listPluginWorktrees: (input) => listPluginWorktrees(input, { hostDataDir: dataDir }),
    evaluateAntiGoodhart: (input) => evaluateAntiGoodhart({ ...input, hostDataDir: dataDir }),
    detectProjectGates: async (input) => detectProjectGates(input),
    hostJobStart: async (input) => {
      hooks.onStart?.();
      return hostJobStart(input, {
        hostDataDir: dataDir,
        ...(hooks.onProgress ? { onProgress: hooks.onProgress } : {}),
      });
    },
    hostJobPoll: async (input) => hostJobPoll(input, { hostDataDir: dataDir }),
    hostJobCancel: async (input) => hostJobCancel(input, { hostDataDir: dataDir }),
    openspecOp: async (input) => executeOpenSpecOp(input, { hostDataDir: dataDir }),
    readRepoPresets: async (input) => readRepoPresets(input),
    writeRepoPreset: async (input) => writeRepoPreset(input),
    deleteRepoPreset: async (input) => deleteRepoPreset(input),
  };
}

interface FakeBbOptions {
  readonly tools: Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>;
  readonly cliRef: { commands: { name: string }[] };
}

function makeFakeBb(db: DatabaseSync, dataDir: string, options: FakeBbOptions) {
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
      registerTool: (def: { name?: string; execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }) => {
        options.tools.set(def.name ?? "", def);
      },
    },
    rpc: { register: () => undefined },
    cli: {
      register: (def: { commands: { name: string }[] }) => {
        options.cliRef.commands = def.commands;
      },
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

function makeThreads(sent: { threadId: string; prompt: string }[]): ReviewThreadPort {
  return {
    spawnSeat: async (req) => ({ threadId: `thr_${req.seatKey}`, providerId: req.providerId, model: req.model }),
    send: async (threadId, prompt) => { sent.push({ threadId, prompt }); },
    get: async (threadId) => ({ threadId, status: "running", output: null }),
    stop: async () => undefined,
  };
}

function makeRuntime(input: {
  readonly repo: string;
  readonly dataDir: string;
  readonly host: WorkflowHostPort;
  readonly hosts?: WorkflowHostRouter;
  readonly threads: ReviewThreadPort;
  readonly db?: DatabaseSync;
}) {
  const db = input.db ?? new DatabaseSync(":memory:");
  const tools = new Map<string, { execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string> }>();
  const cliRef = { commands: [] as { name: string }[] };
  const bb = makeFakeBb(db, input.dataDir, { tools, cliRef });
  const runtime = createWorkflowServerRuntime({
    bb: bb as never,
    db,
    dataDir: input.dataDir,
    ...(input.hosts ? { hosts: input.hosts } : { host: input.host }),
    threads: input.threads,
    skills: { resolveSkills: async () => [] },
    startupReconcileDelayMs: 0,
  });
  return { runtime, db, tools, cliRef };
}

function makeSignalHub(host: WorkflowHostPort) {
  const signalHandlers = new Map<string, Set<(event: { hostId: string; payload: unknown }) => void | Promise<void>>>();
  const exitHandlers = new Set<(event: { hostId: string }) => void | Promise<void>>();
  const router: WorkflowHostRouter = {
    forHost: () => host,
    resolveDefaultHostId: async (preferred) => (preferred && preferred !== "host_unresolved" ? preferred : "host_local"),
    onSignal(signal, handler) {
      const set = signalHandlers.get(signal) ?? new Set();
      set.add(handler as never);
      signalHandlers.set(signal, set);
      return () => { set.delete(handler as never); };
    },
    onWorkerExit(handler) {
      exitHandlers.add(handler);
      return () => { exitHandlers.delete(handler); };
    },
  };
  return {
    router,
    emit(signal: string, hostId: string, payload: unknown): void {
      for (const handler of signalHandlers.get(signal) ?? []) void handler({ hostId, payload });
    },
    emitExit(hostId: string): void {
      for (const handler of exitHandlers) void handler({ hostId });
    },
  };
}

async function setProjectGates(
  runtime: ReturnType<typeof makeRuntime>["runtime"],
  projectId: string,
  gates: { readonly fast?: string[]; readonly milestone?: string[]; readonly holdout?: string[] },
): Promise<void> {
  await runtime.executeAction("policy.update", {
    scope: "project",
    projectId,
    project: { gates },
  }, agentCallerContext({ threadId: "thr_parent01", projectId }));
}

afterEach(async () => {
  await disposeAllJobs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 1 · detached gates, cancel, signals, reuse, and finish", () => {
  it("survives disposeAllJobs (plugin reload) and settles from the disk done marker", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const hostDataDir = makeTempDir("wh-wave1-reload-");
    const started = hostJobStart({
      repoPath: repo,
      runId: "ses_sample0001",
      nodeExecId: "gate_reload001",
      kind: "project_gates",
      payload: {
        commands: [`node -e "setTimeout(() => { console.log('reload-ok'); process.exit(0); }, 1500)"`],
        timeoutSec: 30,
      },
    }, { hostDataDir });

    await disposeAllJobs();
    const early = hostJobPoll({ jobId: started.jobId }, { hostDataDir });
    assert.equal(early.status, "running");

    const done = await waitFor(
      () => hostJobPoll({ jobId: started.jobId }, { hostDataDir }),
      (snapshot) => snapshot.status !== "running",
      12_000,
    );
    assert.equal(done.status, "succeeded");
    assert.equal(done.exitCode, 0);
    assert.equal(done.progressPct, 100);
    assert.ok(done.logPath && existsSync(done.logPath));
    assert.match(readFileSync(done.logPath, "utf8"), /reload-ok/u);
    assert.equal(done.commandResults?.length, 1);
    assert.equal(done.commandResults?.[0]?.exitCode, 0);
    assert.equal(done.commandResults?.[0]?.timedOut, false);
    assert.ok((done.commandResults?.[0]?.durationMs ?? 0) >= 1_000);
  });

  it("cancels a detached gate process group and preserves an already-finished gate", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave1-cancel-");
    const sent: { threadId: string; prompt: string }[] = [];
    const threads = makeThreads(sent);
    const host = makeHostPort(dataDir);
    const { runtime, db } = makeRuntime({ repo, dataDir, host, threads });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    let shellPid = 0;
    let sleepPid = 0;
    try {
      await setProjectGates(runtime, "proj_sample0001", {
        fast: ["echo $$ > shell.pid; sleep 30 & echo $! > sleep.pid; wait"],
      });
      const started = await runtime.executeAction("session.start", {
        task: "cancel gate process group", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const running = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 1 }, agent) as {
        waited: boolean; ledger: { id: string; status: string };
      };
      assert.equal(running.waited, false);
      assert.equal(running.ledger.status, "running");
      await waitFor(
        () => existsSync(path.join(repo, "shell.pid")) && existsSync(path.join(repo, "sleep.pid")) &&
          readFileSync(path.join(repo, "sleep.pid"), "utf8").trim().length > 0,
        Boolean,
        8_000,
      );
      shellPid = Number.parseInt(readFileSync(path.join(repo, "shell.pid"), "utf8").trim(), 10);
      sleepPid = Number.parseInt(readFileSync(path.join(repo, "sleep.pid"), "utf8").trim(), 10);
      assert.ok(shellPid > 0 && sleepPid > 0);

      const cancelled = await runtime.executeAction("gate.cancel", {
        sessionId, ledgerId: running.ledger.id, reason: "wave1 cancel test",
      }, agent) as { cancelled: boolean; ledger: { status: string } };
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.ledger.status, "cancelled");

      const isDead = (pid: number): boolean => {
        try { process.kill(pid, 0); return false; } catch { return true; }
      };
      await waitFor(() => isDead(shellPid), Boolean, 6_000);
      await waitFor(() => isDead(sleepPid), Boolean, 6_000);

      await setProjectGates(runtime, "proj_sample0001", { fast: [`node -e "process.exit(0)"`] });
      const fresh = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15, force: true }, agent) as {
        ledger: { id: string; status: string };
      };
      assert.equal(fresh.ledger.status, "passed");
      const late = await runtime.executeAction("gate.cancel", {
        sessionId, ledgerId: fresh.ledger.id, reason: "too late",
      }, agent) as { cancelled: boolean; ledger: { status: string } };
      assert.equal(late.cancelled, false);
      assert.equal(late.ledger.status, "passed");
    } finally {
      for (const pid of [shellPid, sleepPid]) {
        if (pid > 0) {
          try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
        }
      }
      runtime.dispose();
      db.close();
    }
  });

  it("settles and wakes the caller immediately from a jobProgress finished signal", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave1-signal-");
    const sent: { threadId: string; prompt: string }[] = [];
    const threads = makeThreads(sent);
    let emitSignal: ((signal: string, hostId: string, payload: unknown) => void) | null = null;
    const host = makeHostPort(dataDir, {
      onProgress: (event) => {
        if (event.phase !== "finished" || !emitSignal) return;
        emitSignal("jobProgress", "host_local", {
          jobId: event.jobId,
          runId: event.runId,
          nodeExecId: event.nodeExecId,
          phase: "finished",
          at: event.at,
          ...(event.outputTail === undefined ? {} : { outputTail: event.outputTail }),
          ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
          ...(event.status === undefined ? {} : { status: event.status }),
          ...(event.timedOut === undefined ? {} : { timedOut: event.timedOut }),
          ...(event.commandResults === undefined ? {} : { commandResults: event.commandResults }),
          ...(event.logPath === undefined ? {} : { logPath: event.logPath }),
        });
      },
    });
    const hub = makeSignalHub(host);
    emitSignal = hub.emit;
    const { runtime, db } = makeRuntime({ repo, dataDir, host, hosts: hub.router, threads });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      await setProjectGates(runtime, "proj_sample0001", {
        milestone: [`node -e "setTimeout(() => process.exit(0), 1200)"`],
      });
      const started = await runtime.executeAction("session.start", {
        task: "signal driven gate", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const runAt = Date.now();
      const run = await runtime.executeAction("gate.run", { sessionId, tier: "milestone", waitSec: 1 }, agent) as {
        waited: boolean; ledger: { id: string; status: string };
      };
      assert.equal(run.waited, false);
      assert.equal(run.ledger.status, "running");
      await waitFor(() => sent.some((entry) => entry.prompt.includes("[wh_gate]")), Boolean, 8_000, 50);
      const elapsed = Date.now() - runAt;
      assert.ok(elapsed < 8_000, `signal wakeup took ${elapsed}ms (fallback poller should not be needed)`);
      const wake = sent.find((entry) => entry.prompt.includes("[wh_gate]"));
      assert.ok(wake?.prompt.includes("status=passed"));
      assert.equal(runtime.store.getGateLedger(run.ledger.id)?.status, "passed");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("serializes gate.status and handleJobFinished without swallowing or duplicating wakeup", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave1-race-");
    const sent: { threadId: string; prompt: string }[] = [];
    const threads = makeThreads(sent);
    const host = makeHostPort(dataDir);
    const { runtime, db } = makeRuntime({ repo, dataDir, host, threads });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      await setProjectGates(runtime, "proj_sample0001", {
        fast: [`node -e "setTimeout(() => process.exit(0), 1500)"`],
      });
      const started = await runtime.executeAction("session.start", {
        task: "race status and signal", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const run = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 1 }, agent) as {
        waited: boolean; ledger: { id: string; jobId: string; status: string };
      };
      assert.equal(run.waited, false);
      assert.equal(run.ledger.status, "running");
      assert.ok(run.ledger.jobId);
      const snapshot = await waitFor(
        () => hostJobPoll({ jobId: run.ledger.jobId }, { hostDataDir: dataDir }),
        (value) => value.status !== "running",
        8_000,
        20,
      );
      const payload = {
        jobId: run.ledger.jobId,
        runId: sessionId,
        nodeExecId: run.ledger.id,
        phase: "finished" as const,
        at: Date.now(),
        status: snapshot.status,
        exitCode: snapshot.exitCode,
        outputTail: snapshot.outputTail,
        ...(snapshot.timedOut === undefined ? {} : { timedOut: snapshot.timedOut }),
        ...(snapshot.commandResults === undefined ? {} : { commandResults: snapshot.commandResults }),
        ...(snapshot.logPath === undefined ? {} : { logPath: snapshot.logPath }),
      };
      const statusPromise = runtime.executeAction("gate.status", { sessionId, ledgerId: run.ledger.id }, agent);
      const signalPromise = runtime.gates.handleJobFinished("host_local", payload);
      await Promise.all([statusPromise, signalPromise]);
      await sleep(150);
      assert.equal(sent.length, 1, `expected exactly one wakeup, got ${sent.length}`);
      assert.ok(sent[0]?.prompt.includes("[wh_gate]"));
      assert.equal(runtime.store.getGateLedger(run.ledger.id)?.status, "passed");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("reuses same-fingerprint gates, invalidates on 1-byte drift, force, or newer failure, and enforces gateReuseMaxAgeMin", { timeout: 40_000 }, async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave1-reuse-");
    const sent: { threadId: string; prompt: string }[] = [];
    const threads = makeThreads(sent);
    let starts = 0;
    const host = makeHostPort(dataDir, { onStart: () => { starts += 1; } });
    const { runtime, db } = makeRuntime({ repo, dataDir, host, threads });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      const parsedDefault = GlobalPolicySchema.parse({
        gates: {}, protectedGlobs: [], uiOnlyLocks: [], maxReviewSeats: 6, maxOpenWorktrees: 6, maxActiveDurationMin: 240,
      });
      assert.equal(parsedDefault.gateReuseMaxAgeMin, 60);
      const raised = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, { gateReuseMaxAgeMin: 120 });
      assert.equal(raised.gateReuseMaxAgeMin, DEFAULT_GLOBAL_POLICY.gateReuseMaxAgeMin);
      assert.ok(raised.relaxationWarnings.some((warning) => warning.field === "gateReuseMaxAgeMin" && !warning.applied));
      const allowed = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, { gateReuseMaxAgeMin: 120, allowRelaxation: true });
      assert.equal(allowed.gateReuseMaxAgeMin, 120);
      assert.ok(allowed.relaxationWarnings.some((warning) => warning.field === "gateReuseMaxAgeMin" && warning.applied));
      const lowered = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, { gateReuseMaxAgeMin: 0 });
      assert.equal(lowered.gateReuseMaxAgeMin, 0);
      assert.ok(!lowered.relaxationWarnings.some((warning) => warning.field === "gateReuseMaxAgeMin"));

      const passing = `node -e "process.exit(0)"`;
      await setProjectGates(runtime, "proj_sample0001", { fast: [passing] });
      const started = await runtime.executeAction("session.start", {
        task: "reuse gates", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;

      const first = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        ledger: { id: string; status: string; reusedFromLedgerId?: string | null }; reused?: boolean;
      };
      assert.equal(first.ledger.status, "passed");
      assert.equal(starts, 1);
      assert.notEqual(first.reused, true);

      const second = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        waited: boolean; ledger: { id: string; status: string; reusedFromLedgerId?: string | null }; reused?: boolean;
      };
      assert.equal(second.reused, true);
      assert.equal(second.waited, true);
      assert.equal(second.ledger.id, first.ledger.id);
      assert.equal(second.ledger.status, "passed");
      assert.equal(second.ledger.reusedFromLedgerId, first.ledger.id);
      assert.equal(starts, 1);
      const storedReused = runtime.store.getGateLedger(first.ledger.id);
      assert.ok(storedReused);
      assert.ok(formatGateLedger(storedReused).includes("reused=true"));
      assert.ok(runtime.store.listEvents(sessionId).some((event) => event.eventType === "gate_reused"));

      const forced = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15, force: true }, agent) as {
        ledger: { id: string; status: string }; reused?: boolean;
      };
      assert.equal(forced.ledger.status, "passed");
      assert.notEqual(forced.ledger.id, first.ledger.id);
      assert.notEqual(forced.reused, true);
      assert.equal(starts, 2);

      const noReuse = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15, reuseIfFresh: false }, agent) as {
        ledger: { status: string }; reused?: boolean;
      };
      assert.equal(noReuse.ledger.status, "passed");
      assert.notEqual(noReuse.reused, true);
      assert.equal(starts, 3);

      writeFileSync(path.join(repo, "src.txt"), "hello2\n");
      const drifted = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        ledger: { id: string; status: string }; reused?: boolean;
      };
      assert.equal(drifted.ledger.status, "passed");
      assert.notEqual(drifted.reused, true);
      assert.equal(starts, 4);

      const failing = `node -e "console.error('error: boom'); process.exit(1)"`;
      await setProjectGates(runtime, "proj_sample0001", { fast: [failing] });
      const failedRun = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        ledger: { status: string; commandResults?: { exitCode: number | null; failureExcerpt?: string | null }[] };
      };
      assert.equal(failedRun.ledger.status, "failed");
      assert.equal(starts, 5);
      assert.equal(failedRun.ledger.commandResults?.[0]?.exitCode, 1);
      assert.ok(failedRun.ledger.commandResults?.[0]?.failureExcerpt?.includes("boom"));
      const prioritized = extractGateFailureSummary("noise", null, 460, [{
        command: "npm test", exitCode: 1, durationMs: 10, timedOut: false, failureExcerpt: "error: boom",
      }]);
      assert.ok(prioritized.includes("npm test") && prioritized.includes("boom"));

      await setProjectGates(runtime, "proj_sample0001", { fast: [passing] });
      const afterFailure = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        ledger: { status: string }; reused?: boolean;
      };
      assert.equal(afterFailure.ledger.status, "passed");
      assert.notEqual(afterFailure.reused, true);
      assert.equal(starts, 6);

      const raisedPolicy = await runtime.executeAction("policy.update", {
        scope: "project",
        projectId: "proj_sample0001",
        project: { gates: { fast: [passing] }, gateReuseMaxAgeMin: 120 },
      }, agent) as { effective: { gateReuseMaxAgeMin: number; relaxationWarnings: { field: string; applied: boolean }[] } };
      assert.equal(raisedPolicy.effective.gateReuseMaxAgeMin, 60);
      assert.ok(raisedPolicy.effective.relaxationWarnings.some((w) => w.field === "gateReuseMaxAgeMin" && !w.applied));

      await runtime.executeAction("policy.update", {
        scope: "project",
        projectId: "proj_sample0001",
        project: { gates: { fast: [passing] }, gateReuseMaxAgeMin: 0 },
      }, agent);
      const disabled = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 15 }, agent) as {
        ledger: { status: string }; reused?: boolean;
      };
      assert.equal(disabled.ledger.status, "passed");
      assert.notEqual(disabled.reused, true);
      assert.equal(starts, 7);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("cancels all running gates from session.finish({ cancelRunningGates: true })", { timeout: 30_000 }, async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave1-finish-");
    const sent: { threadId: string; prompt: string }[] = [];
    const threads = makeThreads(sent);
    const host = makeHostPort(dataDir);
    const { runtime, db } = makeRuntime({ repo, dataDir, host, threads });
    const agent = agentCallerContext({ threadId: "thr_parent01", projectId: "proj_sample0001" });
    try {
      await setProjectGates(runtime, "proj_sample0001", { fast: ["sleep 30"] });
      const started = await runtime.executeAction("session.start", {
        task: "finish cancels gates", projectId: "proj_sample0001", repoPath: repo, threadId: "thr_parent01",
      }, agent) as { session: { sessionId: string } };
      const sessionId = started.session.sessionId;
      const run = await runtime.executeAction("gate.run", { sessionId, tier: "fast", waitSec: 1 }, agent) as {
        waited: boolean; ledger: { id: string; status: string };
      };
      assert.equal(run.waited, false);
      assert.equal(run.ledger.status, "running");
      const finished = await runtime.executeAction("session.finish", {
        sessionId, status: "completed", cancelRunningGates: true,
      }, agent) as {
        session: { status: string };
        cancelledGateLedgerIds?: string[];
        warnings?: string[];
      };
      assert.equal(finished.session.status, "completed");
      assert.ok(finished.cancelledGateLedgerIds?.includes(run.ledger.id));
      assert.equal(runtime.store.getGateLedger(run.ledger.id)?.status, "cancelled");
      assert.ok(!(finished.warnings ?? []).some((warning) => warning.includes(`running gate ${run.ledger.id}`)));
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});
