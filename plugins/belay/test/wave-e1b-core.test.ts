import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createInitialCircuitBreakerState,
  type ReviewFindingRecord,
} from "../belay-core/index.ts";
import { captureArtifactFingerprint } from "../belay-host/git/fingerprint.ts";
import { runRegisteredProducer } from "../host/accept-bridge.ts";
import { loadTrustedConfig } from "../host/config-and-keys.ts";
import { runRegisteredProducerInputSchema } from "../lib/host-schemas.ts";
import { DEFAULT_BELAY_GLOBAL_POLICY } from "../lib/bb-policy.ts";
import { agentToolCaller, uiRpcCaller } from "../server/action-router.ts";
import {
  applyBelayMigrationsToLocalDb,
  BELAY_BB_META_STATEMENTS,
  BELAY_BB_MIGRATIONS,
  BELAY_BB_V1_FROZEN_STATEMENTS,
} from "../server/bb-sqlite-migrations.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  BASE_SHA,
  REPO_PATH,
  createFakeBb,
  createFakeClock,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
  createSignalHostRouter,
  waitFor,
} from "./wave-e1b-helpers.ts";

function tripState(nowMs = 10) {
  return JSON.stringify({
    ...createInitialCircuitBreakerState(nowMs),
    status: "TRIPPED",
    tripReason: "NO_PROGRESS_LIMIT",
    tripDetail: "synthetic trip",
  });
}

function makeFinding(sessionId: string, overrides: Partial<ReviewFindingRecord> = {}): ReviewFindingRecord {
  return {
    findingKey: "core:p1-issue",
    sessionId,
    roundId: "rvr_sample0001",
    defectClass: "correctness",
    severity: "P1",
    status: "open",
    title: "Synthetic finding",
    detail: "Synthetic detail",
    file: "src/index.ts",
    line: 10,
    symbol: "handler",
    evidence: ["proof"],
    raisedBy: ["seat-a"],
    disputeCount: 0,
    disputeReason: null,
    closureProof: null,
    closedBy: null,
    updatedAt: 10,
    ...overrides,
  };
}

describe("Wave E1b SQLite migrations", () => {
  it("upgrades a frozen v1 database in place with data preserved and composite loop_state PK", () => {
    const { raw, db } = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        raw.exec(statement);
      }
      raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, base_sha, checkpoint_sha, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0001", REPO_PATH, "main", "Legacy session", "active", BASE_SHA, null, 100, 100);
      raw
        .prepare(
          `INSERT INTO belay_loop_state (session_id, state_json, updated_at) VALUES (?, ?, ?)`,
        )
        .run("ses_sample0001", JSON.stringify(createInitialCircuitBreakerState(100)), 100);
      raw
        .prepare(
          `INSERT INTO belay_review_rounds
             (round_id, session_id, repo_path, status, isolation_mode, required_seats_json,
              rubric_version, soft_timeout_min, hard_timeout_min, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "rvr_sample0001",
          "ses_sample0001",
          REPO_PATH,
          "passed",
          "snapshot",
          JSON.stringify(["seat-a"]),
          "v1-5class",
          10,
          30,
          100,
          100,
        );
      raw
        .prepare(
          `INSERT INTO belay_review_seats
             (round_id, seat_key, status, provider_id, model, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run("rvr_sample0001", "seat-a", "submitted", "pi", "auto", 100);

      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);

      const loopRow = raw
        .prepare(`SELECT scope, state_json FROM belay_loop_state WHERE session_id = ?`)
        .get("ses_sample0001") as { scope: string; state_json: string };
      assert.equal(loopRow.scope, "loop");
      assert.match(loopRow.state_json, /"status":"CLOSED"/u);

      const upsertLoop = raw.prepare(
        `INSERT INTO belay_loop_state (session_id, scope, state_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, scope) DO UPDATE SET
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`,
      );
      upsertLoop.run("ses_sample0001", "interactive", tripState(200), 200);
      upsertLoop.run("ses_sample0001", "loop", tripState(300), 300);
      const scopes = raw
        .prepare(`SELECT scope, state_json FROM belay_loop_state WHERE session_id = ? ORDER BY scope`)
        .all("ses_sample0001") as Array<{ scope: string; state_json: string }>;
      assert.deepEqual(
        scopes.map((row) => row.scope),
        ["interactive", "loop"],
      );
      assert.match(scopes[0]?.state_json ?? "", /"status":"TRIPPED"/u);
      assert.match(scopes[1]?.state_json ?? "", /"status":"TRIPPED"/u);

      const roundRow = raw
        .prepare(
          `SELECT tree_content_digest, min_blocking_severity FROM belay_review_rounds WHERE round_id = ?`,
        )
        .get("rvr_sample0001") as { tree_content_digest: string | null; min_blocking_severity: string };
      assert.equal(roundRow.tree_content_digest, null);
      assert.equal(roundRow.min_blocking_severity, "P1");

      const seatRow = raw
        .prepare(`SELECT vendor_family FROM belay_review_seats WHERE round_id = ? AND seat_key = ?`)
        .get("rvr_sample0001", "seat-a") as { vendor_family: string | null };
      assert.equal(seatRow.vendor_family, null);

      for (const table of ["belay_evidence_receipts", "belay_gate_ledgers"]) {
        const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        assert.ok(cols.some((col) => col.name === "tree_content_digest"), `${table} missing tree_content_digest`);
      }
      const indexRow = raw
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_belay_gate_ledgers_fresh_content'`,
        )
        .get() as { name: string } | undefined;
      assert.ok(indexRow);
      const migrationCount = raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(migrationCount.count), BELAY_BB_MIGRATIONS.length);
    } finally {
      raw.close();
    }
  });

  it("applies all migrations cleanly on a fresh empty database", () => {
    const { raw, db } = createMemorySqliteAdapter();
    try {
      applyBelayMigrationsToLocalDb(db);
      for (const table of [
        "belay_sessions",
        "belay_acceptance_scenarios",
        "belay_evidence_receipts",
        "belay_gate_ledgers",
        "belay_review_rounds",
        "belay_review_seats",
        "belay_loop_state",
        "belay_bb_session_meta",
      ]) {
        const row = raw
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
          .get(table);
        assert.ok(row, `missing table ${table}`);
      }
      raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0002", REPO_PATH, "main", "Fresh", "active", 1, 1);
      const upsert = raw.prepare(
        `INSERT INTO belay_loop_state (session_id, scope, state_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, scope) DO UPDATE SET state_json = excluded.state_json`,
      );
      upsert.run("ses_sample0002", "loop", "{}", 1);
      upsert.run("ses_sample0002", "interactive", "{}", 1);
      const count = raw.prepare(`SELECT COUNT(*) AS count FROM belay_loop_state`).get() as {
        count: number;
      };
      assert.equal(Number(count.count), 2);
    } finally {
      raw.close();
    }
  });

  it("repeated createBelayServerRuntime on the same options.db is idempotent", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-mig-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime1 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      const initRes = (await runtime1.executeAction(
        "session.init",
        { title: "Migration idempotency", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      runtime1.dispose();

      const runtime2 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      assert.equal(runtime2.stores.ledger.getSessionById(sessionId)?.sessionId, sessionId);
      applyBelayMigrationsToLocalDb(db);
      const count = raw.prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`).get() as {
        count: number;
      };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
      runtime2.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E1b session detail live status", () => {
  it("revokes escalated waivers before inspectLiveStatus and preserves protected_violation", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-detail-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Detail order", repoPath: REPO_PATH, projectId: "proj_sample0001", hostId: "host_local" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      await runtime.executeAction(
        "policy.update",
        { scope: "project", projectId: "proj_sample0001", project: { minBlockingSeverity: "P2" } },
        uiRpcCaller(true),
      );
      const finding = makeFinding(sessionId, { updatedAt: 50 });
      runtime.stores.review.upsertFindings([finding], 50);
      runtime.metaStore.putWaiver({
        sessionId,
        findingKey: finding.findingKey,
        waivedSeverity: "P1",
        reason: "Temporarily waived before escalation",
        waivedBy: "authority:verified_ui",
        waivedAt: 10,
      });
      runtime.stores.ledger.appendEvent({
        eventId: runtime.hash.randomId("evt"),
        sessionId,
        eventType: "protected_violation",
        payload: { paths: [".belay/config.json"] },
        nowMs: 60,
      });

      const originalInspect = runtime.sessions.inspectLiveStatus.bind(runtime.sessions);
      let waiversAtInspect = -1;
      let capturedInput: Record<string, unknown> | null = null;
      runtime.sessions.inspectLiveStatus = async (input) => {
        waiversAtInspect = runtime.metaStore.listWaivers(sessionId).length;
        capturedInput = input as Record<string, unknown>;
        return originalInspect(input);
      };

      const detail = await runtime.buildSessionDetail(sessionId);
      assert.equal(waiversAtInspect, 0);
      assert.equal(capturedInput?.["hostId"], "host_local");
      assert.equal(capturedInput?.["minBlockingSeverity"], "P2");
      assert.equal(detail.waivers.length, 0);
      assert.ok(detail.events.some((event) => event.eventType === "finding_waiver_revoked"));
      assert.equal(detail.audit.auditStatus, "protected_violation");
      assert.ok(detail.audit.protectedViolations?.includes(".belay/config.json"));
      assert.ok(detail.audit.openBlockingFindings >= 1);
      assert.equal(detail.audit.scenarioCounts.stale, 0);
      assert.deepEqual(detail.audit.staleScenarioIds, []);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E1b runtime CircuitBreaker", () => {
  it("blocks all mutating entrypoints when TRIPPED, allows safe ops, and resets both scopes", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-breaker-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier } = createFakeVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Breaker guard", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      await runtime.executeAction(
        "scenario.add",
        {
          sessionId,
          scenarioId: "scn-breaker",
          title: "Breaker scenario",
          expectedProducer: "e2e-smoke",
          requiredChecks: ["smoke-ok"],
        },
        agentToolCaller({}),
      );
      const round = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
        softTimeoutMin: 1,
        hardTimeoutMin: 2,
      });
      const actorId = runtime.stores.review.getSeat(round.round.roundId, "seat-a")?.actorId ?? "";
      assert.ok(actorId.length > 0);

      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "interactive",
        stateJson: tripState(10),
        updatedAt: 10,
      });

      const expectTripped = async (fn: () => Promise<unknown>, label: string) => {
        await assert.rejects(
          fn,
          (err: { code?: string }) => err.code === "CIRCUIT_BREAKER_TRIPPED",
          `${label} should be blocked by breaker`,
        );
      };
      await expectTripped(
        () => runtime.workspace.commit({ sessionId, repoPath: REPO_PATH, message: "feat: blocked" }),
        "workspace.commit",
      );
      await expectTripped(
        () => runtime.workspace.worktreeCreate({ sessionId, repoPath: REPO_PATH, label: "slice-a" }),
        "workspace.worktreeCreate",
      );
      await expectTripped(
        () => runtime.workspace.worktreeMerge({ sessionId, worktreeId: "wtr_sample0001" }),
        "workspace.worktreeMerge",
      );
      await expectTripped(
        () =>
          runtime.reviews.start({
            sessionId,
            repoPath: REPO_PATH,
            seats: [{ seatKey: "seat-b", providerId: "pi", model: "auto" }],
          }),
        "reviews.start",
      );
      await expectTripped(
        () => runtime.gates.run({ sessionId, repoPath: REPO_PATH, tier: "fast" }),
        "gates.run",
      );
      await expectTripped(
        () =>
          runtime.executeAction(
            "accept.run",
            { sessionId, scenarioId: "scn-breaker" },
            agentToolCaller({}),
          ),
        "accept.run",
      );

      // Safe operations remain allowed while TRIPPED.
      const checkpoint = await runtime.workspace.checkpoint({
        sessionId,
        repoPath: REPO_PATH,
        label: "safe-cp",
      });
      assert.equal(checkpoint.checkpointId, "ckpt_sample0001");
      await runtime.reviews.cancel({ sessionId, roundId: round.round.roundId });
      assert.equal(runtime.stores.review.getRound(round.round.roundId)?.status, "cancelled");

      // P0-2: seat evidence submission is strictly EXEMPT from breaker interception. With the
      // breaker still TRIPPED, the only failure left is the seat's own terminal state.
      await assert.rejects(
        () =>
          runtime.submitSeatFromTool(actorId, {
            roundId: round.round.roundId,
            seatKey: "seat-a",
            verdict: "pass",
            summary: "Never blocked by the breaker",
            findings: [],
            closures: [],
          }),
        (err: { code?: string }) => err.code === "SEAT_NOT_RUNNING",
        "submitSeatFromTool must never be intercepted by the breaker (P0-2)",
      );

      // Reset via verified UI clears both interactive and loop scopes.
      runtime.stores.loop.putLoopState({
        sessionId,
        scope: "loop",
        stateJson: tripState(20),
        updatedAt: 20,
      });
      const reset = (await runtime.executeAction(
        "loop.reset_breaker",
        { sessionId },
        uiRpcCaller(true),
      )) as { breaker: { status: string } };
      assert.equal(reset.breaker.status, "CLOSED");
      for (const scope of ["interactive", "loop"] as const) {
        const row = runtime.stores.loop.getLoopState(sessionId, scope);
        assert.ok(row);
        assert.equal((JSON.parse(row.stateJson) as { status: string }).status, "CLOSED");
      }
      const gateAfterReset = await runtime.gates.run({
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        waitSec: 0,
      });
      assert.equal(gateAfterReset.ledger.status, "running");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("advances the interactive breaker on async jobProgress terminal failures", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-job-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const clock = createFakeClock(1_000);
      let jobSeq = 0;
      let jobStatus: "running" | "failed" = "running";
      const host = createFakeHost({
        hostJobStart: async () => {
          jobSeq += 1;
          return { jobId: `job_sample000${jobSeq}` };
        },
        hostJobStatus: async ({ jobId }) => ({
          jobId,
          ledgerId: "gtl_sample0001",
          status: jobStatus,
          progressPct: 100,
          exitCode: jobStatus === "failed" ? 1 : null,
          outputTail: "boom",
          startedAt: 100,
          finishedAt: 200,
          timedOut: false,
          commandResults: [
            {
              command: "npm test",
              exitCode: jobStatus === "failed" ? 1 : null,
              durationMs: 100,
              timedOut: false,
              failureExcerpt: jobStatus === "failed" ? "boom" : null,
            },
          ],
        }),
      });
      const signalRouter = createSignalHostRouter(host);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        hosts: signalRouter.router,
        clock: clock.clock,
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Async breaker", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      const readInteractive = () => {
        const row = runtime.stores.loop.getLoopState(sessionId, "interactive");
        return row
          ? (JSON.parse(row.stateJson) as {
              status: string;
              totalIterations: number;
              consecutiveSameErrorCount: number;
              tripReason: string | null;
            })
          : null;
      };

      for (let i = 1; i <= 3; i += 1) {
        const res = await runtime.gates.run({
          sessionId,
          repoPath: REPO_PATH,
          tier: "fast",
          waitSec: 0,
        });
        const ledger = res.ledger;
        assert.equal(ledger.status, "running");
        jobStatus = "failed";
        signalRouter.emitSignal("jobProgress", {
          hostId: "host_local",
          payload: {
            jobId: ledger.jobId ?? "",
            ledgerId: ledger.ledgerId,
            phase: "finished",
            at: clock.clock.nowMs(),
            status: "failed",
          },
        });
        await waitFor(
          () =>
            runtime.stores.workspace.getGateLedger(ledger.ledgerId)?.status === "failed" &&
            (readInteractive()?.totalIterations ?? 0) >= i,
          `jobProgress failure observation ${i}`,
        );
        jobStatus = "running";
      }
      const tripped = readInteractive();
      assert.ok(tripped);
      assert.equal(tripped.status, "TRIPPED");
      assert.equal(tripped.consecutiveSameErrorCount, 3);
      assert.equal(tripped.tripReason, "REPEATED_ERROR_LIMIT");
      await assert.rejects(
        () => runtime.gates.run({ sessionId, repoPath: REPO_PATH, tier: "fast" }),
        (err: { code?: string }) => err.code === "CIRCUIT_BREAKER_TRIPPED",
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E1b zero-intrusion policy.producers", () => {
  it("validates argv-only producer schema and lets a zero-config repo complete via policyProducers", async () => {
    assert.equal(
      runRegisteredProducerInputSchema.safeParse({
        repoPath: REPO_PATH,
        producerId: "smoke",
        policyProducers: { smoke: { command: "echo shell-string" } },
      }).success,
      false,
    );
    assert.equal(
      runRegisteredProducerInputSchema.safeParse({
        repoPath: REPO_PATH,
        producerId: "smoke",
        policyProducers: { smoke: { command: [process.execPath, "-e", "ok"] } },
      }).success,
      true,
    );

    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-producer-"));
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Belay Test"]);
    git(["config", "user.email", "belay-test@example.invalid"]);
    writeFileSync(path.join(repo, "README.md"), "# sample repo\n");
    git(["add", "-A"]);
    git(["commit", "-m", "init"]);
    const headSha = git(["rev-parse", "HEAD"]);

    const dataDir = path.join(tmp, "data");
    mkdirSync(dataDir, { recursive: true });
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const host = createFakeHost({
        captureFingerprint: (input) => captureArtifactFingerprint(input.repoPath),
        loadTrustedConfig: (input) => loadTrustedConfig(input),
        runRegisteredProducer: (input) => runRegisteredProducer(input),
        evaluateAntiGoodhart: async () => ({
          baseRef: headSha,
          findings: [],
          hasBlocking: false,
          degradedLanguages: [],
        }),
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Zero config producer", repoPath: repo, baseSha: headSha, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const producerCommand = [
        process.execPath,
        "-e",
        "console.log(JSON.stringify({controlPassed:true,checks:{'smoke-ok':true}}))",
      ];
      await runtime.executeAction(
        "policy.update",
        {
          scope: "global",
          global: {
            ...DEFAULT_BELAY_GLOBAL_POLICY,
            producers: { smoke: { command: producerCommand } },
          },
        },
        uiRpcCaller(true),
      );
      await runtime.executeAction(
        "scenario.add",
        {
          sessionId,
          scenarioId: "scn-smoke",
          title: "Smoke passes",
          expectedProducer: "smoke",
          requiredChecks: ["smoke-ok"],
        },
        agentToolCaller({}),
      );
      const acceptRes = (await runtime.executeAction(
        "accept.run",
        { sessionId, scenarioId: "scn-smoke" },
        agentToolCaller({}),
      )) as { verdict: string; receiptDigest: string | null };
      assert.equal(acceptRes.verdict, "PASS");
      assert.ok(acceptRes.receiptDigest);
      const receipt = runtime.stores.ledger.getReceiptByDigest(acceptRes.receiptDigest);
      assert.ok(receipt?.treeContentDigest);
      const finished = (await runtime.executeAction(
        "session.finish",
        { sessionId, status: "completed" },
        agentToolCaller({}),
      )) as { session: { status: string } };
      assert.equal(finished.session.status, "completed");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prefers repo .belay/config.json producers over policyProducers fallback", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-priority-"));
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, ".belay"), { recursive: true });
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Belay Test"]);
    git(["config", "user.email", "belay-test@example.invalid"]);
    writeFileSync(path.join(repo, "README.md"), "# sample repo\n");
    writeFileSync(
      path.join(repo, ".belay", "config.json"),
      JSON.stringify({
        producers: {
          smoke: {
            command: [
              process.execPath,
              "-e",
              "console.log(JSON.stringify({controlPassed:true,checks:{'repo-ok':true}}))",
            ],
          },
        },
      }),
    );
    git(["add", "-A"]);
    git(["commit", "-m", "init"]);
    const headSha = git(["rev-parse", "HEAD"]);
    try {
      const res = await runRegisteredProducer({
        repoPath: repo,
        sessionBaseSha: headSha,
        producerId: "smoke",
        policyProducers: {
          smoke: {
            command: [
              process.execPath,
              "-e",
              "console.log(JSON.stringify({controlPassed:true,checks:{'policy-ok':true}}))",
            ],
          },
        },
      });
      assert.equal(res.exitCode, 0);
      assert.deepEqual(res.report, { controlPassed: true, checks: { "repo-ok": true } });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
