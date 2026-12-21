import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  BELAY_LOCAL_SCHEMA_VERSION,
  BELAY_SCHEMA_V1_STATEMENTS,
  getBelayToolActionUsage,
} from "../belay-core/core/index.ts";
import { DEFAULT_BELAY_CONFIG, type ArtifactFingerprint } from "../belay-core/domain/index.ts";
import type { SqlDatabaseLike, VerifierPort } from "../belay-core/ports/index.ts";
import { DEFAULT_BELAY_GLOBAL_POLICY, mergeBelayPoliciesMonotonic } from "../lib/bb-policy.ts";
import {
  agentToolCaller,
  uiRpcCaller,
} from "../server/action-router.ts";
import {
  createBbNotificationPort,
  createBbVerifierPort,
} from "../server/bb-adapters.ts";
import {
  applyBelayMigrationsToLocalDb,
  BELAY_BB_META_STATEMENTS,
  BELAY_BB_MIGRATIONS,
  BELAY_BB_V1_FROZEN_STATEMENTS,
  BELAY_BB_V2_STATEMENTS,
  BELAY_BB_V3_E2A_STATEMENTS,
  BELAY_BB_V4_E2B_STATEMENTS,
  BELAY_BB_V5_E3_STATEMENTS,
  BELAY_BB_V6_E4_STATEMENTS,
  BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
} from "../server/bb-sqlite-migrations.ts";
import { applyPolicyConfigOverlay } from "../server/policy-guards.ts";
import {
  belayReviewToolSchema,
  belaySessionToolSchema,
  belayVerifyToolSchema,
  belayWorkspaceToolSchema,
} from "../server/tool-schemas.ts";
import { readSessionBreakerState } from "../server/runtime-breaker.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  ALT_HASH,
  BASE_SHA,
  HEAD_SHA,
  REPO_PATH,
  canonicalTreeContentDigest,
  createFakeBb,
  createFakeClock,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
  createSignalHostRouter,
  makeFingerprint,
  waitFor,
} from "./wave-e1b-helpers.ts";

const REVIEW_ACTOR_RE = /^thr_seat\d{4}$/u;
const WORKTREE_PATH = "/Users/example/acme-app-slice";
const COMMIT_SHA = "3".repeat(40);

interface ThreadSdkCalls {
  readonly sends: Array<{ readonly threadId: string; readonly text: string }>;
  readonly archived: string[];
  readonly stopped: string[];
}

/** Minimal `bb.sdk.threads` surface used by the NotificationPort/VerifierPort bindings. */
function attachThreadSdk(
  bb: BbPluginApi,
  handlers: {
    readonly onSend?: (threadId: string, text: string) => void | Promise<void>;
    readonly onArchive?: (threadId: string) => void;
  } = {},
): ThreadSdkCalls {
  const calls: ThreadSdkCalls = { sends: [], archived: [], stopped: [] };
  const sdk = {
    threads: {
      async send(args: {
        readonly threadId: string;
        readonly input: readonly { readonly text?: string }[];
      }) {
        const text = args.input
          .map((item) => (typeof item.text === "string" ? item.text : ""))
          .join("\n");
        if (handlers.onSend !== undefined) await handlers.onSend(args.threadId, text);
        calls.sends.push({ threadId: args.threadId, text });
      },
      async archive(args: { readonly threadId: string }) {
        handlers.onArchive?.(args.threadId);
        calls.archived.push(args.threadId);
      },
      async stop(args: { readonly threadId: string }) {
        calls.stopped.push(args.threadId);
      },
    },
  };
  Object.assign(bb as unknown as Record<string, unknown>, { sdk });
  return calls;
}

function createArchiveVerifier(
  options: { readonly archiveError?: Error; readonly archiveErrorRef?: { current: Error | null } } = {},
) {
  const base = createFakeVerifier();
  const archived: string[] = [];
  const verifier: VerifierPort = {
    ...base.verifier,
    // BB spawn nonces live in memory only: a restart can never validate them (P0-1).
    tokensSurviveRestart: false,
    async archiveSeat(actorId: string) {
      const failure = options.archiveErrorRef?.current ?? options.archiveError;
      if (failure !== undefined) throw failure;
      archived.push(actorId);
    },
  };
  return { ...base, verifier, archived };
}

function tableColumns(db: SqlDatabaseLike, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function statementHash(statements: readonly string[]): string {
  return createHash("sha256").update(statements.join("\u0000")).digest("hex");
}

function assertSelfHealing(out: string, usageFragment: string): void {
  assert.match(out, /error: INVALID_INPUT/u);
  const usageLines = out.split("\n").filter((line) => line.startsWith("usage: "));
  assert.equal(usageLines.length, 1, `expected exactly one usage line in:\n${out}`);
  assert.ok(
    (usageLines[0] ?? "").includes(usageFragment),
    `usage line "${usageLines[0]}" must contain "${usageFragment}"`,
  );
}

function assertNoUsage(out: string): void {
  assert.equal(out.includes("usage: "), false, `unexpected usage hint in:\n${out}`);
}

describe("Wave L4 append-only SQLite v7 migration", () => {
  it("keeps v1-v6 byte-frozen, appends the 8 v7 statements, and upgrades a legacy DB idempotently", () => {
    assert.equal(BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length, 8);
    assert.deepEqual(
      [...BELAY_BB_V7_LONG_HORIZON_STATEMENTS],
      [
        "ALTER TABLE belay_sessions ADD COLUMN wave_base_sha TEXT",
        "UPDATE belay_sessions SET wave_base_sha = base_sha WHERE wave_base_sha IS NULL AND base_sha IS NOT NULL",
        "ALTER TABLE belay_gate_ledgers ADD COLUMN notified_at INTEGER",
        "ALTER TABLE belay_gate_ledgers ADD COLUMN terminal_handled_at INTEGER",
        "CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_tree\n   ON belay_gate_ledgers(repo_path, tier, tree_content_digest, commands_digest, status)",
        "ALTER TABLE belay_review_rounds ADD COLUMN diff_scope TEXT NOT NULL DEFAULT 'wave' CHECK(diff_scope IN ('wave', 'session', 'explicit'))",
        "ALTER TABLE belay_review_rounds ADD COLUMN notified_at INTEGER",
        "ALTER TABLE belay_review_rounds ADD COLUMN terminal_handled_at INTEGER",
      ],
    );

    // Prefix immutability: v1 → meta → v2 → … → v6 → v7 appear in exact order, byte-for-byte.
    const ordered = [
      BELAY_BB_V1_FROZEN_STATEMENTS,
      BELAY_BB_META_STATEMENTS,
      BELAY_BB_V2_STATEMENTS,
      BELAY_BB_V3_E2A_STATEMENTS,
      BELAY_BB_V4_E2B_STATEMENTS,
      BELAY_BB_V5_E3_STATEMENTS,
      BELAY_BB_V6_E4_STATEMENTS,
      BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
    ];
    let offset = 0;
    for (const block of ordered) {
      assert.deepEqual(
        [...BELAY_BB_MIGRATIONS.slice(offset, offset + block.length)],
        [...block],
      );
      offset += block.length;
    }
    assert.equal(BELAY_BB_MIGRATIONS.length, offset);
    // Only the v7 tail is new: everything before it hashes to the frozen prefix.
    assert.equal(
      statementHash(BELAY_BB_MIGRATIONS.slice(0, offset - BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length)),
      statementHash([
        ...BELAY_BB_V1_FROZEN_STATEMENTS,
        ...BELAY_BB_META_STATEMENTS,
        ...BELAY_BB_V2_STATEMENTS,
        ...BELAY_BB_V3_E2A_STATEMENTS,
        ...BELAY_BB_V4_E2B_STATEMENTS,
        ...BELAY_BB_V5_E3_STATEMENTS,
        ...BELAY_BB_V6_E4_STATEMENTS,
      ]),
    );

    // Legacy v6 database with a real row: v7 backfills wave_base_sha from base_sha.
    const legacy = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        legacy.raw.exec(statement);
      }
      legacy.raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, base_sha, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_l4legacy01", REPO_PATH, "main", "Legacy", "active", HEAD_SHA, 100, 100);
      legacy.raw
        .prepare(
          `INSERT INTO belay_review_rounds
             (round_id, session_id, repo_path, status, isolation_mode, required_seats_json,
              rubric_version, soft_timeout_min, hard_timeout_min, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "rvr_l4legacy01",
          "ses_l4legacy01",
          REPO_PATH,
          "running",
          "snapshot",
          JSON.stringify(["seat-a"]),
          "v1",
          10,
          30,
          100,
          100,
        );

      applyBelayMigrationsToLocalDb(legacy.db, BELAY_BB_MIGRATIONS);
      const waveBase = legacy.raw
        .prepare(`SELECT wave_base_sha FROM belay_sessions WHERE session_id = ?`)
        .get("ses_l4legacy01") as { wave_base_sha: string | null };
      assert.equal(waveBase.wave_base_sha, HEAD_SHA);
      const round = legacy.raw
        .prepare(
          `SELECT diff_scope, notified_at, terminal_handled_at FROM belay_review_rounds WHERE round_id = ?`,
        )
        .get("rvr_l4legacy01") as {
        diff_scope: string;
        notified_at: number | null;
        terminal_handled_at: number | null;
      };
      assert.equal(round.diff_scope, "wave");
      assert.equal(round.notified_at, null);
      assert.equal(round.terminal_handled_at, null);
      for (const column of ["notified_at", "terminal_handled_at"]) {
        assert.ok(tableColumns(legacy.db, "belay_gate_ledgers").has(column));
      }
      assert.ok(tableColumns(legacy.db, "belay_sessions").has("wave_base_sha"));

      // diff_scope CHECK constraint is enforced, not advisory.
      assert.throws(
        () =>
          legacy.raw
            .prepare(`UPDATE belay_review_rounds SET diff_scope = 'bogus' WHERE round_id = ?`)
            .run("rvr_l4legacy01"),
        /CHECK constraint failed/u,
      );

      // Repeated `options.db` startup is idempotent (no hash drift, no duplicate ALTERs).
      applyBelayMigrationsToLocalDb(legacy.db, BELAY_BB_MIGRATIONS);
      const applied = legacy.raw
        .prepare(`SELECT COUNT(*) AS n FROM _belay_local_migrations`)
        .get() as { n: number };
      assert.equal(Number(applied.n), BELAY_BB_MIGRATIONS.length);
    } finally {
      legacy.raw.close();
    }
  });

  it("installs a fresh v7 database through the runtime and matches the mirrored schema version", async () => {
    assert.equal(BELAY_LOCAL_SCHEMA_VERSION, 8);
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-migrate-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Fresh v7", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string; baseSha: string | null; waveBaseSha?: string | null } };
      assert.equal(init.session.baseSha, HEAD_SHA);
      assert.equal(init.session.waveBaseSha, HEAD_SHA);
      for (const column of ["notified_at", "terminal_handled_at"]) {
        assert.ok(tableColumns(db, "belay_gate_ledgers").has(column));
        assert.ok(tableColumns(db, "belay_review_rounds").has(column));
      }
      assert.ok(tableColumns(db, "belay_review_rounds").has("diff_scope"));
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 async gate settle wakeup", () => {
  it("delivers exactly one [belay_gate] wakeup, retries transient IPC throws without re-feeding the breaker, and drops permanent failures", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-gate-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      let sendFailure: Error | null = null;
      const threads = attachThreadSdk(fake.bb, {
        onSend: () => {
          if (sendFailure !== null) throw sendFailure;
        },
      });
      const clock = createFakeClock(1_000);
      let jobSeq = 0;
      const jobFailures = new Map<string, string>();
      const host = createFakeHost({
        hostJobStart: async () => {
          jobSeq += 1;
          return { jobId: `job_l4_${jobSeq}` };
        },
        hostJobStatus: async ({ jobId }) => {
          const excerpt = jobFailures.get(jobId);
          const failed = excerpt !== undefined;
          return {
            jobId,
            ledgerId: "gtl_l4_gate",
            status: failed ? "failed" : "passed",
            progressPct: 100,
            exitCode: failed ? 1 : 0,
            outputTail: failed ? excerpt : "ok",
            startedAt: 100,
            finishedAt: 200,
            timedOut: false,
            commandResults: [
              {
                command: "npm test",
                exitCode: failed ? 1 : 0,
                durationMs: 100,
                timedOut: false,
                failureExcerpt: failed ? excerpt : null,
              },
            ],
          };
        },
      });
      const signalRouter = createSignalHostRouter(host);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        hosts: signalRouter.router,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        {
          title: "Async gate wakeup",
          repoPath: REPO_PATH,
          projectId: "proj_sample0001",
          threadId: "thr_parent001",
        },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;

      const interactive = () => {
        const row = runtime.stores.loop.getLoopState(sessionId, "interactive");
        return row === null
          ? null
          : (JSON.parse(row.stateJson) as {
              status: string;
              consecutiveSameErrorCount: number;
              totalIterations: number;
            });
      };

      const startAsyncGate = async () => {
        const res = await runtime.gates.run({
          sessionId,
          repoPath: REPO_PATH,
          tier: "fast",
          waitSec: 0,
        });
        assert.equal(res.ledger.status, "running");
        assert.equal(res.asyncWakeup, true);
        return res.ledger;
      };

      const finishGate = async (ledgerId: string, jobId: string, excerpt: string) => {
        jobFailures.set(jobId, excerpt);
        signalRouter.emitSignal("jobProgress", {
          hostId: "host_local",
          payload: {
            jobId,
            ledgerId,
            phase: "finished",
            at: clock.clock.nowMs(),
            status: "failed",
          },
        });
        await waitFor(
          () =>
            runtime.stores.workspace.getGateLedger(ledgerId)?.status === "failed" &&
            runtime.stores.workspace.getGateLedger(ledgerId)?.terminalHandledAt !== null,
          `async gate ${ledgerId} settlement`,
        );
      };

      // 1. One real failure → exactly one [belay_gate] wakeup and exactly one breaker feed.
      const gateA = await startAsyncGate();
      await finishGate(gateA.ledgerId, gateA.jobId ?? "", "boom-a");
      await waitFor(() => threads.sends.length === 1, "first [belay_gate] wakeup");
      assert.equal(threads.sends.length, 1);
      assert.equal(threads.sends[0]?.threadId, "thr_parent001");
      assert.match(threads.sends[0]?.text ?? "", /\[belay_gate\]/u);
      assert.equal(interactive()?.status, "CLOSED");
      assert.equal(interactive()?.consecutiveSameErrorCount, 1);

      // Repeated reconciliation of the same terminal gate must not re-notify or re-feed.
      await runtime.lifecycle.reconcileGate({
        sessionId,
        ledgerId: gateA.ledgerId,
        hostId: "host_local",
      });
      assert.equal(threads.sends.length, 1);
      assert.equal(interactive()?.totalIterations, 1);

      // 2. Transient transport throw releases `notified_at`; the retry delivers exactly once more
      //    and NEVER re-feeds the breaker (still CLOSED with a single same-error observation).
      sendFailure = new Error("ipc transport reset");
      const gateB = await startAsyncGate();
      await finishGate(gateB.ledgerId, gateB.jobId ?? "", "boom-b");
      await waitFor(
        () =>
          runtime.stores.workspace.getGateLedger(gateB.ledgerId)?.terminalHandledAt !== null &&
          runtime.stores.workspace.getGateLedger(gateB.ledgerId)?.notifiedAt === null,
        "transient notify release",
      );
      assert.equal(threads.sends.length, 1);
      assert.equal(interactive()?.consecutiveSameErrorCount, 1);
      sendFailure = null;
      const retried = await runtime.lifecycle.reconcileGate({
        sessionId,
        ledgerId: gateB.ledgerId,
        hostId: "host_local",
      });
      assert.equal(retried.notified, true);
      assert.equal(threads.sends.length, 2);
      assert.match(threads.sends[1]?.text ?? "", /\[belay_gate\]/u);
      assert.equal(interactive()?.consecutiveSameErrorCount, 1);
      assert.equal(interactive()?.status, "CLOSED");

      // 3. Permanent missing-thread failure keeps the claim and never retries.
      sendFailure = new Error("thread_not_found");
      const gateC = await startAsyncGate();
      await finishGate(gateC.ledgerId, gateC.jobId ?? "", "boom-c");
      await waitFor(
        () => runtime.stores.workspace.getGateLedger(gateC.ledgerId)?.terminalHandledAt !== null,
        "permanent notify claim",
      );
      const permanent = await runtime.lifecycle.reconcileGate({
        sessionId,
        ledgerId: gateC.ledgerId,
        hostId: "host_local",
      });
      assert.equal(permanent.notified, false);
      assert.equal(threads.sends.length, 2);
      assert.equal(interactive()?.consecutiveSameErrorCount, 1);

      // 4. A synchronous gate_run already claims both `notified_at` and `terminal_handled_at`,
      //    so a follow-up reconcile emits zero duplicate wakeups.
      sendFailure = null;
      const sync = await runtime.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        waitSec: 2,
      });
      assert.equal(sync.ledger.status, "passed");
      assert.equal(sync.asyncWakeup, false);
      await runtime.lifecycle.reconcileGate({
        sessionId,
        ledgerId: sync.ledger.ledgerId,
        hostId: "host_local",
      });
      assert.equal(threads.sends.length, 2);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 async review settle wakeup", () => {
  it("delivers exactly one [belay_review] wakeup, archives terminal seats per policy, and cleans seat authorization", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-review-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const clock = createFakeClock(5_000);
      const { verifier, archived } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        {
          title: "Async review wakeup",
          repoPath: REPO_PATH,
          projectId: "proj_sample0001",
          threadId: "thr_parent001",
        },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;

      const started = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [
          { seatKey: "seat-a", providerId: "pi", model: "auto" },
          { seatKey: "seat-b", providerId: "codex", model: "auto" },
        ],
        isolationMode: "snapshot",
        softTimeoutMin: 10,
        hardTimeoutMin: 30,
      });
      const seatA = runtime.stores.review.getSeat(started.round.roundId, "seat-a");
      const seatB = runtime.stores.review.getSeat(started.round.roundId, "seat-b");
      assert.ok(seatA?.actorId && seatB?.actorId);
      assert.match(seatA.actorId, REVIEW_ACTOR_RE);
      assert.match(seatB.actorId, REVIEW_ACTOR_RE);

      // Seat A submits while seat B is still running: round stays running, no wakeup yet.
      const first = await runtime.submitSeatFromTool(seatA.actorId, {
        roundId: started.round.roundId,
        seatKey: "seat-a",
        verdict: "pass",
        summary: "No defects in slice A",
        findings: [],
        closures: [],
      });
      assert.equal(first.roundStatus, "running");
      assert.equal(threads.sends.length, 0);

      // A settled seat thread is no longer treated as an authorized review seat: idling on it
      // must fall through to the non-intrusive main-thread attention reminder.
      runtime.stores.ledger.appendEvent({
        eventId: runtime.hash.randomId("evt"),
        sessionId,
        eventType: "protected_violation",
        payload: { paths: [".belay/config.json"] },
        nowMs: clock.clock.nowMs(),
      });
      const meta = runtime.metaStore.getSessionMeta(sessionId);
      assert.ok(meta);
      runtime.metaStore.upsertSessionMeta({ ...meta, originThreadId: seatA.actorId });
      fake.emit("thread.idle", { thread: { id: seatA.actorId } });
      await waitFor(
        () =>
          fake.published.some(
            (entry) => (entry.payload as { kind?: string }).kind === "attention",
          ),
        "main-thread attention after seat terminal",
      );
      // Restore the real origin thread before the round settles.
      runtime.metaStore.upsertSessionMeta({ ...meta, originThreadId: "thr_parent001" });
      // The still-running seat B keeps seat semantics (idle fails the seat, no attention).
      fake.emit("thread.idle", { thread: { id: seatB.actorId } });
      await waitFor(
        () => runtime.stores.review.getRound(started.round.roundId)?.status === "failed",
        "seat B idle settlement",
      );
      await waitFor(
        () => runtime.stores.review.getRound(started.round.roundId)?.terminalHandledAt != null,
        "round terminal settlement",
      );

      // Exactly one [belay_review] wakeup for the one real terminal transition.
      await waitFor(() => threads.sends.length === 1, "review wakeup");
      assert.equal(threads.sends.length, 1);
      assert.match(threads.sends[0]?.text ?? "", /\[belay_review\]/u);
      assert.equal(threads.sends[0]?.threadId, "thr_parent001");
      // Default `autoArchiveReviewSeats: "all"` archives every terminal seat exactly once.
      assert.deepEqual([...archived].sort(), [seatA.actorId, seatB.actorId].sort());

      // Idempotent settlement: repeated calls never replay archive or wakeups.
      await runtime.lifecycle.onReviewRoundSettled(started.round.roundId);
      await runtime.lifecycle.onReviewRoundSettled(started.round.roundId);
      assert.equal(threads.sends.length, 1);
      assert.equal(archived.length, 2);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("honors autoArchiveReviewSeats clean_only/never and swallows archive failures", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-archive-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const archiveErrorRef = { current: new Error("BB archived-thread refused") as Error | null };
      const { verifier, archived } = createArchiveVerifier({ archiveErrorRef });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Archive policy", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { autoArchiveReviewSeats: "clean_only" },
        },
        uiRpcCaller(true),
      );
      assert.equal(
        runtime.getEffectivePolicy("proj_sample0001").autoArchiveReviewSeats,
        "clean_only",
      );

      // A failed (dirty) round is NOT archived under `clean_only`, and an archive failure must
      // never turn a recorded verdict into an error.
      const failing = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const failingSeat = runtime.stores.review.getSeat(failing.round.roundId, "seat-a");
      assert.ok(failingSeat?.actorId);
      const submitted = await runtime.submitSeatFromTool(failingSeat.actorId, {
        roundId: failing.round.roundId,
        seatKey: "seat-a",
        verdict: "fail",
        summary: "Found a real defect",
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
      assert.equal(submitted.roundStatus, "failed");
      assert.equal(archived.length, 0);

      // `clean_only` DOES attempt to archive a clean (passed) round — the failure is surfaced
      // as a settlement warning, never as a tool error.
      const cleanOnlyInit = (await runtime.executeAction(
        "session.init",
        { title: "Archive clean-only", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const cleanOnlyRound = await runtime.reviews.start({
        sessionId: cleanOnlyInit.session.sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-d", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seatD = runtime.stores.review.getSeat(cleanOnlyRound.round.roundId, "seat-d");
      assert.ok(seatD?.actorId);
      const cleanOnlySettled = await runtime.submitSeatFromTool(seatD.actorId, {
        roundId: cleanOnlyRound.round.roundId,
        seatKey: "seat-d",
        verdict: "pass",
        summary: "Clean slice",
        findings: [],
        closures: [],
      });
      assert.equal(cleanOnlySettled.roundStatus, "passed");
      assert.ok(
        cleanOnlySettled.warnings.some((warning) => /Failed to archive review seat/u.test(warning)),
        `clean_only must archive clean rounds, got ${JSON.stringify(cleanOnlySettled.warnings)}`,
      );
      // From here on archival succeeds.
      archiveErrorRef.current = null;

      // Fresh session so the clean round has no inherited open blocking findings.
      const cleanInit = (await runtime.executeAction(
        "session.init",
        { title: "Archive clean", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const cleanSessionId = cleanInit.session.sessionId;
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { autoArchiveReviewSeats: "all" },
        },
        uiRpcCaller(true),
      );
      const cleanRound = await runtime.reviews.start({
        sessionId: cleanSessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-b", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat2 = runtime.stores.review.getSeat(cleanRound.round.roundId, "seat-b");
      assert.ok(seat2?.actorId);
      const settled = await runtime.submitSeatFromTool(seat2.actorId, {
        roundId: cleanRound.round.roundId,
        seatKey: "seat-b",
        verdict: "pass",
        summary: "Clean slice",
        findings: [],
        closures: [],
      });
      assert.equal(settled.roundStatus, "passed");
      assert.equal(settled.warnings.length, 0);
      assert.deepEqual(archived, [seat2.actorId]);

      const neverInit = (await runtime.executeAction(
        "session.init",
        { title: "Archive never", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { autoArchiveReviewSeats: "never" },
        },
        uiRpcCaller(true),
      );
      const archivedBeforeNever = archived.length;
      const neverRound = await runtime.reviews.start({
        sessionId: neverInit.session.sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-c", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat3 = runtime.stores.review.getSeat(neverRound.round.roundId, "seat-c");
      assert.ok(seat3?.actorId);
      await runtime.submitSeatFromTool(seat3.actorId, {
        roundId: neverRound.round.roundId,
        seatKey: "seat-c",
        verdict: "pass",
        summary: "Clean slice",
        findings: [],
        closures: [],
      });
      assert.equal(archived.length, archivedBeforeNever);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 startup reconciliation", () => {
  it("fails dead-token review rounds immediately and recovers running host gates", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-restart-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const clock = createFakeClock(1_000);
      const first = createArchiveVerifier();
      const runtime1 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier: first.verifier,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime1.executeAction(
        "session.init",
        {
          title: "Restart reconcile",
          repoPath: REPO_PATH,
          projectId: "proj_sample0001",
          threadId: "thr_parent001",
        },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const started = await runtime1.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const preRestartSeat = runtime1.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.ok(preRestartSeat?.actorId);

      // A gate job stays running across the restart and is recoverable by the new host process.
      const runningGate = await runtime1.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        waitSec: 0,
      });
      assert.equal(runningGate.ledger.status, "running");

      runtime1.dispose();

      const second = createArchiveVerifier();
      const runtime2 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier: second.verifier,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const result = await runtime2.reconcileRunning({ hostId: "host_local" });
      assert.ok(result.roundsSettled >= 1);
      assert.ok(result.gates >= 1);

      const failedRound = runtime2.stores.review.getRound(started.round.roundId);
      assert.equal(failedRound?.status, "failed");
      assert.match(failedRound?.summary ?? "", /Server restarted — review seat token invalidated\./u);
      assert.notEqual(failedRound?.terminalHandledAt ?? null, null);
      // Actors stopped in the NEW process, previously-issued nonce cleared in the ledger.
      assert.ok(second.stops.includes(preRestartSeat.actorId));
      const staleSeat = runtime2.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.equal(staleSeat?.nonceHash, null);
      // Exactly one [belay_review] wakeup for the reconciled round (the recovered gate
      // independently emits its own single [belay_gate] wakeup).
      await waitFor(
        () => threads.sends.some((send) => send.text.includes("[belay_review]")),
        "restart review wakeup",
      );
      const reviewSends = threads.sends.filter((send) => send.text.includes("[belay_review]"));
      assert.equal(reviewSends.length, 1);
      const gateSends = threads.sends.filter((send) => send.text.includes("[belay_gate]"));
      assert.equal(gateSends.length, 1);
      const recoveredGate = runtime2.stores.workspace.getGateLedger(runningGate.ledger.ledgerId);
      assert.equal(recoveredGate?.status, "passed");
      runtime2.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 P0-2 seat submission exemption", () => {
  it("lets submitSeatFromTool succeed while the interactive breaker is TRIPPED", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-p02-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const { verifier } = createArchiveVerifier();
      const clock = createFakeClock(1_000);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "P0-2 exemption", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const started = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat = runtime.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.ok(seat?.actorId);

      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "interactive",
        stateJson: JSON.stringify({
          status: "TRIPPED",
          lastProgressDigest: null,
          seenProgressDigests: [],
          seenFailedKeys: [],
          passedScenarioIds: [],
          everPassedScenarioIds: [],
          lastErrorSignature: "gate_failed",
          consecutiveNoProgressCount: 0,
          consecutiveSameErrorCount: 3,
          tripReason: "REPEATED_ERROR_LIMIT",
          tripDetail: "third identical failure",
          totalIterations: 3,
          updatedAt: 10,
        }),
        updatedAt: 10,
      });
      await assert.rejects(
        () => runtime.reviews.start({
          sessionId,
          repoPath: REPO_PATH,
          seats: [{ seatKey: "seat-b", providerId: "pi", model: "auto" }],
        }),
        (err: { code?: string }) => err.code === "CIRCUIT_BREAKER_TRIPPED",
      );
      const submitted = await runtime.submitSeatFromTool(seat.actorId, {
        roundId: started.round.roundId,
        seatKey: "seat-a",
        verdict: "pass",
        summary: "Evidence must always be recordable",
        findings: [],
        closures: [],
      });
      assert.equal(submitted.roundStatus, "passed");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 healthy long-horizon workflow", () => {
  it("runs fast → review → P1 → uncommitted fix → zero-instruction re-review → commit → milestone → finish without a false trip", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-flow-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      let treeSha = BASE_SHA;
      const fingerprint = (): ArtifactFingerprint => makeFingerprint({ treeSha });
      const host = createFakeHost({
        captureFingerprint: async () => fingerprint(),
        createReviewSnapshot: async ({ roundId }) => ({
          snapshotPath: `/Users/example/.bb/snapshots/${roundId}`,
          headSha: HEAD_SHA,
          snapshotTreeSha: treeSha,
          snapshotDigest: ALT_HASH,
          snapshotTreeContentDigest: canonicalTreeContentDigest(fingerprint()),
          skippedUntrackedCount: 0,
        }),
        localCommit: async ({ paths }) => ({
          sha: COMMIT_SHA,
          parentSha: BASE_SHA,
          paths: paths ? [...paths] : ["src/index.ts"],
        }),
        runRegisteredProducer: async () => ({
          exitCode: 0,
          timedOut: false,
          durationMs: 42,
          report: { controlPassed: true, checks: { "smoke-ok": true } },
          artifactDigest: ALT_HASH,
          preFp: fingerprint(),
          postFp: fingerprint(),
          drifted: false,
        }),
      });
      const { verifier } = createArchiveVerifier();
      const clock = createFakeClock(2_000);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        verifier,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        {
          title: "Long horizon",
          repoPath: REPO_PATH,
          projectId: "proj_sample0001",
          threadId: "thr_parent001",
        },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      await runtime.executeAction(
        "scenario.add",
        {
          sessionId,
          scenarioId: "scn-l4",
          title: "Acceptance smoke",
          expectedProducer: "e2e-smoke",
          requiredChecks: ["smoke-ok"],
        },
        agentToolCaller({}),
      );
      assert.equal(
        ((await runtime.executeAction(
          "accept.run",
          { sessionId, scenarioId: "scn-l4" },
          agentToolCaller({}),
        )) as { verdict: string }).verdict,
        "PASS",
      );

      const breaker = () => readSessionBreakerState(runtime.stores, sessionId, clock.clock.nowMs());
      const assertNeverTripped = (step: string) => {
        assert.notEqual(breaker().status, "TRIPPED", `breaker tripped at ${step}`);
      };

      // Wave 1: fast gate then a blind review that surfaces one real P1.
      const fast = await runtime.gates.run({ sessionId, repoPath: REPO_PATH, tier: "fast" });
      assert.equal(fast.ledger.status, "passed");
      assertNeverTripped("fast gate");

      const round1 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat1 = runtime.stores.review.getSeat(round1.round.roundId, "seat-a");
      assert.ok(seat1?.actorId);
      const submitted1 = await runtime.submitSeatFromTool(seat1.actorId, {
        roundId: round1.round.roundId,
        seatKey: "seat-a",
        verdict: "fail",
        summary: "One blocking defect",
        findings: [
          {
            defectClass: "correctness",
            severity: "P1",
            title: "Missing guard",
            detail: "The fast path skips the guard clause.",
            file: "src/index.ts",
            line: 12,
          },
        ],
        closures: [],
      });
      assert.equal(submitted1.roundStatus, "failed");
      assert.equal(submitted1.openBlocking, 1);
      assertNeverTripped("first review");
      const findings = runtime.stores.review.listFindings({ sessionId });
      assert.equal(findings.length, 1);
      const blockingKey = findings[0]?.findingKey ?? "";
      assert.ok(blockingKey.length > 0);

      // Uncommitted fix changes the tree digest (worktreeTreeSha anchor); the PASS receipt must be
      // refreshed on the new tree, exactly as a real long-horizon wave requires.
      treeSha = "4".repeat(40);
      const reaccept = (await runtime.executeAction(
        "accept.run",
        { sessionId, scenarioId: "scn-l4" },
        agentToolCaller({}),
      )) as { verdict: string };
      assert.equal(reaccept.verdict, "PASS");
      const round2 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        // Zero-instruction re-review: server-injected <ledger_open_findings> only.
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat2 = runtime.stores.review.getSeat(round2.round.roundId, "seat-a");
      assert.ok(seat2?.actorId);
      const submitted2 = await runtime.submitSeatFromTool(seat2.actorId, {
        roundId: round2.round.roundId,
        seatKey: "seat-a",
        verdict: "pass",
        summary: "Guard added; no defects",
        findings: [],
        closures: [
          {
            findingKey: blockingKey,
            proof: "Guard clause added at src/index.ts:12 and covered by the new unit test.",
          },
        ],
      });
      assert.equal(submitted2.roundStatus, "passed");
      assert.equal(submitted2.openBlocking, 0);
      assertNeverTripped("re-review");

      // Guarded commit advances `waveBaseSha` beyond the original base.
      const fast2 = await runtime.gates.run({ sessionId, repoPath: REPO_PATH, tier: "fast" });
      assert.equal(fast2.ledger.status, "passed");
      const committed = await runtime.workspace.commit({
        sessionId,
        repoPath: REPO_PATH,
        message: "fix: restore the guard clause",
      });
      assert.equal(committed.commit.sha, COMMIT_SHA);
      assert.equal(runtime.stores.ledger.getSessionById(sessionId)?.waveBaseSha, COMMIT_SHA);
      assertNeverTripped("guarded commit");

      // Milestone gate closes the wave; the finish tier is satisfied on the current tree.
      const milestone = await runtime.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "milestone",
      });
      assert.equal(milestone.ledger.status, "passed");
      const finished = (await runtime.executeAction(
        "session.finish",
        { sessionId, status: "completed" },
        agentToolCaller({}),
      )) as { session: { status: string } };
      assert.equal(finished.session.status, "completed");
      assertNeverTripped("finish");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 review diff scope and untrusted-guidance warnings", () => {
  it("passes diffScope through and surfaces UNTRUSTED_INSTRUCTIONS_NO_P0_P1_CLOSURE for open blocking findings", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-diffscope-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const { verifier } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Diff scope", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;

      // Wave-scoped review produces one open P1 blocker.
      const round1 = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat1 = runtime.stores.review.getSeat(round1.round.roundId, "seat-a");
      assert.ok(seat1?.actorId);
      await runtime.submitSeatFromTool(seat1.actorId, {
        roundId: round1.round.roundId,
        seatKey: "seat-a",
        verdict: "fail",
        summary: "Blocker reported",
        findings: [
          {
            defectClass: "correctness",
            severity: "P1",
            title: "Blocker",
            detail: "Blocker detail for warning coverage.",
          },
        ],
        closures: [],
      });

      const reviewTool = fake.tools.get("belay_review");
      assert.ok(reviewTool);
      const out = await reviewTool.execute(
        {
          action: "start",
          sessionId,
          diffScope: "session",
          seats: [
            {
              seatKey: "seat-a",
              providerId: "pi",
              model: "auto",
              instructions: "Focus on the parser rewrite.",
            },
          ],
        },
        { threadId: "thr_parent001", projectId: "proj_sample0001", signal: new AbortController().signal },
      );
      assert.match(out, /diffScope: session/u);
      assert.match(out, /warning: UNTRUSTED_INSTRUCTIONS_NO_P0_P1_CLOSURE/u);
      const latestRound = runtime.stores.review
        .listRounds(sessionId)
        .find((round) => round.diffScope === "session");
      assert.ok(latestRound, "diffScope=session must be persisted server-side");

      // Wave-scoped default stays `wave`.
      const waveRound = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-b", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      assert.equal(
        runtime.stores.review.getRound(waveRound.round.roundId)?.diffScope,
        "wave",
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 resume capsule signoff and wave base", () => {
  it("renders signoff: none before human approval, approved after, plus wave_base", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-resume-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Resume capsule", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const sessionTool = fake.tools.get("belay_session");
      assert.ok(sessionTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "proj_sample0001",
        signal: new AbortController().signal,
      };
      const concise = await sessionTool.execute(
        { action: "resume", sessionId, format: "concise" },
        ctx,
      );
      assert.match(concise, /signoff: none/u);
      assert.match(concise, new RegExp(`wave_base: ${HEAD_SHA.slice(0, 12)}`, "u"));

      await runtime.executeAction(
        "session.approve_signoff",
        { sessionId, note: "Reviewed the guarded commit" },
        uiRpcCaller(true),
      );
      const approved = await sessionTool.execute({ action: "resume", sessionId }, ctx);
      assert.match(approved, /signoff: approved/u);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 self-healing ACI", () => {
  it("adds exactly one usage line to every 4+1 tool validation failure and none to runtime errors", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-aci-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const { verifier } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "ACI", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const ctx = {
        threadId: "thr_parent001",
        projectId: "proj_sample0001",
        signal: new AbortController().signal,
      };
      const run = async (tool: string, payload: unknown): Promise<string> => {
        const registered = fake.tools.get(tool);
        assert.ok(registered, `tool ${tool} not registered`);
        return await registered.execute(payload, ctx);
      };

      // belay_session: missing action → tool-level action list.
      const sessionNoAction = await run("belay_session", {});
      assertSelfHealing(sessionNoAction, 'belay_session(action="init"');
      // belay_session: unknown action → same tool-level action list.
      const sessionUnknown = await run("belay_session", { action: "bogus" });
      assertSelfHealing(sessionUnknown, 'belay_session(action="init"');
      // belay_session(finish) must self-heal with `status=`, never the retired `finishStatus=`.
      const sessionFinish = await run("belay_session", { action: "finish", sessionId });
      assertSelfHealing(sessionFinish, 'belay_session(action="finish", status="completed"');
      assert.equal(sessionFinish.includes("finishStatus"), false);

      // belay_verify: missing tier for gate_run.
      assertSelfHealing(
        await run("belay_verify", { action: "gate_run", sessionId }),
        'belay_verify(action="gate_run"',
      );
      // belay_review: cancel without roundId.
      assertSelfHealing(
        await run("belay_review", { action: "cancel", sessionId }),
        'belay_review(action="cancel"',
      );
      // belay_workspace: commit without message.
      assertSelfHealing(
        await run("belay_workspace", { action: "commit", sessionId }),
        'belay_workspace(action="commit"',
      );
      // belay_submit_review: schema-invalid payload.
      assertSelfHealing(
        await run("belay_submit_review", { roundId: "rvr_sample0001" }),
        "belay_submit_review(roundId",
      );

      // Non-validation runtime failures never carry a usage hint.
      assertNoUsage(
        await run("belay_session", { action: "status", sessionId: "ses_missing01" }),
      );
      assert.equal(threads.sends.length, 0);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 monotonic policy overlay and linked worktrees", () => {
  it("tightens every new policy field monotonically and resolves project policy for linked worktree paths", async () => {
    // Global floors: strictest tiers + scenario ratchet + auto-close opt-in.
    const global = {
      ...DEFAULT_BELAY_GLOBAL_POLICY,
      commitGateTier: "milestone" as const,
      finishGateTier: "milestone" as const,
      requireAcceptanceScenarios: true,
      autoArchiveReviewSeats: "all" as const,
      notifyParentOnAsyncSettle: true,
      minBlockingSeverity: "P1" as const,
      maxDisproveRoundsPerFinding: 2,
      allowAutoCloseDisprovedP1: true,
    };
    const loosened = mergeBelayPoliciesMonotonic(global, {
      commitGateTier: "none",
      finishGateTier: "fast",
      requireAcceptanceScenarios: false,
      autoArchiveReviewSeats: "never",
      notifyParentOnAsyncSettle: false,
      minBlockingSeverity: "P0",
      maxDisproveRoundsPerFinding: 5,
      allowAutoCloseDisprovedP1: false,
    });
    assert.equal(loosened.commitGateTier, "milestone");
    assert.equal(loosened.finishGateTier, "milestone");
    assert.equal(loosened.requireAcceptanceScenarios, true);
    // Operational preferences follow the project overlay verbatim.
    assert.equal(loosened.autoArchiveReviewSeats, "never");
    assert.equal(loosened.notifyParentOnAsyncSettle, false);
    assert.equal(loosened.minBlockingSeverity, "P1");
    assert.equal(loosened.maxDisproveRoundsPerFinding, 2);
    assert.equal(loosened.allowAutoCloseDisprovedP1, false);

    const tightened = mergeBelayPoliciesMonotonic(
      { ...DEFAULT_BELAY_GLOBAL_POLICY, commitGateTier: "none", finishGateTier: "fast" },
      { commitGateTier: "fast", finishGateTier: "milestone", requireAcceptanceScenarios: true },
    );
    assert.equal(tightened.commitGateTier, "fast");
    assert.equal(tightened.finishGateTier, "milestone");
    assert.equal(tightened.requireAcceptanceScenarios, true);

    // Config overlay: `.belay/config.json` floors are only ever tightened.
    const overlaid = applyPolicyConfigOverlay(
      {
        dirty: false,
        config: {
          ...DEFAULT_BELAY_CONFIG,
          commitGateTier: "none",
          finishGateTier: "fast",
          requireAcceptanceScenarios: false,
          autoArchiveReviewSeats: "never",
          notifyParentOnAsyncSettle: false,
          gates: { fast: ["npm test"] },
        },
      },
      { ...global, gates: { fast: ["npm run lint"], milestone: ["npm run check"], holdout: [] } },
    );
    assert.equal(overlaid.config.commitGateTier, "milestone");
    assert.equal(overlaid.config.finishGateTier, "milestone");
    assert.equal(overlaid.config.requireAcceptanceScenarios, true);
    assert.equal(overlaid.config.autoArchiveReviewSeats, "all");
    assert.equal(overlaid.config.notifyParentOnAsyncSettle, true);
    assert.deepEqual(overlaid.config.gates.fast, ["npm test", "npm run lint"]);
    assert.deepEqual(overlaid.config.gates.milestone, ["npm run check"]);
    // A dirty protected config is never overlaid (Core fails closed on it instead).
    const dirty = { dirty: true, config: DEFAULT_BELAY_CONFIG };
    assert.equal(applyPolicyConfigOverlay(dirty, global), dirty);

    // Linked worktree paths inherit the exact project policy.
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-worktree-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const host = createFakeHost({
        loadTrustedConfig: async () => ({ dirty: false, config: DEFAULT_BELAY_CONFIG }),
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Worktree policy", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { finishGateTier: "milestone", requireAcceptanceScenarios: true },
        },
        uiRpcCaller(true),
      );
      runtime.stores.workspace.putWorktree({
        worktreeId: "wtr_l4slice0001",
        sessionId,
        repoPath: REPO_PATH,
        label: "slice",
        branch: "belay/slice",
        worktreePath: WORKTREE_PATH,
        baseSha: BASE_SHA,
        headSha: null,
        status: "active",
        createdAt: 100,
        updatedAt: 100,
      });
      assert.equal(
        runtime.metaStore.findLatestProjectIdByRepoPath(WORKTREE_PATH),
        "proj_sample0001",
      );
      const trusted = await runtime.hosts
        .forHost("host_local")
        .loadTrustedConfig({ repoPath: WORKTREE_PATH });
      assert.equal(trusted.config.finishGateTier, "milestone");
      assert.equal(trusted.config.requireAcceptanceScenarios, true);
      // Same repo path still resolves directly.
      assert.equal(runtime.metaStore.findLatestProjectIdByRepoPath(REPO_PATH), "proj_sample0001");
      assert.equal(runtime.metaStore.findLatestProjectIdByRepoPath("/Users/example/unknown"), null);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 BB port bindings", () => {
  it("exposes tokensSurviveRestart=false, archives seats idempotently, and classifies notify failures", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-ports-"));
    const { raw } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      let archiveMode: "ok" | "missing" | "boom" = "ok";
      const threads = attachThreadSdk(fake.bb, {
        onArchive: () => {
          if (archiveMode === "missing") throw new Error("thread_not_found");
          if (archiveMode === "boom") throw new Error("unexpected archive failure");
        },
      });
      const verifier = createBbVerifierPort(fake.bb);
      assert.equal(verifier.tokensSurviveRestart, false);
      assert.ok(verifier.archiveSeat);
      await verifier.archiveSeat?.("thr_seat0001");
      assert.deepEqual(threads.archived, ["thr_seat0001"]);
      archiveMode = "missing";
      await verifier.archiveSeat?.("thr_seat0002");
      archiveMode = "boom";
      await assert.rejects(() => verifier.archiveSeat?.("thr_seat0003") as Promise<void>, /archive failure/u);

      const metaStore = {
        getSessionMeta: (sessionId: string) =>
          sessionId === "ses_sample0001"
            ? { originThreadId: "thr_parent001" }
            : sessionId === "ses_sample0002"
              ? { originThreadId: "thr_seat0009" }
              : null,
      };
      const published: Array<string | null | undefined> = [];
      const notifier = createBbNotificationPort(fake.bb, {
        metaStore: metaStore as never,
        notify: (sessionId) => published.push(sessionId),
        isAuthorizedSeatThread: (threadId) => threadId === "thr_seat0009",
      });
      const event = {
        kind: "gate_settled" as const,
        sessionId: "ses_sample0001",
        entityId: "gtl_sample0001",
        status: "passed",
        auditStatus: "verified" as const,
        summary: "Gate settled",
        nextHint: "proceed",
        logPath: null,
        formattedText: "[belay_gate] gtl_sample0001 tier=fast status=passed",
      };
      assert.equal(await notifier.notifyParent(event), undefined);
      assert.equal(threads.sends.length, 1);
      assert.equal(threads.sends[0]?.threadId, "thr_parent001");
      assert.match(threads.sends[0]?.text ?? "", /\[belay_gate\]/u);
      assert.deepEqual(published, ["ses_sample0001"]);

      // No origin thread → permanent drop (claim stays), UI still refreshed.
      const dropped = await notifier.notifyParent({ ...event, sessionId: "ses_sample0003" });
      assert.deepEqual(dropped, { permanentFailure: true });
      assert.deepEqual(published, ["ses_sample0001", "ses_sample0003"]);
      // Origin thread is an authorized review seat → permanent drop.
      const seatDropped = await notifier.notifyParent({ ...event, sessionId: "ses_sample0002" });
      assert.deepEqual(seatDropped, { permanentFailure: true });
      // Transient IPC error → rethrow so Core releases `notified_at` for a bounded retry.
      threads.sends.length = 0;
      Object.assign(fake.bb as unknown as Record<string, unknown>, {
        sdk: {
          threads: {
            async send() {
              throw new Error("ipc transport reset");
            },
          },
        },
      });
      await assert.rejects(() => notifier.notifyParent(event), /ipc transport reset/u);
      assert.equal(threads.sends.length, 0);
      raw.close();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 host-offline degradation", () => {
  it("falls back to a ledger-only audit that never claims verified", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-offline-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost({
          captureFingerprint: async () => {
            throw new Error("host offline");
          },
        }),
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Offline", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const detail = (await runtime.executeAction(
        "session.status",
        { sessionId: init.session.sessionId },
        agentToolCaller({}),
      )) as { audit: { auditStatus: string; hostOffline?: boolean } };
      assert.equal(detail.audit.hostOffline, true);
      assert.notEqual(detail.audit.auditStatus, "verified");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Wave L4 blind-review remediation (dual-seat P1/P2/P3 fixes)
// ---------------------------------------------------------------------------

const BREAKER_ROW = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    status: "CLOSED",
    lastProgressDigest: null,
    seenProgressDigests: [],
    seenFailedKeys: [],
    passedScenarioIds: [],
    everPassedScenarioIds: [],
    lastErrorSignature: null,
    consecutiveNoProgressCount: 0,
    consecutiveSameErrorCount: 0,
    tripReason: null,
    tripDetail: null,
    totalIterations: 0,
    updatedAt: 1,
    ...overrides,
  });

describe("Wave L4 remediation — breaker fail-closed", () => {
  it("does not let ignored accept.run errors erase the interactive failure streak", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4failopen-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const clock = createFakeClock(1_000);
      let jobSeq = 0;
      const host = createFakeHost({
        hostJobStart: async () => {
          jobSeq += 1;
          return { jobId: `job_l4fail_${jobSeq}` };
        },
        hostJobStatus: async ({ jobId }) => ({
          jobId,
          ledgerId: "gtl_l4fail",
          status: "failed",
          progressPct: 100,
          exitCode: 1,
          outputTail: "boom",
          startedAt: 100,
          finishedAt: 200,
          timedOut: false,
          commandResults: [
            {
              command: "npm test",
              exitCode: 1,
              durationMs: 100,
              timedOut: false,
              failureExcerpt: "boom",
            },
          ],
        }),
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Fail-open", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const sameErrorCount = () => {
        const row = runtime.stores.loop.getLoopState(sessionId, "interactive");
        return row === null
          ? 0
          : (JSON.parse(row.stateJson) as { consecutiveSameErrorCount: number })
              .consecutiveSameErrorCount;
      };
      const runFailingGate = async () => {
        const res = await runtime.gates.run({ sessionId, repoPath: REPO_PATH, tier: "fast" });
        assert.equal(res.ledger.status, "failed");
      };

      await runFailingGate();
      assert.equal(sameErrorCount(), 1);
      await runFailingGate();
      assert.equal(sameErrorCount(), 2);

      // A guard/validation refusal must contribute NO observation (it used to reset the streak).
      await assert.rejects(
        () =>
          runtime.executeAction(
            "accept.run",
            { sessionId, scenarioId: "scn-missing" },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "INVALID_INPUT",
      );
      assert.equal(sameErrorCount(), 2, "ignored errors must not erase accumulated failures");

      await runFailingGate();
      const tripped = JSON.parse(
        runtime.stores.loop.getLoopState(sessionId, "interactive")?.stateJson ?? "{}",
      ) as { status: string; tripReason: string | null };
      assert.equal(tripped.status, "TRIPPED");
      assert.equal(tripped.tripReason, "REPEATED_ERROR_LIMIT");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("reclaims a terminal-unclaimed gate on gates.status exactly once (missed jobProgress signal)", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4reclaim-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const clock = createFakeClock(1_000);
      let jobFailed = false;
      const host = createFakeHost({
        hostJobStart: async () => ({ jobId: "job_l4reclaim" }),
        hostJobStatus: async ({ jobId }) => ({
          jobId,
          ledgerId: "gtl_l4reclaim",
          status: jobFailed ? "failed" : "running",
          progressPct: jobFailed ? 100 : 40,
          exitCode: jobFailed ? 1 : null,
          outputTail: jobFailed ? "boom" : "",
          startedAt: 100,
          ...(jobFailed ? { finishedAt: 200 } : {}),
          timedOut: false,
          commandResults: jobFailed
            ? [
                {
                  command: "npm test",
                  exitCode: 1,
                  durationMs: 100,
                  timedOut: false,
                  failureExcerpt: "boom",
                },
              ]
            : [],
        }),
      });
      // `createSingleBbHostRouter` cannot subscribe to `jobProgress`: the signal is always missed.
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Reclaim", repoPath: REPO_PATH, threadId: "thr_parent001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const sameErrorCount = () =>
        JSON.parse(runtime.stores.loop.getLoopState(sessionId, "interactive")?.stateJson ?? "{}")
          .consecutiveSameErrorCount as number;

      const started = await runtime.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        waitSec: 0,
      });
      assert.equal(started.ledger.status, "running");
      jobFailed = true;

      const observed = await runtime.gates.status({
        sessionId,
        ledgerId: started.ledger.ledgerId,
      });
      assert.equal(observed.status, "failed");
      await waitFor(() => threads.sends.length === 1, "gate.status reclaim wakeup");
      assert.equal(threads.sends.length, 1);
      assert.match(threads.sends[0]?.text ?? "", /\[belay_gate\]/u);
      assert.equal(sameErrorCount(), 1);
      const claimed = runtime.stores.workspace.getGateLedger(started.ledger.ledgerId);
      assert.notEqual(claimed?.terminalHandledAt ?? null, null);
      assert.notEqual(claimed?.notifiedAt ?? null, null);

      // Idempotent: repeated reads re-claim nothing.
      await runtime.gates.status({ sessionId, ledgerId: started.ledger.ledgerId });
      await runtime.gates.status({ sessionId, ledgerId: started.ledger.ledgerId });
      await waitFor(() => true, "noop");
      assert.equal(threads.sends.length, 1);
      assert.equal(sameErrorCount(), 1);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 remediation — thread-missing classification", () => {
  it("keeps transient transport errors transient and drops only definitive thread-missing errors", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4missing-"));
    const fake = createFakeBb(dataDir);
    let failure: Error | null = null;
    const threads = attachThreadSdk(fake.bb, {
      onSend: () => {
        if (failure !== null) throw failure;
      },
    });
    const notifier = createBbNotificationPort(fake.bb, {
      metaStore: {
        getSessionMeta: () => ({ originThreadId: "thr_parent001" }),
      } as never,
      notify: () => undefined,
      isAuthorizedSeatThread: () => false,
    });
    const event = {
      kind: "gate_settled" as const,
      sessionId: "ses_sample0001",
      entityId: "gtl_sample0001",
      status: "failed",
      auditStatus: "gate_failed" as const,
      summary: "Gate failed",
      nextHint: "fix",
      logPath: null,
      formattedText: "[belay_gate] gtl_sample0001 tier=fast status=failed",
    };

    failure = Object.assign(new Error("thread_not_found"), { code: "thread_not_found" });
    assert.deepEqual(await notifier.notifyParent(event), { permanentFailure: true });

    failure = new Error("host ipc error: thread thr_abc socket not found, retrying");
    await assert.rejects(() => notifier.notifyParent(event), /socket not found/u);
    failure = new Error("failed to send to thread thr_abc: session not found");
    await assert.rejects(() => notifier.notifyParent(event), /session not found/u);
    failure = new Error("Thread reply rejected: message deleted by moderation");
    await assert.rejects(() => notifier.notifyParent(event), /message deleted/u);
    failure = new Error("ipc transport reset");
    await assert.rejects(() => notifier.notifyParent(event), /transport reset/u);

    // A genuinely missing thread (anchored message, no transport hints) stays permanent.
    failure = new Error("thread thr_abc not found");
    assert.deepEqual(await notifier.notifyParent(event), { permanentFailure: true });
    assert.equal(threads.sends.length, 0);
    rmSync(dataDir, { recursive: true, force: true });
  });
});

/** Top-level parameter identifiers documented by a canonical usage signature. */
function usageParamKeys(usage: string): string[] {
  const open = usage.indexOf("(");
  const body = usage.slice(open + 1, usage.lastIndexOf(")"));
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of body) {
    if ("([{".includes(ch)) depth += 1;
    if (")]}".includes(ch)) depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !part.startsWith("{") && !part.startsWith("["))
    .map((part) => /^([A-Za-z_][A-Za-z0-9_]*)/u.exec(part)?.[1] ?? "")
    .filter((key) => key.length > 0 && key !== "action");
}

describe("Wave L4 remediation — 4+1 tool/schema parity", () => {
  const TOOL_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    belay_session: [
      "init",
      "status",
      "list",
      "finish",
      "skills",
      "resume",
      "decision_add",
      "decision_list",
    ],
    belay_verify: [
      "audit",
      "gate_run",
      "gate_status",
      "gate_cancel",
      "scenario_add",
      "scenario_list",
      "accept_run",
      "accept_verify",
    ],
    belay_review: ["start", "status", "cancel", "findings", "dispute"],
    belay_workspace: [
      "fingerprint",
      "checkpoint",
      "rollback",
      "worktree_create",
      "worktree_list",
      "worktree_merge",
      "worktree_cleanup",
      "commit",
      "verify_tree",
      "debt_add",
      "debt_list",
    ],
  };

  const schemaFor = (tool: string): { shape: Record<string, unknown>; safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ code: string; keys?: string[] }> } } } =>
    (tool === "belay_session"
      ? belaySessionToolSchema
      : tool === "belay_verify"
        ? belayVerifyToolSchema
        : tool === "belay_review"
          ? belayReviewToolSchema
          : belayWorkspaceToolSchema) as never;

  it("accepts every parameter documented by getBelayToolActionUsage (zero Unrecognized key)", () => {
    let actions = 0;
    let keys = 0;
    for (const [tool, actionList] of Object.entries(TOOL_ACTIONS)) {
      const schema = schemaFor(tool);
      for (const action of actionList) {
        const usage = getBelayToolActionUsage(tool, action);
        assert.ok(usage, `missing usage for ${tool}/${action}`);
        assert.ok(
          usage.startsWith(`${tool}(action="${action}"`),
          `usage for ${tool}/${action} is not action-specific: ${usage}`,
        );
        actions += 1;
        for (const key of usageParamKeys(usage)) {
          keys += 1;
          assert.ok(
            key in schema.shape,
            `${tool}(${action}) usage documents "${key}" but the strict schema lacks it`,
          );
          const probe = schema.safeParse({ action, [key]: "__probe__" });
          const unrecognized = probe.success
            ? []
            : (probe.error?.issues ?? []).filter((issue) => issue.code === "unrecognized_keys");
          assert.deepEqual(
            unrecognized,
            [],
            `${tool}(${action}) rejects documented parameter "${key}" as unrecognized`,
          );
        }
      }
    }
    assert.equal(actions, 32);
    assert.ok(keys >= 70, `expected >= 70 documented parameters, parsed ${keys}`);
  });

  it("resolves dispute and worktree_cleanup sessionId implicitly from the active session", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4implicit-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const { verifier } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Implicit", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };

      const reviewTool = fake.tools.get("belay_review");
      const workspaceTool = fake.tools.get("belay_workspace");
      assert.ok(reviewTool && workspaceTool);
      const disputeOut = await reviewTool.execute(
        {
          action: "dispute",
          findingKey: "core:implicit",
          reason: "Implicit target dispute regression coverage",
        },
        ctx,
      );
      // No sessionId supplied: the failure is domain-level (finding missing), not INVALID_INPUT.
      assert.match(disputeOut, /error: FINDING_NOT_FOUND/u);

      const worktree = await runtime.workspace.worktreeCreate({
        sessionId,
        repoPath: REPO_PATH,
        label: "slice-implicit",
      });
      const cleanupOut = await workspaceTool.execute(
        { action: "worktree_cleanup", worktreeId: worktree.worktreeId },
        ctx,
      );
      assert.match(cleanupOut, /cleaned: true/u);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 remediation — linked worktree RPC hygiene", () => {
  it("never leaks baseBranch into strict RPC payloads inside a linked-worktree thread", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4wt-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      Object.assign(fake.bb as unknown as Record<string, unknown>, {
        sdk: {
          threads: {
            get: async () => ({
              projectId: "proj_sample0001",
              environmentId: "env_wt0001",
            }),
            send: async () => undefined,
            archive: async () => undefined,
            stop: async () => undefined,
          },
          environments: {
            get: async () => ({
              id: "env_wt0001",
              hostId: "host_local",
              path: WORKTREE_PATH,
              baseBranch: "belay/wt1",
              status: "ready",
            }),
            list: async () => [
              {
                id: "env_wt0001",
                projectId: "proj_sample0001",
                hostId: "host_local",
                path: WORKTREE_PATH,
                baseBranch: "belay/wt1",
                status: "ready",
              },
            ],
          },
        },
      });
      const { verifier } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const sessionTool = fake.tools.get("belay_session");
      const verifyTool = fake.tools.get("belay_verify");
      const reviewTool = fake.tools.get("belay_review");
      const workspaceTool = fake.tools.get("belay_workspace");
      assert.ok(sessionTool && verifyTool && reviewTool && workspaceTool);
      const ctx = {
        threadId: "thr_wt0001",
        projectId: "proj_sample0001",
        signal: new AbortController().signal,
      };

      const initOut = await sessionTool.execute({ action: "init", title: "Worktree slice" }, ctx);
      assert.doesNotMatch(initOut, /Unrecognized key/u);
      assert.match(initOut, /session: ses_/u);
      const sessionId = runtime.stores.ledger.listSessions(WORKTREE_PATH)[0]?.sessionId ?? "";
      assert.ok(sessionId.length > 0);
      // `baseBranch` may only be read as the default `targetBranch`.
      assert.equal(
        runtime.stores.ledger.getSessionById(sessionId)?.targetBranch,
        "belay/wt1",
      );

      const gateOut = await verifyTool.execute(
        { action: "gate_run", sessionId, tier: "fast", waitSec: 1 },
        ctx,
      );
      assert.doesNotMatch(gateOut, /Unrecognized key/u);
      assert.match(gateOut, /status=passed|reused=/u);

      const reviewOut = await reviewTool.execute(
        { action: "start", sessionId, diffScope: "session" },
        ctx,
      );
      assert.doesNotMatch(reviewOut, /Unrecognized key/u);
      assert.match(reviewOut, /diffScope: session/u);

      const checkpointOut = await workspaceTool.execute(
        { action: "checkpoint", sessionId, label: "wt-slice" },
        ctx,
      );
      assert.doesNotMatch(checkpointOut, /Unrecognized key/u);
      assert.match(checkpointOut, /checkpoint: /u);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 remediation — settle/idle/notification hygiene", () => {
  it("emits zero [belay_review] wakeups for a caller-initiated review.cancel", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4cancel-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const { verifier, archived } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Cancel", repoPath: REPO_PATH, threadId: "thr_parent001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const started = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat = runtime.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.ok(seat?.actorId);

      await runtime.reviews.cancel({ sessionId, roundId: started.round.roundId });
      const settled = runtime.stores.review.getRound(started.round.roundId);
      assert.equal(settled?.status, "cancelled");
      // Terminal side-effects still ran once (archive + claim) …
      assert.notEqual(settled?.terminalHandledAt ?? null, null);
      assert.deepEqual(archived, [seat.actorId]);
      // … but the requesting parent thread got no spurious self-wakeup.
      assert.equal(threads.sends.length, 0);
      await runtime.lifecycle.onReviewRoundSettled(started.round.roundId);
      assert.equal(threads.sends.length, 0);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps an in-flight seat submission alive across a concurrent thread.idle", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4race-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const { verifier } = createArchiveVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Race", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const started = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
      });
      const seat = runtime.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.ok(seat?.actorId);

      const [submitted] = await Promise.all([
        runtime.submitSeatFromTool(seat.actorId, {
          roundId: started.round.roundId,
          seatKey: "seat-a",
          verdict: "fail",
          summary: "Evidence preserved",
          findings: [
            {
              defectClass: "correctness",
              severity: "P1",
              title: "Race survivor",
              detail: "The finding must survive a concurrent thread.idle.",
            },
          ],
          closures: [],
        }),
        runtime.handleThreadIdle(seat.actorId),
      ]);
      assert.equal(submitted.roundStatus, "failed");
      const round = runtime.stores.review.getRound(started.round.roundId);
      const roundSummary = round?.summary ?? "";
      assert.equal(/idle without submitting/u.test(roundSummary), false);
      assert.equal(runtime.stores.review.listFindings({ sessionId }).length, 1);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("normalizes trailing-slash and dotted repo paths for project policy lookup", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4pathnorm-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost({
          loadTrustedConfig: async () => ({ dirty: false, config: DEFAULT_BELAY_CONFIG }),
        }),
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Path normalization", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { commitGateTier: "milestone", requireAcceptanceScenarios: true },
        },
        uiRpcCaller(true),
      );
      runtime.stores.workspace.putWorktree({
        worktreeId: "wtr_l4norm0001",
        sessionId,
        repoPath: REPO_PATH,
        label: "norm",
        branch: "belay/norm",
        worktreePath: WORKTREE_PATH,
        baseSha: BASE_SHA,
        headSha: null,
        status: "active",
        createdAt: 100,
        updatedAt: 100,
      });
      for (const variant of [
        REPO_PATH,
        `${REPO_PATH}/`,
        `${REPO_PATH}/.`,
        WORKTREE_PATH,
        `${WORKTREE_PATH}/`,
      ]) {
        assert.equal(
          runtime.metaStore.findLatestProjectIdByRepoPath(variant),
          "proj_sample0001",
          `expected normalized match for ${variant}`,
        );
        const trusted = await runtime.hosts
          .forHost("host_local")
          .loadTrustedConfig({ repoPath: variant });
        assert.equal(trusted.config.commitGateTier, "milestone");
        assert.equal(trusted.config.requireAcceptanceScenarios, true);
      }
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("sanitizes corrupted or future-version persisted breaker rows instead of failing the cockpit", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4breakerjson-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const clock = createFakeClock(1_000);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Breaker JSON", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;

      // Corrupt status value + unknown key → fresh initial state, never a crash.
      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "interactive",
        stateJson: JSON.stringify({ status: "WAT", futureField: 1, consecutiveSameErrorCount: 9 }),
        updatedAt: 10,
      });
      const corrupted = await runtime.buildSessionDetail(sessionId);
      assert.equal(corrupted.breaker.status, "CLOSED");
      assert.equal(corrupted.breaker.consecutiveSameErrorCount, 0);

      // Valid status + future key → parsed field-by-field, unknown keys stripped.
      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "interactive",
        stateJson: BREAKER_ROW({
          status: "HALF_OPEN",
          consecutiveSameErrorCount: 2,
          seenFailedKeys: ["digest::gate_failed"],
          futureField: { nested: true },
        }),
        updatedAt: 20,
      });
      const sanitized = await runtime.buildSessionDetail(sessionId);
      assert.equal(sanitized.breaker.status, "HALF_OPEN");
      assert.equal(sanitized.breaker.consecutiveSameErrorCount, 2);
      assert.deepEqual(sanitized.breaker.seenFailedKeys, ["digest::gate_failed"]);
      assert.equal("futureField" in sanitized.breaker, false);

      // Malformed JSON → fresh state.
      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "interactive",
        stateJson: "{not json",
        updatedAt: 30,
      });
      const malformed = await runtime.buildSessionDetail(sessionId);
      assert.equal(malformed.breaker.status, "CLOSED");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave L4 remediation — mirrored schema parity", () => {
  it("matches the mirrored Core baseline column-for-column and index-for-index", () => {
    const core = createMemorySqliteAdapter();
    const bb = createMemorySqliteAdapter();
    try {
      for (const statement of BELAY_SCHEMA_V1_STATEMENTS) core.raw.exec(statement);
      for (const statement of BELAY_BB_MIGRATIONS) bb.raw.exec(statement);

      const isBbOnly = (name: string) =>
        name.startsWith("belay_bb_") || name === "_belay_local_migrations";
      const tables = (raw: typeof core.raw) =>
        (
          raw
            .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
            .all() as Array<{ name: string }>
        )
          .map((row) => row.name)
          .filter((name) => !isBbOnly(name))
          .sort();
      const coreTables = tables(core.raw);
      assert.deepEqual(tables(bb.raw), coreTables);
      assert.equal(coreTables.length, 14);

      const columnsOf = (raw: typeof core.raw, table: string) =>
        (
          raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{
            name: string;
            type: string;
            notnull: number;
            dflt_value: string | null;
            pk: number;
          }>
        )
          .map((col) => `${col.name}:${col.type}:${col.notnull}:${col.dflt_value}:${col.pk}`)
          .sort();
      for (const table of coreTables) {
        assert.deepEqual(
          columnsOf(bb.raw, table),
          columnsOf(core.raw, table),
          `column parity failed for ${table}`,
        );
      }

      const indexesOf = (raw: typeof core.raw) =>
        (
          raw
            .prepare(
              `SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'idx_belay_bb%'`,
            )
            .all() as Array<{ name: string }>
        )
          .map((row) => row.name)
          .sort();
      assert.deepEqual(indexesOf(bb.raw), indexesOf(core.raw));
    } finally {
      core.raw.close();
      bb.raw.close();
    }
  });
});

describe("Wave L4 remediation — gate_status tool path and audit findings", () => {
  it("belay_verify(gate_status) polls the host, reclaims a missed settle, and stays idempotent", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-gatestatus-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const threads = attachThreadSdk(fake.bb);
      const clock = createFakeClock(1_000);
      let jobFailed = false;
      const host = createFakeHost({
        hostJobStart: async () => ({ jobId: "job_l4status" }),
        hostJobStatus: async ({ jobId }) => ({
          jobId,
          ledgerId: "gtl_l4status",
          status: jobFailed ? "failed" : "running",
          progressPct: jobFailed ? 100 : 40,
          exitCode: jobFailed ? 1 : null,
          outputTail: jobFailed ? "boom" : "",
          startedAt: 100,
          ...(jobFailed ? { finishedAt: 200 } : {}),
          timedOut: false,
          commandResults: jobFailed
            ? [
                {
                  command: "npm test",
                  exitCode: 1,
                  durationMs: 100,
                  timedOut: false,
                  failureExcerpt: "boom",
                },
              ]
            : [],
        }),
      });
      // Single-host router: `jobProgress` can NEVER be delivered.
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        clock: clock.clock,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "gate_status tool", repoPath: REPO_PATH, threadId: "thr_parent001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const verifyTool = fake.tools.get("belay_verify");
      assert.ok(verifyTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };
      const sameErrorCount = () =>
        JSON.parse(runtime.stores.loop.getLoopState(sessionId, "interactive")?.stateJson ?? "{}")
          .consecutiveSameErrorCount as number;

      const started = await runtime.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        waitSec: 0,
      });
      assert.equal(started.ledger.status, "running");
      jobFailed = true;

      const firstOut = await verifyTool.execute(
        { action: "gate_status", sessionId, ledgerId: started.ledger.ledgerId },
        ctx,
      );
      assert.match(firstOut, /tier=fast \[failed\]/u);
      await waitFor(() => threads.sends.length === 1, "gate_status wakeup");
      assert.equal(threads.sends.length, 1);
      assert.match(threads.sends[0]?.text ?? "", /\[belay_gate\]/u);
      assert.equal(sameErrorCount(), 1);
      const claimed = runtime.stores.workspace.getGateLedger(started.ledger.ledgerId);
      assert.notEqual(claimed?.terminalHandledAt ?? null, null);
      assert.notEqual(claimed?.notifiedAt ?? null, null);

      const secondOut = await verifyTool.execute(
        { action: "gate_status", sessionId, ledgerId: started.ledger.ledgerId },
        ctx,
      );
      assert.match(secondOut, /tier=fast \[failed\]/u);
      assert.equal(threads.sends.length, 1);
      assert.equal(sameErrorCount(), 1);

      // Explicit missing ledger: GATE_NOT_FOUND surfaces and never feeds the breaker.
      const missingOut = await verifyTool.execute(
        { action: "gate_status", sessionId, ledgerId: "gtl_missing" },
        ctx,
      );
      assert.match(missingOut, /error: GATE_NOT_FOUND/u);
      assert.equal(threads.sends.length, 1);
      assert.equal(sameErrorCount(), 1);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("belay_verify(audit) surfaces Anti-Goodhart ruleId/path using the overlaid protectedGlobs", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-l4-auditfind-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      attachThreadSdk(fake.bb);
      const host = createFakeHost({
        loadTrustedConfig: async () => ({ dirty: false, config: DEFAULT_BELAY_CONFIG }),
        evaluateAntiGoodhart: async (input) => {
          const globs = input.config?.protectedGlobs ?? [];
          const findings = globs.some((glob) => String(glob).startsWith("secrets"))
            ? [
                {
                  ruleId: "protected_path" as const,
                  severity: "P1" as const,
                  path: "secrets/prod.key",
                  line: 3,
                  evidence: "protected path matched through the effective policy overlay",
                  suggestion: "revert the key material before committing",
                },
              ]
            : [];
          return {
            baseRef: BASE_SHA,
            findings,
            hasBlocking: findings.length > 0,
            degradedLanguages: [],
          };
        },
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        timers: createFakeTimers().timers,
        reconcileOnStart: false,
      });
      const init = (await runtime.executeAction(
        "session.init",
        { title: "Audit findings", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = init.session.sessionId;
      const verifyTool = fake.tools.get("belay_verify");
      assert.ok(verifyTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };

      // Control: no `secrets/**` overlay → clean audit.
      const cleanOut = await verifyTool.execute({ action: "audit", sessionId }, ctx);
      assert.match(cleanOut, /hasBlocking: false/u);
      assert.doesNotMatch(cleanOut, /protected_path/u);

      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { protectedGlobs: ["secrets/**"] },
        },
        uiRpcCaller(true),
      );
      const blockedOut = await verifyTool.execute({ action: "audit", sessionId }, ctx);
      assert.match(blockedOut, /hasBlocking: true/u);
      assert.match(blockedOut, /protected_path/u);
      assert.match(blockedOut, /secrets\/prod\.key/u);
      assert.match(blockedOut, /P1/u);
      const detailedOut = await verifyTool.execute(
        { action: "audit", sessionId, format: "detailed" },
        ctx,
      );
      assert.match(detailedOut, /rule: protected_path|protected_path/u);
      assert.match(detailedOut, /secrets\/prod\.key/u);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
