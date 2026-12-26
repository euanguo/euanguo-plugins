import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { agentToolCaller, uiRpcCaller } from "../server/action-router.ts";
import {
  cleanupOrphanedBelayReviewEnvironments,
  extractBelayReviewSnapshotRoundId,
  isBelayReviewSnapshotPath,
  releaseBelaySnapshotEnvironment,
  type SnapshotEnvironmentLike,
} from "../server/review-env-cleanup.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  createFakeBb,
  createFakeClock,
  createFakeHost,
  createFakeTimers,
  createMemorySqliteAdapter,
  REPO_PATH,
  waitFor,
} from "./wave-e1b-helpers.ts";

const MAIN_ENV_ID = "env_main01";
const PROJECT_ID = "proj_sample0001";
const PARENT_THREAD_ID = "thr_parent001";

function snapshotPathFor(roundId: string): string {
  return `/repos/.belay-workspaces/acme-app/review-snapshots/${roundId}`;
}

interface FakeEnvRecord extends SnapshotEnvironmentLike {
  id: string;
  projectId: string;
  path: string | null;
  status: string;
  managed: boolean;
  environmentProviderId: string | null;
  workspaceProvisionType: string | null;
  lifecycle: { phase: string };
  environmentProviderSelection?: { inputs?: unknown } | null;
}

interface FakeThreadRecord {
  id: string;
  environmentId: string | null;
  status: string;
  archivedAt: number | null;
  deletedAt: number | null;
  pinnedAt: number | null;
  pluginMetadata: Record<string, unknown>;
}

interface FakeSdkOptions {
  readonly activeHosts?: readonly { id: string; lifecycle?: { phase: string } }[];
  readonly deleteBehavior?: (environmentId: string) => Error | null;
  readonly hideThreadOnGet?: (threadId: string) => boolean;
  readonly projects?: readonly {
    readonly id?: string;
    readonly sources?: readonly { readonly path: string }[];
  }[];
  readonly onListEnvironments?: (args: {
    readonly limit: number;
    readonly offset: number;
  }) => Promise<void> | void;
  readonly onBeforeDelete?: (environmentId: string) => Promise<void> | void;
  readonly failSpawnAt?: number;
  readonly overrideEnvironmentsList?: (args: {
    readonly limit: number;
    readonly offset: number;
  }) => Promise<readonly FakeEnvRecord[]>;
}

const OLD_CREATED_AT = Date.now() - 120_000;

function attachFakeBbSdk(bb: BbPluginApi, options: FakeSdkOptions = {}) {
  const environments = new Map<string, FakeEnvRecord>();
  const threads = new Map<string, FakeThreadRecord>();
  const deletedEnvironmentIds: string[] = [];
  const archivedThreadIds: string[] = [];
  const stoppedThreadIds: string[] = [];
  const sentMessages: Array<{ threadId: string; text: string }> = [];
  const opsOrder: string[] = [];
  let envSeq = 0;
  let threadSeq = 0;

  environments.set(MAIN_ENV_ID, {
    id: MAIN_ENV_ID,
    projectId: PROJECT_ID,
    path: REPO_PATH,
    status: "ready",
    managed: false,
    environmentProviderId: "project-checkout",
    workspaceProvisionType: "unmanaged",
    lifecycle: { phase: "active" },
    environmentProviderSelection: { inputs: { path: REPO_PATH } },
  });

  threads.set(PARENT_THREAD_ID, {
    id: PARENT_THREAD_ID,
    environmentId: MAIN_ENV_ID,
    status: "idle",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    pluginMetadata: {},
  });

  const findEnvByPath = (targetPath: string): FakeEnvRecord | undefined => {
    for (const env of environments.values()) {
      if (env.status === "destroyed" || env.lifecycle.phase === "destroyed") continue;
      if (env.path === targetPath) return env;
    }
    return undefined;
  };

  const sdk = {
    hosts: {
      async list() {
        return options.activeHosts ?? [{ id: "host_local", lifecycle: { phase: "active" } }];
      },
    },
    projects: {
      async list() {
        return (
          options.projects ?? [{ id: PROJECT_ID, sources: [{ path: REPO_PATH }] }]
        );
      },
    },
    environments: {
      async get({ environmentId }: { environmentId: string }) {
        const env = environments.get(environmentId);
        if (!env) {
          const err = new Error(`Environment ${environmentId} not found`) as Error & { code: string };
          err.code = "environment_not_found";
          throw err;
        }
        return env;
      },
      async list({ limit, offset = 0, status }: { limit: number; offset?: number; status?: string }) {
        await options.onListEnvironments?.({ limit, offset });
        if (options.overrideEnvironmentsList !== undefined) {
          return await options.overrideEnvironmentsList({ limit, offset });
        }
        const rows = [...environments.values()].filter((env) => {
          if (status !== undefined) return env.status === status;
          return env.status !== "destroyed" && env.lifecycle.phase !== "destroyed";
        });
        return rows.slice(offset, offset + limit);
      },
      async delete({ environmentId }: { environmentId: string }) {
        await options.onBeforeDelete?.(environmentId);
        const failure = options.deleteBehavior?.(environmentId) ?? null;
        if (failure !== null) throw failure;
        const env = environments.get(environmentId);
        if (!env) {
          const err = new Error(`Environment ${environmentId} not found`) as Error & { code: string };
          err.code = "environment_not_found";
          throw err;
        }
        opsOrder.push(`delete:${environmentId}`);
        deletedEnvironmentIds.push(environmentId);
        env.status = "destroyed";
        env.lifecycle = { phase: "destroyed" };
        return { ok: true };
      },
    },
    threads: {
      async spawn(args: {
        projectId: string;
        environment?: {
          type: "reuse" | "host";
          environmentId?: string;
          workspace?: { type: string; path: string };
        };
        pluginMetadata?: Record<string, unknown>;
      }) {
        threadSeq += 1;
        if (options.failSpawnAt !== undefined && threadSeq === options.failSpawnAt) {
          throw new Error("spawn seat failed");
        }
        const id = `thr_seat${String(threadSeq).padStart(4, "0")}`;
        let envId = MAIN_ENV_ID;
        if (args.environment?.type === "reuse" && args.environment.environmentId) {
          envId = args.environment.environmentId;
        } else if (args.environment?.workspace?.path) {
          const targetPath = args.environment.workspace.path;
          const existing = findEnvByPath(targetPath);
          if (existing) {
            envId = existing.id;
          } else {
            envSeq += 1;
            envId = `env_snap${String(envSeq).padStart(4, "0")}`;
            environments.set(envId, {
              id: envId,
              projectId: args.projectId || PROJECT_ID,
              path: targetPath,
              status: "ready",
              managed: false,
              environmentProviderId: "project-checkout",
              workspaceProvisionType: "unmanaged",
              heldBy: null,
              createdAt: Date.now(),
              lifecycle: { phase: "active" },
              environmentProviderSelection: { inputs: { path: targetPath } },
            });
          }
        }
        const record: FakeThreadRecord = {
          id,
          environmentId: envId,
          status: "active",
          archivedAt: null,
          deletedAt: null,
          pinnedAt: null,
          pluginMetadata: args.pluginMetadata ?? {},
        };
        threads.set(id, record);
        return { id, environmentId: envId };
      },
      async get({ threadId }: { threadId: string }) {
        if (options.hideThreadOnGet?.(threadId)) {
          const err = new Error(`Thread ${threadId} not found`) as Error & { code: string };
          err.code = "thread_not_found";
          throw err;
        }
        const thread = threads.get(threadId);
        if (!thread) {
          const err = new Error(`Thread ${threadId} not found`) as Error & { code: string };
          err.code = "thread_not_found";
          throw err;
        }
        return thread;
      },
      async output() {
        return { output: null };
      },
      async list({
        environmentId,
        archived,
        limit,
        offset = 0,
      }: {
        environmentId: string;
        archived?: boolean;
        includeHidden?: boolean;
        limit: number;
        offset?: number;
      }) {
        const rows = [...threads.values()].filter((thread) => {
          if (thread.deletedAt !== null) return false;
          if (thread.environmentId !== environmentId) return false;
          if (archived === true) return thread.archivedAt !== null;
          if (archived === false) return thread.archivedAt === null;
          return true;
        });
        return rows.slice(offset, offset + limit);
      },
      async send(args: {
        threadId: string;
        input: readonly { type: string; text?: string }[];
      }) {
        const text = args.input.map((item) => item.text ?? "").join("\n");
        sentMessages.push({ threadId: args.threadId, text });
      },
      async stop({ threadId }: { threadId: string }) {
        stoppedThreadIds.push(threadId);
        const thread = threads.get(threadId);
        if (thread) thread.status = "idle";
      },
      async archive({ threadId }: { threadId: string }) {
        opsOrder.push(`archive:${threadId}`);
        archivedThreadIds.push(threadId);
        const thread = threads.get(threadId);
        if (thread) thread.archivedAt = Date.now();
      },
    },
  };

  Object.assign(bb as unknown as Record<string, unknown>, { sdk });
  return {
    environments,
    threads,
    deletedEnvironmentIds,
    archivedThreadIds,
    stoppedThreadIds,
    sentMessages,
    opsOrder,
    findEnvByPath,
  };
}

function makeSnapshotHost(pruneCalls: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }>) {
  return createFakeHost({
    createReviewSnapshot: async ({ roundId }) => ({
      snapshotPath: snapshotPathFor(roundId),
      headSha: "2222222222222222222222222222222222222222",
      snapshotTreeSha: "1111111111111111111111111111111111111111",
      snapshotDigest: "a".repeat(64),
      snapshotTreeContentDigest: "b".repeat(64),
      skippedUntrackedCount: 0,
    }),
    pruneReviewSnapshots: async (input) => {
      pruneCalls.push({ activeRoundIds: input.activeRoundIds, maxAgeMs: input.maxAgeMs });
      return { prunedCount: 2 };
    },
  });
}

async function initRuntimeSession(
  runtime: ReturnType<typeof createBelayServerRuntime>,
  title: string,
): Promise<string> {
  const init = (await runtime.executeAction(
    "session.init",
    {
      title,
      repoPath: REPO_PATH,
      projectId: PROJECT_ID,
      threadId: PARENT_THREAD_ID,
    },
    agentToolCaller({ threadId: PARENT_THREAD_ID, projectId: PROJECT_ID }),
  )) as { session: { sessionId: string } };
  return init.session.sessionId;
}

describe("review snapshot path guard", () => {
  it("accepts only normalized Belay review-snapshot paths and rejects live/worktree/traversal paths", () => {
    const valid = "/repos/.belay-workspaces/acme-app/review-snapshots/rvr_sample0001";
    assert.equal(isBelayReviewSnapshotPath(valid), true);
    assert.equal(isBelayReviewSnapshotPath(`${valid}/`), true);
    assert.equal(
      isBelayReviewSnapshotPath(
        "C:\\repos\\.belay-workspaces\\acme-app\\review-snapshots\\rvr_sample0002\\",
      ),
      true,
    );
    assert.equal(isBelayReviewSnapshotPath(`${valid}/`, valid), true);
    assert.equal(extractBelayReviewSnapshotRoundId(valid), "rvr_sample0001");

    const invalid = [
      null,
      undefined,
      "",
      "/",
      REPO_PATH,
      "/Users/example/.belay-workspaces/acme-app/worktrees/wt_sample0001",
      "/repos/.belay-workspaces/acme-app/review-snapshots/rev_sample0001",
      `${valid}/subdir`,
      `${valid}/../main`,
      "/repos/acme-app/.git/belay/review-snapshots/rvr_sample0001",
    ];
    for (const candidate of invalid) {
      assert.equal(isBelayReviewSnapshotPath(candidate), false, `should reject: ${String(candidate)}`);
    }
    assert.equal(
      isBelayReviewSnapshotPath(valid, snapshotPathFor("rvr_other0002")),
      false,
    );
  });
});

describe("Belay review snapshot environment lifecycle", () => {
  it("releases the snapshot environment after archiving across normal settle, cancel, hard timeout, restart reconcile, and session.finish", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-lifecycle-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const sdk = attachFakeBbSdk(fake.bb);
      const clock = createFakeClock(10_000);
      const timers = createFakeTimers();
      const pruneCalls: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const host = makeSnapshotHost(pruneCalls);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        clock: clock.clock,
        timers: timers.timers,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });

      const sessionId = await initRuntimeSession(runtime, "Snapshot lifecycle");

      // 1. Normal settle via submitSeatFromTool.
      const r1 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const r1Seat = runtime.stores.review.listSeats(r1.round.roundId)[0];
      assert.ok(r1Seat?.actorId);
      const r1Env = sdk.findEnvByPath(snapshotPathFor(r1.round.roundId));
      assert.ok(r1Env);
      await runtime.submitSeatFromTool(r1Seat.actorId, {
        roundId: r1.round.roundId,
        seatKey: "s1",
        verdict: "pass",
        summary: "clean",
        findings: [],
        closures: [],
      });
      assert.equal(r1Env.status, "destroyed");
      assert.ok(sdk.opsOrder.indexOf(`archive:${r1Seat.actorId}`) < sdk.opsOrder.indexOf(`delete:${r1Env.id}`));

      // 2. Caller-initiated review.cancel: releases env with zero self-wakeup.
      const sendsBeforeCancel = sdk.sentMessages.length;
      const r2 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const r2Env = sdk.findEnvByPath(snapshotPathFor(r2.round.roundId));
      assert.ok(r2Env);
      await runtime.reviews.cancel({
        sessionId,
        roundId: r2.round.roundId,
        reason: "superseded",
      });
      assert.equal(r2Env.status, "destroyed");
      assert.equal(sdk.sentMessages.length, sendsBeforeCancel);

      // 3. Hard timeout watchdog: stops, archives, and releases env.
      const r3 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
        softTimeoutMin: 1,
        hardTimeoutMin: 2,
      });
      const r3Env = sdk.findEnvByPath(snapshotPathFor(r3.round.roundId));
      assert.ok(r3Env);
      timers.fire(2 * 60_000);
      await waitFor(() => r3Env.status === "destroyed", "hard timeout env delete");
      assert.equal(r3Env.status, "destroyed");

      // 4. session.finish(abandoned): clears watchdog, archives seat, releases env, zero self-wakeup.
      const sendsBeforeFinish = sdk.sentMessages.length;
      const r4 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
        softTimeoutMin: 5,
        hardTimeoutMin: 10,
      });
      const r4Seat = runtime.stores.review.listSeats(r4.round.roundId)[0];
      assert.ok(r4Seat?.actorId);
      const r4Env = sdk.findEnvByPath(snapshotPathFor(r4.round.roundId));
      assert.ok(r4Env);
      const finished = await runtime.sessions.finish({
        sessionId,
        status: "abandoned",
        summary: "aborting session",
      });
      assert.deepEqual(finished.cancelledRoundIds, [r4.round.roundId]);
      assert.equal(r4Env.status, "destroyed");
      assert.ok(sdk.archivedThreadIds.includes(r4Seat.actorId));
      assert.equal(sdk.sentMessages.length, sendsBeforeFinish);
      assert.equal(timers.pendingCount(), 0);

      // 5. Restart reconcile with a fresh runtime (empty cache) + missing seat thread falls back to environments.list.
      const sessionId2 = await initRuntimeSession(runtime, "Restart recovery");
      const r5 = await runtime.reviews.start({
        sessionId: sessionId2,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const r5Seat = runtime.stores.review.listSeats(r5.round.roundId)[0];
      assert.ok(r5Seat?.actorId);
      const r5Env = sdk.findEnvByPath(snapshotPathFor(r5.round.roundId));
      assert.ok(r5Env);
      runtime.dispose();

      const fakeRestart = createFakeBb(dataDir);
      const sdkRestart = attachFakeBbSdk(fakeRestart.bb, {
        hideThreadOnGet: (id) => id === r5Seat.actorId,
      });
      // Seed the persisted BB environment and seat thread into the restarted SDK view.
      sdkRestart.environments.set(r5Env.id, { ...r5Env });
      const prevThread = sdk.threads.get(r5Seat.actorId);
      assert.ok(prevThread);
      sdkRestart.threads.set(r5Seat.actorId, { ...prevThread });

      const restarted = createBelayServerRuntime({
        bb: fakeRestart.bb,
        db,
        dataDir,
        host,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      await restarted.reconcileRunning();
      assert.equal(sdkRestart.environments.get(r5Env.id)?.status, "destroyed");
      assert.equal(sdkRestart.environments.get(MAIN_ENV_ID)?.status, "ready");
      restarted.dispose();

      // Main checkout environment was never deleted.
      assert.equal(sdk.environments.get(MAIN_ENV_ID)?.status, "ready");
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps snapshot environments when seats remain unarchived, pinned, or when the round is inplace/main-checkout", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-safety-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const sdk = attachFakeBbSdk(fake.bb);
      const host = makeSnapshotHost([]);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      const sessionId = await initRuntimeSession(runtime, "Safety guards");

      // 1. autoArchiveReviewSeats: "never" keeps active thread -> env preserved.
      await runtime.executeAction(
        "policy.update",
        { scope: "project", projectId: PROJECT_ID, project: { autoArchiveReviewSeats: "never" } },
        uiRpcCaller(true),
      );
      const neverRound = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const neverSeat = runtime.stores.review.listSeats(neverRound.round.roundId)[0];
      assert.ok(neverSeat?.actorId);
      const neverEnv = sdk.findEnvByPath(snapshotPathFor(neverRound.round.roundId));
      assert.ok(neverEnv);
      await runtime.submitSeatFromTool(neverSeat.actorId, {
        roundId: neverRound.round.roundId,
        seatKey: "s1",
        verdict: "pass",
        summary: "kept open",
        findings: [],
        closures: [],
      });
      assert.equal(neverEnv.status, "ready");
      assert.equal(sdk.deletedEnvironmentIds.includes(neverEnv.id), false);

      // 2. autoArchiveReviewSeats: "clean_only" on failed round keeps failed seat -> env preserved.
      await runtime.executeAction(
        "policy.update",
        { scope: "project", projectId: PROJECT_ID, project: { autoArchiveReviewSeats: "clean_only" } },
        uiRpcCaller(true),
      );
      const cleanOnlyRound = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const cleanOnlySeat = runtime.stores.review.listSeats(cleanOnlyRound.round.roundId)[0];
      assert.ok(cleanOnlySeat?.actorId);
      const cleanOnlyEnv = sdk.findEnvByPath(snapshotPathFor(cleanOnlyRound.round.roundId));
      assert.ok(cleanOnlyEnv);
      const cleanOnlySubmitted = await runtime.submitSeatFromTool(cleanOnlySeat.actorId, {
        roundId: cleanOnlyRound.round.roundId,
        seatKey: "s1",
        verdict: "fail",
        summary: "blocking issue",
        findings: [
          {
            defectClass: "correctness",
            severity: "P1",
            title: "Unhandled branch",
            detail: "The branch is unreachable after the guard.",
          },
        ],
        closures: [],
      });
      assert.equal(cleanOnlySubmitted.roundStatus, "failed");
      assert.equal(cleanOnlyEnv.status, "ready");
      assert.equal(sdk.deletedEnvironmentIds.includes(cleanOnlyEnv.id), false);

      // 3. Pinned archived thread (past offset 50) blocks deletion.
      const pinnedEnvId = "env_pin01";
      const pinnedPath = snapshotPathFor("rvr_pinned0001");
      sdk.environments.set(pinnedEnvId, {
        id: pinnedEnvId,
        projectId: PROJECT_ID,
        path: pinnedPath,
        status: "ready",
        managed: false,
        environmentProviderId: "project-checkout",
        workspaceProvisionType: "unmanaged",
        lifecycle: { phase: "active" },
        environmentProviderSelection: { inputs: { path: pinnedPath } },
      });
      for (let i = 0; i < 55; i += 1) {
        sdk.threads.set(`thr_arch_${String(i).padStart(3, "0")}`, {
          id: `thr_arch_${String(i).padStart(3, "0")}`,
          environmentId: pinnedEnvId,
          status: "idle",
          archivedAt: 100,
          deletedAt: null,
          pinnedAt: i === 54 ? 999 : null,
          pluginMetadata: {},
        });
      }
      const pinnedRes = await releaseBelaySnapshotEnvironment(fake.bb, {
        environmentId: pinnedEnvId,
        expectedSnapshotPath: pinnedPath,
      });
      assert.deepEqual(pinnedRes, {
        status: "skipped",
        environmentId: pinnedEnvId,
        reason: "has_pinned_threads",
      });
      assert.equal(sdk.environments.get(pinnedEnvId)?.status, "ready");

      // 4. Managed environment, main checkout, and inconsistent path are never deleted.
      const managedId = "env_mng01";
      const managedPath = snapshotPathFor("rvr_managed001");
      sdk.environments.set(managedId, {
        id: managedId,
        projectId: PROJECT_ID,
        path: managedPath,
        status: "ready",
        managed: true,
        environmentProviderId: "worktree",
        workspaceProvisionType: "managed",
        lifecycle: { phase: "active" },
      });
      assert.equal(
        (await releaseBelaySnapshotEnvironment(fake.bb, { environmentId: managedId })).status,
        "skipped",
      );
      assert.equal(
        (await releaseBelaySnapshotEnvironment(fake.bb, { environmentId: MAIN_ENV_ID })).status,
        "skipped",
      );
      const mismatchId = "env_mismatch001";
      sdk.environments.set(mismatchId, {
        id: mismatchId,
        projectId: PROJECT_ID,
        path: snapshotPathFor("rvr_mismatch001"),
        status: "ready",
        managed: false,
        environmentProviderId: "project-checkout",
        workspaceProvisionType: "unmanaged",
        lifecycle: { phase: "active" },
        environmentProviderSelection: { inputs: { path: REPO_PATH } },
      });
      assert.equal(
        (await releaseBelaySnapshotEnvironment(fake.bb, { environmentId: mismatchId })).status,
        "skipped",
      );

      // 5. Inplace review round never deletes the main checkout environment.
      await runtime.executeAction(
        "policy.update",
        { scope: "project", projectId: PROJECT_ID, project: { autoArchiveReviewSeats: "all" } },
        uiRpcCaller(true),
      );
      const inplaceRound = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        isolationMode: "inplace",
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const inplaceSeat = runtime.stores.review.listSeats(inplaceRound.round.roundId)[0];
      assert.ok(inplaceSeat?.actorId);
      await runtime.submitSeatFromTool(inplaceSeat.actorId, {
        roundId: inplaceRound.round.roundId,
        seatKey: "s1",
        verdict: "pass",
        summary: "inplace ok",
        findings: [],
        closures: [],
      });
      assert.equal(sdk.environments.get(MAIN_ENV_ID)?.status, "ready");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("sweeps orphaned snapshot envs on startup and via bb belay cleanup-snapshots [--dry-run] [--json]", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-sweep-"));
    const { raw, db } = createMemorySqliteAdapter();
    const prevToken = process.env.BELAY_SEAT_TOKEN;
    try {
      const fake = createFakeBb(dataDir);
      let failId: string | null = null;
      const sdk = attachFakeBbSdk(fake.bb, {
        deleteBehavior: (environmentId) => {
          if (environmentId === "env_gone01") {
            const err = new Error("environment already destroyed") as Error & { code: string };
            err.code = "environment_not_found";
            return err;
          }
          if (environmentId === failId) {
            return new Error("backend busy");
          }
          return null;
        },
      });
      const pruneCalls: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const host = makeSnapshotHost(pruneCalls);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });

      const sessionId = await initRuntimeSession(runtime, "Sweep test");
      const activeRound = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
      });
      const activeSeat = runtime.stores.review.listSeats(activeRound.round.roundId)[0];
      assert.ok(activeSeat?.actorId);
      const activeEnv = sdk.findEnvByPath(snapshotPathFor(activeRound.round.roundId));
      assert.ok(activeEnv);

      // Seed >200 non-snapshot filler envs to verify environments.list pagination reaches page 2.
      for (let i = 0; i < 205; i += 1) {
        const fillerId = `env_filler${String(i).padStart(4, "0")}`;
        const fillerPath = `/Users/example/filler-${String(i).padStart(4, "0")}`;
        sdk.environments.set(fillerId, {
          id: fillerId,
          projectId: PROJECT_ID,
          path: fillerPath,
          status: "ready",
          managed: false,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          createdAt: OLD_CREATED_AT,
          lifecycle: { phase: "active" },
          environmentProviderSelection: { inputs: { path: fillerPath } },
        });
      }

      // Seed orphan snapshot envs (one already destroyed error, one failing, one clean, one teardown).
      for (const [id, roundId, phase] of [
        ["env_orph01", "rvr_orphan0001", "active"],
        ["env_gone01", "rvr_gone0001", "active"],
        ["env_fail01", "rvr_fail0001", "active"],
        ["env_tear01", "rvr_tear0001", "teardown"],
      ] as const) {
        const snapPath = snapshotPathFor(roundId);
        sdk.environments.set(id, {
          id,
          projectId: PROJECT_ID,
          path: snapPath,
          status: "ready",
          managed: false,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          createdAt: OLD_CREATED_AT,
          lifecycle: { phase },
          environmentProviderSelection: { inputs: { path: snapPath } },
        });
      }

      const cli = fake.cliCommands.find((entry) => entry.name === "belay");
      assert.ok(cli);

      // Seat thread and BELAY_SEAT_TOKEN are rejected.
      const seatBlocked = await cli.run(["cleanup-snapshots"], { threadId: activeSeat.actorId });
      assert.equal(seatBlocked.exitCode, 1);
      assert.match(seatBlocked.stderr ?? "", /ROLE_FORBIDDEN/u);

      process.env.BELAY_SEAT_TOKEN = "secret";
      const envBlocked = await cli.run(["cleanup-snapshots"], { threadId: PARENT_THREAD_ID });
      assert.equal(envBlocked.exitCode, 1);
      assert.match(envBlocked.stderr ?? "", /ROLE_FORBIDDEN/u);
      delete process.env.BELAY_SEAT_TOKEN;

      // Unknown flags and positionals are rejected.
      const badFlag = await cli.run(["cleanup-snapshots", "--bogus"], { threadId: PARENT_THREAD_ID });
      assert.equal(badFlag.exitCode, 1);
      assert.match(badFlag.stderr ?? "", /INVALID_INPUT/u);

      // Dry run reports candidates without deleting or pruning disk snapshots.
      const dryRun = await cli.run(["cleanup-snapshots", "--dry-run", "--json"], {
        threadId: PARENT_THREAD_ID,
      });
      assert.equal(dryRun.exitCode, 0);
      const dryJson = JSON.parse(dryRun.stdout ?? "{}") as {
        dryRun: boolean;
        deletedEnvironmentIds: string[];
        skipped: Array<{ environmentId: string; reason: string }>;
        prunedDiskSnapshots: number;
      };
      assert.equal(dryJson.dryRun, true);
      assert.deepEqual(
        dryJson.deletedEnvironmentIds.sort(),
        ["env_fail01", "env_gone01", "env_orph01"],
      );
      assert.ok(
        dryJson.skipped.some(
          (item) => item.environmentId === activeEnv.id && item.reason === "round_running",
        ),
      );
      assert.ok(
        dryJson.skipped.some(
          (item) => item.environmentId === "env_tear01" && item.reason === "already_tearing_down",
        ),
      );
      assert.equal(dryJson.prunedDiskSnapshots, 0);
      assert.equal(sdk.deletedEnvironmentIds.length, 0);
      assert.equal(pruneCalls.length, 0);

      // Live run with one transient failure exits 1, reports failed, treats not_found as idempotent.
      failId = "env_fail01";
      const liveRun = await cli.run(["cleanup-snapshots"], { threadId: PARENT_THREAD_ID });
      assert.equal(liveRun.exitCode, 1);
      assert.match(liveRun.stdout ?? "", /deletedCount: 1/u);
      assert.match(liveRun.stdout ?? "", /failedCount: 1/u);
      assert.match(liveRun.stdout ?? "", /prunedDiskSnapshots: 2/u);
      assert.equal(sdk.environments.get("env_orph01")?.status, "destroyed");
      assert.equal(sdk.environments.get(activeEnv.id)?.status, "ready");
      assert.equal(sdk.environments.get(MAIN_ENV_ID)?.status, "ready");
      assert.deepEqual(pruneCalls[0], {
        activeRoundIds: [activeRound.round.roundId, "rvr_fail0001", "rvr_tear0001"],
        maxAgeMs: 24 * 60 * 60 * 1000,
      });

      // Retry after transient failure clears env_fail01 cleanly.
      failId = null;
      sdk.environments.delete("env_gone01");
      const retry = await cleanupOrphanedBelayReviewEnvironments(fake.bb, {
        stores: runtime.stores,
        hosts: runtime.hosts,
      });
      assert.deepEqual(retry.deletedEnvironmentIds, ["env_fail01"]);
      assert.equal(retry.failed.length, 0);
      runtime.dispose();

      // Startup auto-sweep cleans orphan snapshot environments asynchronously after reconcile.
      const startupFake = createFakeBb(dataDir);
      const startupSdk = attachFakeBbSdk(startupFake.bb);
      const startupSnapPath = snapshotPathFor("rvr_startup0001");
      startupSdk.environments.set("env_start01", {
        id: "env_start01",
        projectId: PROJECT_ID,
        path: startupSnapPath,
        status: "ready",
        managed: false,
        environmentProviderId: "project-checkout",
        workspaceProvisionType: "unmanaged",
        createdAt: OLD_CREATED_AT,
        lifecycle: { phase: "active" },
        environmentProviderSelection: { inputs: { path: startupSnapPath } },
      });
      const startupRuntime = createBelayServerRuntime({
        bb: startupFake.bb,
        db,
        dataDir,
        host: makeSnapshotHost([]),
        defaultHostId: "host_local",
        reconcileOnStart: true,
      });
      await waitFor(
        () => startupSdk.environments.get("env_start01")?.status === "destroyed",
        "startup orphan snapshot cleanup",
      );
      assert.equal(startupSdk.environments.get(MAIN_ENV_ID)?.status, "ready");
      startupRuntime.dispose();
    } finally {
      if (prevToken === undefined) {
        delete process.env.BELAY_SEAT_TOKEN;
      } else {
        process.env.BELAY_SEAT_TOKEN = prevToken;
      }
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("blocks TOCTOU concurrent rounds, provisioning/retiring/held/recent/project-source envs, and protects skipped rounds from disk pruning", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-toctou-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const nowMs = Date.now();
      const oldCreatedAt = nowMs - 120_000;
      const fake = createFakeBb(dataDir);
      let readyForInject = false;
      let injectedDuringScan = false;
      let runtimeRef: ReturnType<typeof createBelayServerRuntime> | null = null;
      let concurrentRoundId: string | null = null;
      let concurrentEnvId: string | null = null;
      const projectSourceSnap = snapshotPathFor("rvr_projsrc01");
      const sdk = attachFakeBbSdk(fake.bb, {
        projects: [{ id: PROJECT_ID, sources: [{ path: REPO_PATH }, { path: projectSourceSnap }] }],
        onListEnvironments: async ({ offset }) => {
          if (!readyForInject || injectedDuringScan || offset !== 0 || runtimeRef === null) return;
          injectedDuringScan = true;
          const started = await runtimeRef.reviews.start({
            sessionId,
            repoPath: REPO_PATH,
            seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
          });
          concurrentRoundId = started.round.roundId;
          const env = sdk.findEnvByPath(snapshotPathFor(concurrentRoundId));
          if (env) {
            concurrentEnvId = env.id;
            sdk.environments.set(env.id, { ...env, createdAt: oldCreatedAt });
          }
        },
      });
      const pruneCalls: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: makeSnapshotHost(pruneCalls),
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      runtimeRef = runtime;
      const sessionId = await initRuntimeSession(runtime, "TOCTOU and safety gates");

      const seedEnv = (id: string, roundId: string, overrides: Partial<FakeEnvRecord> = {}) => {
        const snapPath = snapshotPathFor(roundId);
        sdk.environments.set(id, {
          id,
          projectId: PROJECT_ID,
          path: snapPath,
          status: "ready",
          managed: false,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          heldBy: null,
          createdAt: oldCreatedAt,
          lifecycle: { phase: "active" },
          environmentProviderSelection: { inputs: { path: snapPath } },
          ...overrides,
        });
      };

      seedEnv("env_prov01", "rvr_prov01", { status: "provisioning" });
      seedEnv("env_cret01", "rvr_cret01", { status: "creating" });
      seedEnv("env_ret01", "rvr_ret01", { lifecycle: { phase: "retiring" } });
      seedEnv("env_user01", "rvr_user01", { heldBy: "user" });
      seedEnv("env_plug01", "rvr_plug01", { heldBy: "plugin:sample" });
      seedEnv("env_new01", "rvr_new01", { createdAt: nowMs - 10_000 });
      seedEnv("env_nocrt01", "rvr_nocrt01", { createdAt: null });
      seedEnv("env_mnull01", "rvr_mnull01", { managed: null as unknown as boolean });
      seedEnv("env_mix01", "rvr_mix01", {
        environmentProviderId: "worktree",
        workspaceProvisionType: "unmanaged",
      });
      seedEnv("env_psrc01", "rvr_projsrc01");
      seedEnv("env_act01", "rvr_act01");
      sdk.threads.set("thr_act01", {
        id: "thr_act01",
        environmentId: "env_act01",
        status: "idle",
        archivedAt: null,
        deletedAt: null,
        pinnedAt: null,
        pluginMetadata: {},
      });
      seedEnv("env_pin02", "rvr_pin02");
      sdk.threads.set("thr_pin02", {
        id: "thr_pin02",
        environmentId: "env_pin02",
        status: "idle",
        archivedAt: 100,
        deletedAt: null,
        pinnedAt: 200,
        pluginMetadata: {},
      });
      seedEnv("env_ok01", "rvr_ok01");
      readyForInject = true;

      const swept = await runtime.cleanupOrphanedReviewEnvironments({
        maxSnapshotAgeMs: 0,
        nowMs,
      });
      assert.equal(injectedDuringScan, true);
      assert.deepEqual(swept.deletedEnvironmentIds, ["env_ok01"]);
      const reasonById = new Map(swept.skipped.map((entry) => [entry.environmentId, entry.reason]));
      assert.equal(reasonById.get("env_prov01"), "provisioning_or_retiring");
      assert.equal(reasonById.get("env_cret01"), "provisioning_or_retiring");
      assert.equal(reasonById.get("env_ret01"), "provisioning_or_retiring");
      assert.equal(reasonById.get("env_user01"), "held_externally");
      assert.equal(reasonById.get("env_plug01"), "held_externally");
      assert.equal(reasonById.get("env_new01"), "recently_created");
      assert.equal(reasonById.get("env_nocrt01"), "recently_created");
      assert.equal(reasonById.get("env_mnull01"), "not_unmanaged_project_checkout");
      assert.equal(reasonById.get("env_mix01"), "not_unmanaged_project_checkout");
      assert.equal(reasonById.get("env_psrc01"), "project_source");
      assert.equal(reasonById.get("env_act01"), "has_active_threads");
      assert.equal(reasonById.get("env_pin02"), "has_pinned_threads");
      if (concurrentEnvId !== null) {
        assert.equal(reasonById.get(concurrentEnvId), "round_running");
      }

      // Disk pruning must protect skipped live BB snapshot round IDs even with maxSnapshotAgeMs: 0.
      assert.equal(pruneCalls.length, 1);
      const protectedIds = new Set(pruneCalls[0]?.activeRoundIds ?? []);
      assert.ok(protectedIds.has("rvr_act01"));
      assert.ok(protectedIds.has("rvr_pin02"));
      assert.ok(protectedIds.has("rvr_new01"));
      if (concurrentRoundId !== null) assert.ok(protectedIds.has(concurrentRoundId));

      // Scan failure and pagination truncation must both skip disk pruning entirely.
      const truncFake = createFakeBb(dataDir);
      attachFakeBbSdk(truncFake.bb, {
        overrideEnvironmentsList: async ({ limit }) =>
          Array.from({ length: limit }, (_, idx) => ({
            id: `env_tr${String(idx).padStart(3, "0")}`,
            projectId: PROJECT_ID,
            path: `/Users/example/trunc-${idx}`,
            status: "ready",
            managed: false,
            environmentProviderId: "project-checkout",
            workspaceProvisionType: "unmanaged",
            createdAt: oldCreatedAt,
            lifecycle: { phase: "active" },
          })),
      });
      const truncPrunes: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const truncRes = await cleanupOrphanedBelayReviewEnvironments(truncFake.bb, {
        stores: runtime.stores,
        hosts: {
          forHost: () => makeSnapshotHost(truncPrunes),
          resolveDefaultHostId: async () => "host_local",
        },
        nowMs,
      });
      assert.equal(truncRes.prunedDiskSnapshots, 0);
      assert.equal(truncPrunes.length, 0);

      const errFake = createFakeBb(dataDir);
      attachFakeBbSdk(errFake.bb, {
        overrideEnvironmentsList: async () => {
          throw new Error("list exploded");
        },
      });
      const errPrunes: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const errRes = await cleanupOrphanedBelayReviewEnvironments(errFake.bb, {
        stores: runtime.stores,
        hosts: {
          forHost: () => makeSnapshotHost(errPrunes),
          resolveDefaultHostId: async () => "host_local",
        },
        nowMs,
      });
      assert.equal(errRes.prunedDiskSnapshots, 0);
      assert.equal(errPrunes.length, 0);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("aborts startup sweep on dispose, rolls back partial multi-seat spawns, and preserves watchdogs on failed cancel", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-wave3-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const oldCreatedAt = Date.now() - 120_000;

      // 1. dispose() mid-startup sweep halts further deletions and skips disk pruning.
      let firstDeleteHit = false;
      let unblockDelete = () => {};
      const deleteGate = new Promise<void>((resolve) => {
        unblockDelete = resolve;
      });
      const abortPrunes: Array<{ activeRoundIds: readonly string[]; maxAgeMs: number }> = [];
      const abortFake = createFakeBb(dataDir);
      const abortSdk = attachFakeBbSdk(abortFake.bb, {
        onBeforeDelete: async (environmentId) => {
          if (environmentId === "env_ab01") {
            firstDeleteHit = true;
            await deleteGate;
          }
        },
      });
      for (const [id, roundId] of [
        ["env_ab01", "rvr_ab01"],
        ["env_ab02", "rvr_ab02"],
      ] as const) {
        const snapPath = snapshotPathFor(roundId);
        abortSdk.environments.set(id, {
          id,
          projectId: PROJECT_ID,
          path: snapPath,
          status: "ready",
          managed: false,
          environmentProviderId: "project-checkout",
          workspaceProvisionType: "unmanaged",
          createdAt: oldCreatedAt,
          lifecycle: { phase: "active" },
          environmentProviderSelection: { inputs: { path: snapPath } },
        });
      }
      const abortRuntime = createBelayServerRuntime({
        bb: abortFake.bb,
        db,
        dataDir,
        host: makeSnapshotHost(abortPrunes),
        defaultHostId: "host_local",
        reconcileOnStart: true,
      });
      // Keep a ref'd timer alive via waitFor because fallback startupTimer without bb.background.service is unref()'d.
      await waitFor(() => firstDeleteHit, "startup sweep first delete");
      abortRuntime.dispose();
      unblockDelete();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(abortSdk.environments.get("env_ab02")?.status, "ready");
      assert.equal(abortPrunes.length, 0);

      // 2. Partial multi-seat spawn failure archives seat 1, deletes snapshot env, and revokes seat auth.
      const rbFake = createFakeBb(dataDir);
      const rbSdk = attachFakeBbSdk(rbFake.bb, { failSpawnAt: 2 });
      const rbRuntime = createBelayServerRuntime({
        bb: rbFake.bb,
        db,
        dataDir,
        host: makeSnapshotHost([]),
        timers: createFakeTimers().timers,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      const rbSessionId = await initRuntimeSession(rbRuntime, "Rollback multi-seat");
      await assert.rejects(
        () =>
          rbRuntime.reviews.start({
            sessionId: rbSessionId,
            repoPath: REPO_PATH,
            seats: [
              { seatKey: "s1", providerId: "pi", model: "m1" },
              { seatKey: "s2", providerId: "pi", model: "m2" },
            ],
          }),
        /SEAT_SPAWN_FAILED|Failed to spawn review seat/u,
      );
      const [rbRound] = rbRuntime.stores.review.listRounds(rbSessionId);
      assert.ok(rbRound);
      assert.equal(rbRound.status, "cancelled");
      assert.equal(rbSdk.archivedThreadIds.includes("thr_seat0001"), true);
      const rbEnv = [...rbSdk.environments.values()].find(
        (env) => env.path === snapshotPathFor(rbRound.roundId),
      );
      assert.ok(rbEnv);
      assert.equal(rbEnv.status, "destroyed");
      // Seat 1 must not retain authorized seat tools after rollback.
      const cfg = rbRuntime.configureAgent({
        thread: { id: "thr_seat0001" } as never,
        pluginMetadata: {},
      } as never);
      assert.deepEqual(cfg.tools, []);
      rbRuntime.dispose();

      // 3. reviews.cancel with an unknown roundId throws without disarming another running round's watchdog.
      const cancelFake = createFakeBb(dataDir);
      attachFakeBbSdk(cancelFake.bb);
      const cancelTimers = createFakeTimers();
      const cancelRuntime = createBelayServerRuntime({
        bb: cancelFake.bb,
        db,
        dataDir,
        host: makeSnapshotHost([]),
        timers: cancelTimers.timers,
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      const cancelSessionId = await initRuntimeSession(cancelRuntime, "Cancel guard");
      const liveRound = await cancelRuntime.reviews.start({
        sessionId: cancelSessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "s1", providerId: "pi", model: "m1" }],
        softTimeoutMin: 1,
        hardTimeoutMin: 2,
      });
      assert.equal(cancelTimers.pendingCount(), 2);
      await assert.rejects(
        () =>
          cancelRuntime.reviews.cancel({
            sessionId: cancelSessionId,
            roundId: "rvr_unknown01",
            reason: "bad id",
          }),
        /ROUND_NOT_FOUND|not found/u,
      );
      assert.equal(cancelTimers.pendingCount(), 2);
      assert.equal(cancelRuntime.stores.review.getRound(liveRound.round.roundId)?.status, "running");
      cancelRuntime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("defers startup reconcile into bb.background.service, tolerates worker exits, aborts on serviceSignal, and single-flights concurrent sweeps", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-env-lifecycle-gate-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const oldCreatedAt = Date.now() - 120_000;

      // 1. Strict factory registration gate: zero host calls until background service starts.
      let activated = false;
      let factoryHostCalls = 0;
      const warnings1: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      const debugs1: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      const services = new Map<string, { start(signal: AbortSignal): void | Promise<void> }>();
      const gateFake = createFakeBb(dataDir);
      Object.assign(gateFake.bb as unknown as Record<string, unknown>, {
        background: {
          service(name: string, service: { start(signal: AbortSignal): void | Promise<void> }) {
            services.set(name, service);
          },
        },
      });
      const gateSdk = attachFakeBbSdk(gateFake.bb, {
        activeHosts: [{ id: "host_sample01", lifecycle: { phase: "active" } }],
      });
      const gateSnapPath = snapshotPathFor("rvr_gate0001");
      gateSdk.environments.set("env_gate01", {
        id: "env_gate01",
        projectId: PROJECT_ID,
        path: gateSnapPath,
        status: "ready",
        managed: false,
        environmentProviderId: "project-checkout",
        workspaceProvisionType: "unmanaged",
        createdAt: oldCreatedAt,
        lifecycle: { phase: "active" },
        environmentProviderSelection: { inputs: { path: gateSnapPath } },
      });
      let gatePruned = 0;
      const gateHost = createFakeHost({
        pruneReviewSnapshots: async () => {
          factoryHostCalls += 1;
          if (!activated) {
            throw new Error(
              "host plugin calls are unavailable during factory registration; call from a handler, service, or timer",
            );
          }
          gatePruned += 1;
          return { prunedCount: 1 };
        },
      });
      const gateLogger = {
        debug: (message: string, meta?: Record<string, unknown>) => debugs1.push({ message, meta }),
        info: () => {},
        warn: (message: string, meta?: Record<string, unknown>) => warnings1.push({ message, meta }),
        error: () => {},
      };
      const gateRuntime = createBelayServerRuntime({
        bb: gateFake.bb,
        db,
        dataDir,
        host: gateHost,
        logger: gateLogger,
        defaultHostId: "host_sample01",
        reconcileOnStart: true,
      });

      // Drain microtasks while still unactivated.
      await new Promise((resolve) => setTimeout(resolve, 15));
      assert.equal(factoryHostCalls, 0);
      assert.equal(gateSdk.environments.get("env_gate01")?.status, "ready");
      const startupService = services.get("belay-startup-reconcile");
      assert.ok(startupService);

      activated = true;
      await startupService.start(new AbortController().signal);
      assert.equal(gateSdk.environments.get("env_gate01")?.status, "destroyed");
      assert.equal(gatePruned, 1);
      assert.equal(warnings1.length, 0);
      gateRuntime.dispose();

      // 2. Multi-host worker exit (0) is debug-skipped; real disk EACCES still warns.
      const multiFake = createFakeBb(dataDir);
      attachFakeBbSdk(multiFake.bb, {
        activeHosts: [
          { id: "host_sample01", lifecycle: { phase: "active" } },
          { id: "host_sample02", lifecycle: { phase: "active" } },
        ],
      });
      const multiWarnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      const multiDebugs: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      const multiLogger = {
        debug: (message: string, meta?: Record<string, unknown>) =>
          multiDebugs.push({ message, meta }),
        info: () => {},
        warn: (message: string, meta?: Record<string, unknown>) =>
          multiWarnings.push({ message, meta }),
        error: () => {},
      };
      let host1Error = new Error("host plugin worker exited (0)");
      const multiRouter = {
        resolveDefaultHostId: async () => "host_sample01",
        forHost: (hostId: string) =>
          createFakeHost({
            pruneReviewSnapshots: async () => {
              if (hostId === "host_sample01") throw host1Error;
              return { prunedCount: 3 };
            },
          }),
      };
      const exitRes = await cleanupOrphanedBelayReviewEnvironments(multiFake.bb, {
        stores: gateRuntime.stores,
        hosts: multiRouter,
        logger: multiLogger,
        retryDelaysMs: [1, 2],
      });
      assert.equal(exitRes.prunedDiskSnapshots, 3);
      assert.equal(multiWarnings.length, 0);
      assert.ok(
        multiDebugs.some(
          (entry) =>
            entry.message.includes("skipped on unavailable host") &&
            entry.meta?.hostId === "host_sample01",
        ),
      );

      host1Error = new Error("EACCES: permission denied");
      const permRes = await cleanupOrphanedBelayReviewEnvironments(multiFake.bb, {
        stores: gateRuntime.stores,
        hosts: multiRouter,
        logger: multiLogger,
        retryDelaysMs: [1, 2],
      });
      assert.equal(permRes.prunedDiskSnapshots, 3);
      assert.equal(multiWarnings.length, 1);
      assert.match(String(multiWarnings[0]?.meta?.error ?? ""), /EACCES/u);

      // 3. Aborting serviceSignal mid-environments.list halts before pruneReviewSnapshots with zero warnings.
      const abortWarnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      let releaseList = () => {};
      const listStarted = new Promise<void>((resolve) => {
        releaseList = resolve;
      });
      let unblockList = () => {};
      const listGate = new Promise<void>((resolve) => {
        unblockList = resolve;
      });
      let abortPruneCalls = 0;
      const abortFake = createFakeBb(dataDir);
      attachFakeBbSdk(abortFake.bb, {
        activeHosts: [{ id: "host_sample01", lifecycle: { phase: "active" } }],
        onListEnvironments: async () => {
          releaseList();
          await listGate;
        },
      });
      const serviceAbort = new AbortController();
      const abortSweepPromise = cleanupOrphanedBelayReviewEnvironments(abortFake.bb, {
        stores: gateRuntime.stores,
        hosts: {
          resolveDefaultHostId: async () => "host_sample01",
          forHost: () =>
            createFakeHost({
              pruneReviewSnapshots: async () => {
                abortPruneCalls += 1;
                return { prunedCount: 1 };
              },
            }),
        },
        logger: {
          debug: () => {},
          info: () => {},
          warn: (message, meta) => abortWarnings.push({ message, meta }),
          error: () => {},
        },
        disposeSignal: serviceAbort.signal,
        retryDelaysMs: [1, 2],
      });
      await listStarted;
      serviceAbort.abort();
      unblockList();
      const abortSweepRes = await abortSweepPromise;
      assert.equal(abortSweepRes.prunedDiskSnapshots, 0);
      assert.equal(abortPruneCalls, 0);
      assert.equal(abortWarnings.length, 0);

      // 4. Concurrent non-dry-run sweeps coalesce via single-flight.
      let sfListCalls = 0;
      let sfPruneCalls = 0;
      const sfFake = createFakeBb(dataDir);
      attachFakeBbSdk(sfFake.bb, {
        activeHosts: [{ id: "host_sample01", lifecycle: { phase: "active" } }],
        onListEnvironments: async () => {
          sfListCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 15));
        },
      });
      const sfDeps = {
        stores: gateRuntime.stores,
        hosts: {
          resolveDefaultHostId: async () => "host_sample01",
          forHost: () =>
            createFakeHost({
              pruneReviewSnapshots: async () => {
                sfPruneCalls += 1;
                await new Promise((resolve) => setTimeout(resolve, 10));
                return { prunedCount: 2 };
              },
            }),
        },
        retryDelaysMs: [1, 2],
      };
      const [sfA, sfB] = await Promise.all([
        cleanupOrphanedBelayReviewEnvironments(sfFake.bb, sfDeps),
        cleanupOrphanedBelayReviewEnvironments(sfFake.bb, sfDeps),
      ]);
      assert.equal(sfListCalls, 1);
      assert.equal(sfPruneCalls, 1);
      assert.equal(sfA.prunedDiskSnapshots, 2);
      assert.equal(sfB.prunedDiskSnapshots, 2);

      // 5. Single-flight signal isolation: Caller A aborting mid-scan must NOT abort Caller B.
      let releaseIsoList = () => {};
      const isoListStarted = new Promise<void>((resolve) => {
        releaseIsoList = resolve;
      });
      let unblockIsoList = () => {};
      const isoListGate = new Promise<void>((resolve) => {
        unblockIsoList = resolve;
      });
      const isoFake = createFakeBb(dataDir);
      const isoSdk = attachFakeBbSdk(isoFake.bb, {
        activeHosts: [{ id: "host_sample01", lifecycle: { phase: "active" } }],
        onListEnvironments: async () => {
          releaseIsoList();
          await isoListGate;
        },
      });
      const isoSnapPath = snapshotPathFor("rvr_iso0001");
      isoSdk.environments.set("env_iso01", {
        id: "env_iso01",
        projectId: PROJECT_ID,
        path: isoSnapPath,
        status: "ready",
        managed: false,
        environmentProviderId: "project-checkout",
        workspaceProvisionType: "unmanaged",
        createdAt: oldCreatedAt,
        lifecycle: { phase: "active" },
        environmentProviderSelection: { inputs: { path: isoSnapPath } },
      });
      let isoListCalls = 0;
      const origIsoList = isoFake.bb.sdk.environments.list.bind(isoFake.bb.sdk.environments);
      Object.assign(isoFake.bb.sdk.environments, {
        list: async (args: Parameters<typeof origIsoList>[0]) => {
          isoListCalls += 1;
          return origIsoList(args);
        },
      });
      const acA = new AbortController();
      const isoDeps = {
        stores: gateRuntime.stores,
        hosts: {
          resolveDefaultHostId: async () => "host_sample01",
          forHost: () =>
            createFakeHost({
              pruneReviewSnapshots: async () => ({ prunedCount: 1 }),
            }),
        },
        retryDelaysMs: [1, 2],
      };
      const callerA = cleanupOrphanedBelayReviewEnvironments(isoFake.bb, {
        ...isoDeps,
        signal: acA.signal,
      });
      const callerB = cleanupOrphanedBelayReviewEnvironments(isoFake.bb, isoDeps);
      await isoListStarted;
      acA.abort();
      const resA = await callerA;
      assert.equal(resA.scanned, 0);
      unblockIsoList();
      const resB = await callerB;
      assert.equal(isoListCalls, 1);
      assert.ok(resB.scanned > 0);
      assert.deepEqual(resB.deletedEnvironmentIds, ["env_iso01"]);
      assert.equal(resB.prunedDiskSnapshots, 1);

      // 6. Dual-stack AggregateError inside TypeError("fetch failed") retries and recovers with 0 warns.
      const aggWarnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
      let aggAttempts = 0;
      const aggFake = createFakeBb(dataDir);
      attachFakeBbSdk(aggFake.bb, {
        activeHosts: [{ id: "host_sample01", lifecycle: { phase: "active" } }],
        overrideEnvironmentsList: async () => {
          aggAttempts += 1;
          if (aggAttempts === 1) {
            const errRefused = Object.assign(new Error("connect ECONNREFUSED ::1:38886"), {
              code: "ECONNREFUSED",
            });
            const errReset = Object.assign(new Error("read ECONNRESET 127.0.0.1:38886"), {
              code: "ECONNRESET",
            });
            throw Object.assign(new TypeError("fetch failed"), {
              cause: new AggregateError([errRefused, errReset], "dual-stack failure"),
            });
          }
          return [];
        },
      });
      const aggRes = await cleanupOrphanedBelayReviewEnvironments(aggFake.bb, {
        stores: gateRuntime.stores,
        hosts: {
          resolveDefaultHostId: async () => "host_sample01",
          forHost: () =>
            createFakeHost({
              pruneReviewSnapshots: async () => ({ prunedCount: 4 }),
            }),
        },
        logger: {
          debug: () => {},
          info: () => {},
          warn: (message, meta) => aggWarnings.push({ message, meta }),
          error: () => {},
        },
        retryDelaysMs: [1, 2],
      });
      assert.equal(aggAttempts, 2);
      assert.equal(aggRes.prunedDiskSnapshots, 4);
      assert.equal(aggWarnings.length, 0);
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
