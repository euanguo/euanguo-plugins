import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { readDiff, readTreeDiff } from "../host/git/read-diff.ts";
import { extractSymbolAnchors } from "../host/git/symbol-anchor.ts";
import { executeOpenSpecOp } from "../host/openspec/index.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import {
  cleanupWorktree, createWorktree, deleteWorktreeBranch, listPluginWorktrees, prepareNativeWorktree,
} from "../host/worktree/lifecycle.ts";
import {
  cleanupReviewSnapshot, createReviewSnapshot, pruneReviewSnapshots,
} from "../host/worktree/review-snapshot.ts";
import { mergeWorktree, prepareAndReverseMerge } from "../host/worktree/seed-and-merge.ts";
import { DEFAULT_GLOBAL_POLICY } from "../lib/policy-schema.ts";
import { createWorkflowServerRuntime } from "../server.ts";
import { agentCallerContext, WorkflowActionError } from "../server/action-router.ts";
import { createHostRouter, createSingleHostRouter } from "../server/bb-adapters.ts";
import type {
  ReviewSeatSpawnRequest, ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter,
} from "../server/ports.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRepo(): string {
  const repo = makeTempDir("wh-wave0-repo-");
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Sample Dev"]);
  git(["config", "user.email", "dev@example.invalid"]);
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "acme-app" }));
  writeFileSync(path.join(repo, "src.txt"), "hello\n");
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
    hostJobStart: async (input) => hostJobStart(input, { hostDataDir: dataDir }),
    hostJobPoll: async (input) => hostJobPoll(input),
    hostJobCancel: async (input) => hostJobCancel(input),
    openspecOp: async (input) => executeOpenSpecOp(input, { hostDataDir: dataDir }),
    readRepoPresets: async (input) => readRepoPresets(input),
    writeRepoPreset: async (input) => writeRepoPreset(input),
    deleteRepoPreset: async (input) => deleteRepoPreset(input),
  };
}

type ToolDef = {
  name?: string;
  execute: (input: unknown, ctx: { threadId?: string; projectId?: string }) => Promise<string>;
};
type CliRun = (argv: string[], ctx: { threadId?: string }) => Promise<{
  exitCode: number; stdout?: string; stderr?: string;
}>;

function makeFakeBb(
  db: DatabaseSync,
  dataDir: string,
  tools: Map<string, ToolDef>,
  cliRef: { commands: { name: string }[]; run?: CliRun },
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
      registerTool: (def: ToolDef) => { tools.set(def.name ?? "", def); },
    },
    rpc: { register: () => undefined },
    cli: {
      register: (def: { commands: { name: string }[]; run: CliRun }) => {
        cliRef.commands = def.commands;
        cliRef.run = def.run;
      },
    },
    events: { on: () => undefined },
    ui: { registerMentionProvider: () => undefined },
    onDispose: () => undefined,
    sdk: {
      projects: { list: async () => [], get: async () => ({ sources: [] }) },
      environments: { list: async () => [], get: async () => undefined },
      hosts: { list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }] },
    },
  };
}

function makeThreads(spawned: ReviewSeatSpawnRequest[]): ReviewThreadPort {
  return {
    spawnSeat: async (req) => {
      spawned.push(req);
      return { threadId: `thr_${req.seatKey}_f${req.fence}`, providerId: req.providerId, model: req.model };
    },
    send: async () => undefined,
    get: async (threadId) => ({ threadId, status: "running", output: null }),
    stop: async () => undefined,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 0 · multi-host WorkflowHostRouter and CLI typing", () => {
  it("isolates concurrent sessions per host across status, gate, review, commit, and playbook list", async () => {
    const repoA = makeRepo();
    const repoB = makeRepo();
    const dataDir = makeTempDir("wh-wave0-multi-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, ToolDef>();
    const cliRef: { commands: { name: string }[]; run?: CliRun } = { commands: [] };
    const spawned: ReviewSeatSpawnRequest[] = [];
    const calls: { hostId: string; method: string; repoPath?: string; jobId?: string }[] = [];
    const hostPorts = new Map<string, WorkflowHostPort>();
    for (const hostId of ["host_alpha", "host_beta"]) {
      const base = makeHostPort(dataDir);
      hostPorts.set(hostId, new Proxy(base, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            const input = typeof args[0] === "object" && args[0] !== null
              ? args[0] as Record<string, unknown>
              : {};
            calls.push({
              hostId,
              method: String(prop),
              ...(typeof input["repoPath"] === "string" ? { repoPath: input["repoPath"] } : {}),
              ...(typeof input["jobId"] === "string" ? { jobId: input["jobId"] } : {}),
            });
            return value.apply(target, args);
          };
        },
      }));
    }
    const router: WorkflowHostRouter = {
      forHost: (hostId) => {
        const port = hostPorts.get(hostId);
        if (!port) throw new Error(`unexpected host ${hostId}`);
        return port;
      },
      async resolveDefaultHostId(preferredHostId) {
        if (preferredHostId && preferredHostId !== "host_unresolved") return preferredHostId;
        throw new WorkflowActionError("HOST_AMBIGUOUS", "multiple active hosts connected");
      },
      onSignal: () => () => undefined,
      onWorkerExit: () => () => undefined,
    };
    const bb = makeFakeBb(db, dataDir, tools, cliRef);
    const runtime = createWorkflowServerRuntime({
      bb: bb as never,
      db,
      dataDir,
      hosts: router,
      threads: makeThreads(spawned),
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
      registerSurfaces: false,
    });
    const agent = agentCallerContext({ threadId: "thr_sample0001" });
    try {
      runtime.store.setConfigSync("policy:global", {
        ...DEFAULT_GLOBAL_POLICY,
        gates: { fast: ["node -e 'process.exit(0)'"] },
      });
      writeFileSync(path.join(repoA, "src.txt"), "lane alpha\n");
      writeFileSync(path.join(repoB, "src.txt"), "lane beta\n");
      const [startA, startB] = await Promise.all([
        runtime.executeAction("session.start", {
          task: "lane alpha", projectId: "proj_sample0001", repoPath: repoA,
          hostId: "host_alpha", threadId: "thr_sample0001",
        }, agent),
        runtime.executeAction("session.start", {
          task: "lane beta", projectId: "proj_sample0001", repoPath: repoB,
          hostId: "host_beta", threadId: "thr_sample0001",
        }, agent),
      ]) as { session: { sessionId: string } }[];
      const sesA = startA.session.sessionId;
      const sesB = startB.session.sessionId;
      assert.equal(runtime.store.getSession(sesA)?.hostId, "host_alpha");
      assert.equal(runtime.store.getSession(sesB)?.hostId, "host_beta");

      async function runLane(sessionId: string, repo: string, hostId: string) {
        await runtime.executeAction("session.status", { sessionId }, agent);
        const gate = await runtime.executeAction("gate.run", {
          sessionId, tier: "fast", waitSec: 15,
        }, agent) as { ledger: { id: string; jobId: string | null; status: string } };
        assert.equal(gate.ledger.status, "passed");
        await runtime.executeAction("review.start", {
          sessionId, seats: ["alpha"], heterogeneity: "none",
        }, agent);
        const commit = await runtime.executeAction("workspace.commit", {
          sessionId, message: `feat: ${hostId}`,
        }, agent) as { sha: string };
        assert.ok(commit.sha.length >= 7);
        await runtime.executeAction("playbook.list", {
          projectKey: "proj_sample0001", repoPath: repo, hostId,
        }, agent);
        return gate.ledger;
      }

      const [gateA, gateB] = await Promise.all([
        runLane(sesA, repoA, "host_alpha"),
        runLane(sesB, repoB, "host_beta"),
      ]);

      for (const call of calls) {
        assert.ok(call.hostId === "host_alpha" || call.hostId === "host_beta");
        if (call.repoPath === repoA) assert.equal(call.hostId, "host_alpha", `${call.method} crossed to ${call.hostId}`);
        if (call.repoPath === repoB) assert.equal(call.hostId, "host_beta", `${call.method} crossed to ${call.hostId}`);
      }
      for (const hostId of ["host_alpha", "host_beta"]) {
        const methods = new Set(calls.filter((call) => call.hostId === hostId).map((call) => call.method));
        for (const expected of [
          "inspectWorkspace", "captureWorkspaceFingerprint", "hostJobStart", "hostJobPoll",
          "createReviewSnapshot", "readDiff", "localCommitOnly", "evaluateAntiGoodhart",
          "readRepoPresets",
        ]) {
          assert.ok(methods.has(expected), `${hostId} missing ${expected}`);
        }
      }
      if (gateA.jobId) {
        assert.ok(calls.filter((call) => call.method === "hostJobPoll" && call.jobId === gateA.jobId)
          .every((call) => call.hostId === "host_alpha"));
      }
      if (gateB.jobId) {
        assert.ok(calls.filter((call) => call.method === "hostJobPoll" && call.jobId === gateB.jobId)
          .every((call) => call.hostId === "host_beta"));
      }
      const spawnA = spawned.find((req) => req.sessionId === sesA);
      const spawnB = spawned.find((req) => req.sessionId === sesB);
      assert.equal(spawnA?.hostId, "host_alpha");
      assert.equal(spawnB?.hostId, "host_beta");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("fails closed with HOST_AMBIGUOUS when multiple active hosts exist and no anchor is provided", async () => {
    const dataDir = makeTempDir("wh-wave0-ambig-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, ToolDef>();
    const cliRef: { commands: { name: string }[]; run?: CliRun } = { commands: [] };
    const bb = makeFakeBb(db, dataDir, tools, cliRef);
    (bb.sdk as Record<string, unknown>)["hosts"] = {
      list: async () => [
        { id: "host_alpha", lifecycle: { phase: "active" } },
        { id: "host_beta", lifecycle: { phase: "active" } },
      ],
    };
    (bb as Record<string, unknown>)["hosts"] = {
      experimental_client: () => ({
        call: async () => { throw new Error("host call must not happen without an explicit host"); },
        experimental_onSignal: () => () => undefined,
        experimental_onWorkerExit: () => () => undefined,
      }),
    };
    const router = createHostRouter(bb as never, {});
    await assert.rejects(
      () => router.resolveDefaultHostId(),
      (error: unknown) => error instanceof WorkflowActionError && error.code === "HOST_AMBIGUOUS",
    );
    assert.equal(await router.resolveDefaultHostId("host_alpha"), "host_alpha");
    const runtime = createWorkflowServerRuntime({
      bb: bb as never,
      db,
      dataDir,
      hosts: router,
      threads: makeThreads([]),
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
      registerSurfaces: false,
    });
    try {
      await assert.rejects(
        () => runtime.executeAction("gate.detect", { repoPath: "/work/acme-app" }, agentCallerContext({})),
        (error: unknown) => error instanceof WorkflowActionError && error.code === "HOST_AMBIGUOUS",
      );
      runtime.store.putSession({
        sessionId: "ses_legacy_ambig",
        projectId: "proj_sample0001",
        projectKey: "proj_sample0001",
        hostId: "host_unresolved",
        environmentId: "",
        repoPath: "/work/acme-app",
        baseBranch: "main",
        baseSha: null,
        originThreadId: null,
        title: "ambiguous legacy",
        task: "ambiguous legacy",
        playbookId: null,
        playbookScope: null,
        activePhaseId: null,
        status: "active",
        checkpointSha: null,
        signoffApprovedAt: null,
        signoffNote: null,
        decisions: [],
        createdAt: 1,
        updatedAt: 1,
      });
      await assert.rejects(
        () => runtime.executeAction("session.status", { sessionId: "ses_legacy_ambig" }, agentCallerContext({})),
        (error: unknown) => error instanceof WorkflowActionError && error.code === "HOST_AMBIGUOUS",
      );
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("backfills legacy host_unresolved sessions from environments.get and persists SQLite updates", async () => {
    const dataDir = makeTempDir("wh-wave0-backfill-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, ToolDef>();
    const cliRef: { commands: { name: string }[]; run?: CliRun } = { commands: [] };
    const bb = makeFakeBb(db, dataDir, tools, cliRef);
    (bb.sdk as Record<string, unknown>)["environments"] = {
      list: async () => [],
      get: async ({ environmentId }: { environmentId: string }) => environmentId === "env_a"
        ? { id: "env_a", hostId: "host_alpha", path: "/work/acme-app", status: "ready" }
        : undefined,
    };
    const failClosedRouter: WorkflowHostRouter = {
      forHost: () => { throw new Error("host port must not be called for backfill test"); },
      async resolveDefaultHostId() {
        throw new WorkflowActionError("HOST_AMBIGUOUS", "multiple active hosts connected");
      },
      onSignal: () => () => undefined,
      onWorkerExit: () => () => undefined,
    };
    const runtime = createWorkflowServerRuntime({
      bb: bb as never,
      db,
      dataDir,
      hosts: failClosedRouter,
      threads: makeThreads([]),
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
      registerSurfaces: false,
    });
    try {
      runtime.store.putSession({
        sessionId: "ses_legacy0001",
        projectId: "proj_sample0001",
        projectKey: "proj_sample0001",
        hostId: "host_unresolved",
        environmentId: "env_a",
        repoPath: "/work/acme-app",
        baseBranch: "main",
        baseSha: null,
        originThreadId: "thr_sample0001",
        title: "legacy session",
        task: "legacy task",
        playbookId: null,
        playbookScope: null,
        activePhaseId: null,
        status: "active",
        checkpointSha: null,
        signoffApprovedAt: null,
        signoffNote: null,
        decisions: [],
        createdAt: 10,
        updatedAt: 10,
      });
      const resolved = await runtime.sessions.resolveSessionHostId(runtime.store.getSession("ses_legacy0001")!);
      assert.equal(resolved, "host_alpha");
      assert.equal(runtime.store.getSession("ses_legacy0001")?.hostId, "host_alpha");
      const raw = db.prepare("SELECT host_id, environment_id FROM wh_sessions WHERE id = ?")
        .get("ses_legacy0001") as { host_id: string; environment_id: string };
      assert.equal(raw.host_id, "host_alpha");
      assert.equal(raw.environment_id, "env_a");

      runtime.store.updateSessionHostId("ses_legacy0001", "host_beta", "env_b");
      const updated = db.prepare("SELECT host_id, environment_id FROM wh_sessions WHERE id = ?")
        .get("ses_legacy0001") as { host_id: string; environment_id: string };
      assert.equal(updated.host_id, "host_beta");
      assert.equal(updated.environment_id, "env_b");

      runtime.store.rebindSessionOriginThread("ses_legacy0001", "thr_rebound0001", 999_999);
      assert.equal(runtime.store.getSession("ses_legacy0001")?.originThreadId, "thr_rebound0001");
      assert.equal(runtime.store.getSession("ses_legacy0001")?.updatedAt, 999_999);
      const rebound = db.prepare("SELECT origin_thread_id, updated_at FROM wh_sessions WHERE id = ?")
        .get("ses_legacy0001") as { origin_thread_id: string; updated_at: number };
      assert.equal(rebound.origin_thread_id, "thr_rebound0001");
      assert.equal(rebound.updated_at, 999_999);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("keeps string CLI flags as strings, coerces typed numbers/objects, and parses discriminated unions", async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave0-cli-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, ToolDef>();
    const cliRef: { commands: { name: string }[]; run?: CliRun } = { commands: [] };
    const bb = makeFakeBb(db, dataDir, tools, cliRef);
    (bb.sdk as Record<string, unknown>)["projects"] = {
      list: async () => [{ id: "proj_sample0001", name: "Sample" }],
      get: async () => ({ sources: [] }),
    };
    const runtime = createWorkflowServerRuntime({
      bb: bb as never,
      db,
      dataDir,
      hosts: createSingleHostRouter(makeHostPort(dataDir), "host_local"),
      threads: makeThreads([]),
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
    });
    try {
      assert.ok(cliRef.run);
      const startRes = await cliRef.run!([
        "session", "start", "--task", "123", "--title", "true",
        "--repoPath", repo, "--projectId", "proj_sample0001",
      ], { threadId: "thr_sample0001" });
      assert.equal(startRes.exitCode, 0, startRes.stderr);
      const started = JSON.parse(startRes.stdout ?? "{}") as { session: { sessionId: string; title: string; task: string } };
      const stored = runtime.store.getSession(started.session.sessionId);
      assert.equal(stored?.task, "123");
      assert.equal(typeof stored?.task, "string");
      assert.equal(stored?.title, "true");
      assert.equal(typeof stored?.title, "string");

      const listOk = await cliRef.run!(["session", "list", "--limit", "10"], {});
      assert.equal(listOk.exitCode, 0, listOk.stderr);
      const listBad = await cliRef.run!(["session", "list", "--limit", "not-a-number"], {});
      assert.equal(listBad.exitCode, 1);
      assert.match(listBad.stderr ?? "", /limit/u);

      const policyRes = await cliRef.run!([
        "policy", "update", "--scope", "project", "--projectId", "proj_sample0001",
        "--project", JSON.stringify({ gates: { fast: ["npm test"] } }),
      ], {});
      assert.equal(policyRes.exitCode, 0, policyRes.stderr);
      const policy = JSON.parse(policyRes.stdout ?? "{}") as { project: { gates?: { fast?: string[] } } };
      assert.deepEqual(policy.project.gates?.fast, ["npm test"]);
      const storedPolicy = runtime.store.getConfigSync("policy:project:proj_sample0001") as { gates?: { fast?: string[] } };
      assert.deepEqual(storedPolicy.gates?.fast, ["npm test"]);

      const catalogRes = await cliRef.run!(["session", "catalog"], { threadId: "thr_sample0001" });
      assert.equal(catalogRes.exitCode, 0, catalogRes.stderr);
      assert.match(catalogRes.stdout ?? "", /"projects"/u);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("round-trips project-scoped Composer mentions with explicit @projectKey and zero global lastProjectKey", async () => {
    const repo = makeRepo();
    const dataDir = makeTempDir("wh-wave0-mention-");
    const db = new DatabaseSync(":memory:");
    const tools = new Map<string, ToolDef>();
    const cliRef: { commands: { name: string }[]; run?: CliRun } = { commands: [] };
    const mpRef: {
      provider?: {
        search(ctx: { query: string; projectId?: string | null }): Promise<readonly { id: string; title: string }[]>;
        resolve(itemId: string): Promise<{ context: string }>;
      };
    } = {};
    const bb = makeFakeBb(db, dataDir, tools, cliRef);
    (bb as Record<string, unknown>)["ui"] = {
      registerMentionProvider: (provider: NonNullable<typeof mpRef.provider>) => { mpRef.provider = provider; },
    };
    (bb.sdk as Record<string, unknown>)["environments"] = {
      list: async ({ projectId }: { projectId: string }) => projectId === "proj_sample0001"
        ? [{ id: "env_primary", hostId: "host_alpha", path: repo, status: "ready" }]
        : [],
    };
    const hostPort = makeHostPort(dataDir);
    const seenHosts: string[] = [];
    const hosts = {
      forHost: (hostId: string) => new Proxy(hostPort, {
        get(target, prop) {
          const fn = Reflect.get(target, prop);
          if (typeof fn !== "function") return fn;
          return (...args: unknown[]) => { seenHosts.push(hostId); return fn.apply(target, args); };
        },
      }),
      resolveDefaultHostId: async (preferred?: string | null) => {
        if (preferred) return preferred;
        throw new WorkflowActionError("HOST_AMBIGUOUS", "ambiguous");
      },
      onSignal: () => () => undefined,
      onWorkerExit: () => () => undefined,
    };
    const runtime = createWorkflowServerRuntime({
      bb: bb as never, db, dataDir, hosts,
      threads: makeThreads([]),
      skills: { resolveSkills: async () => [] },
      startupReconcileDelayMs: 0,
    });
    try {
      await runtime.playbookStore.save({
        id: "proj-custom",
        scope: "project_repo",
        projectKey: "proj_sample0001",
        repoPath: repo,
        hostId: "host_alpha",
        spec: {
          schemaVersion: 2,
          id: "proj-custom",
          title: "Project Custom Flow",
          routingRules: "Keep changes minimal.",
          phases: [{ id: "impl", title: "Implement", kind: "build", guidance: "Build it.", optional: false, allowMultiCommit: false }],
        },
      });
      const provider = mpRef.provider;
      assert.ok(provider);
      const found = await provider.search({ query: "proj-custom", projectId: "proj_sample0001" });
      assert.equal(found.length, 1);
      assert.equal(found[0]!.id, "playbook:project_repo:proj-custom@proj_sample0001");
      const resolved = await provider.resolve(found[0]!.id);
      assert.match(resolved.context, /Project Custom Flow/u);
      assert.ok(seenHosts.length > 0 && seenHosts.every((h) => h === "host_alpha"));
      await assert.rejects(
        () => provider.resolve("playbook:project_repo:proj-custom"),
        /PROJECT_CONTEXT_REQUIRED/u,
      );
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});
