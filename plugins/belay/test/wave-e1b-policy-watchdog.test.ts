import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { ReviewFindingRecord } from "../belay-core/index.ts";
import { DEFAULT_BELAY_GLOBAL_POLICY } from "../lib/bb-policy.ts";
import { agentToolCaller, cliCaller, uiRpcCaller } from "../server/action-router.ts";
import { resolveAndValidateReviewSeats } from "../server/review-seat-policy.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  ALT_HASH,
  HEAD_SHA,
  REPO_PATH,
  createFakeBb,
  createFakeClock,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
  waitFor,
} from "./wave-e1b-helpers.ts";

const SAMPLE_PROFILE = {
  id: "review-sample",
  label: "Sample Reviewer",
  description: "Synthetic sample seat profile",
  seatKey: "seat-sample",
  providerId: "pi",
  model: "auto",
  reasoningLevel: "high",
  enabled: true,
};

const PRIMARY_PROFILE = {
  id: "review-primary",
  label: "Primary Blind Reviewer",
  description: "Independent read-only seat focusing on correctness, regressions, and contracts.",
  seatKey: "seat-primary",
  providerId: "pi",
  model: "auto",
  reasoningLevel: "high",
  vendorFamily: "openai",
  enabled: true,
};

const SECONDARY_PROFILE = {
  id: "review-secondary",
  label: "Secondary Blind Reviewer",
  description: "Heterogeneous second seat focusing on security, edge cases, and Anti-Goodhart checks.",
  seatKey: "seat-secondary",
  providerId: "codex",
  model: "auto",
  reasoningLevel: "high",
  vendorFamily: "anthropic",
  enabled: true,
};

describe("Wave E1b seat policy and profile.upsert authority", () => {
  it("enforces UI-only profile.upsert, minSeatCount floors, reasoning backfill, and vendor families", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-seats-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier, spawns } = createFakeVerifier();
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
        { title: "Seat policy", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      // profile.upsert is UI-only high authority.
      for (const caller of [agentToolCaller({}), cliCaller({}), uiRpcCaller(false)]) {
        await assert.rejects(
          () =>
            runtime.executeAction(
              "profile.upsert",
              { profile: SAMPLE_PROFILE },
              caller,
            ),
          (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
          `profile.upsert should reject ${caller.kind}`,
        );
      }
      const saved = (await runtime.executeAction(
        "profile.upsert",
        { profile: SAMPLE_PROFILE },
        uiRpcCaller(true),
      )) as { profile: { id: string } };
      assert.equal(saved.profile.id, SAMPLE_PROFILE.id);

      // Default minSeatCount=1 allows a single-seat subset and backfills reasoningLevel.
      const single = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string; status: string } };
      assert.equal(single.round.status, "running");
      assert.equal(spawns.at(-1)?.reasoningLevel, "high");
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: single.round.roundId },
        uiRpcCaller(true),
      );

      const singleByProfile = (await runtime.executeAction(
        "review.start",
        { sessionId, profileIds: ["review-primary"], isolationMode: "snapshot" },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      assert.equal(spawns.at(-1)?.reasoningLevel, "high");
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: singleByProfile.round.roundId },
        uiRpcCaller(true),
      );

      // Reasoning downgrade and unknown levels fail closed; higher rank is allowed.
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              seats: [{ seatKey: "seat-low", providerId: "pi", model: "auto", reasoningLevel: "low" }],
            },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "POLICY_VIOLATION",
      );
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              seats: [{ seatKey: "seat-unknown", providerId: "pi", model: "auto", reasoningLevel: "turbo" }],
            },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "POLICY_VIOLATION",
      );
      const higher = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-max", providerId: "pi", model: "auto", reasoningLevel: "max" }],
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      assert.equal(spawns.at(-1)?.reasoningLevel, "max");
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: higher.round.roundId },
        uiRpcCaller(true),
      );

      // Project tightens minSeatCount to 2: both seats[] and profileIds[] reject a single seat.
      await runtime.executeAction(
        "policy.update",
        { scope: "project", projectId: "proj_sample0001", project: { minSeatCount: 2 } },
        uiRpcCaller(true),
      );
      for (const input of [
        { sessionId, seats: [{ seatKey: "seat-one", providerId: "pi", model: "auto" }] },
        { sessionId, profileIds: ["review-primary"] },
      ]) {
        await assert.rejects(
          () => runtime.executeAction("review.start", input, agentToolCaller({})),
          (err: { code?: string }) => err.code === "POLICY_VIOLATION",
        );
      }
      const pair = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [
            { seatKey: "seat-one", providerId: "pi", model: "auto" },
            { seatKey: "seat-two", providerId: "codex", model: "auto" },
          ],
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      assert.equal(runtime.stores.review.listSeats(pair.round.roundId).length, 2);
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: pair.round.roundId },
        uiRpcCaller(true),
      );

      // minDistinctVendorFamilies=2 fails closed while default profiles lack vendorFamily.
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_sample0001",
          project: { minSeatCount: 1, minDistinctVendorFamilies: 2 },
        },
        uiRpcCaller(true),
      );
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            { sessionId, profileIds: ["review-primary", "review-secondary"] },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "POLICY_VIOLATION",
      );

      // Upsert real vendorFamily values via UI and resolve them server-side.
      await runtime.executeAction(
        "profile.upsert",
        { profile: PRIMARY_PROFILE },
        uiRpcCaller(true),
      );
      await runtime.executeAction(
        "profile.upsert",
        { profile: SECONDARY_PROFILE },
        uiRpcCaller(true),
      );
      const families = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [
            { seatKey: "seat-one", providerId: "pi", model: "auto" },
            { seatKey: "seat-two", providerId: "codex", model: "auto" },
          ],
        },
        agentToolCaller({}),
      )) as {
        round: { roundId: string; seats: Array<{ seatKey: string; vendorFamily: string | null }> };
      };
      const familyBySeat = new Map(
        families.round.seats.map((seat) => [seat.seatKey, seat.vendorFamily]),
      );
      assert.equal(familyBySeat.get("seat-one"), "openai");
      assert.equal(familyBySeat.get("seat-two"), "anthropic");
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: families.round.roundId },
        uiRpcCaller(true),
      );

      // Forged vendorFamily in seat input is structurally rejected by strict schema.
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              seats: [
                {
                  seatKey: "seat-forged",
                  providerId: "pi",
                  model: "auto",
                  vendorFamily: "forged",
                },
              ],
            },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "INVALID_INPUT",
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("normalizes vendorFamily lowercase and treats legacy primary/secondary placeholders as unset", () => {
    const policy = { ...DEFAULT_BELAY_GLOBAL_POLICY, minDistinctVendorFamilies: 2 };
    const sameFamilyProfiles = [
      { ...PRIMARY_PROFILE, vendorFamily: "OpenAI" },
      { ...SECONDARY_PROFILE, vendorFamily: "openai" },
    ];
    const expectPolicyViolation = (fn: () => unknown) =>
      assert.throws(fn, (err: unknown) => (err as { code?: string }).code === "POLICY_VIOLATION");
    expectPolicyViolation(() =>
      resolveAndValidateReviewSeats({
        caller: agentToolCaller({}),
        profileIds: ["review-primary", "review-secondary"],
        enabledProfiles: sameFamilyProfiles,
        policy,
      }),
    );
    const legacyProfiles = [
      { ...PRIMARY_PROFILE, vendorFamily: "primary" },
      { ...SECONDARY_PROFILE, vendorFamily: "secondary" },
    ];
    expectPolicyViolation(() =>
      resolveAndValidateReviewSeats({
        caller: agentToolCaller({}),
        profileIds: ["review-primary", "review-secondary"],
        enabledProfiles: legacyProfiles,
        policy,
      }),
    );
    const normalized = resolveAndValidateReviewSeats({
      caller: agentToolCaller({}),
      profileIds: ["review-primary"],
      enabledProfiles: sameFamilyProfiles,
      policy: { ...DEFAULT_BELAY_GLOBAL_POLICY, minDistinctVendorFamilies: 1 },
    });
    assert.equal(normalized[0]?.vendorFamily, "openai");
  });
});

describe("Wave E1b review timeout watchdog", () => {
  it("sends soft reminders, hard-fails with cleanup, and clears timers on submit/cancel/dispose", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-watchdog-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const clock = createFakeClock(5_000);
      const fakeTimers = createFakeTimers();
      const { verifier, sends, stops } = createFakeVerifier();
      const cleanupCalls: Array<{ snapshotPath: string; roundId?: string }> = [];
      const host = createFakeHost({
        cleanupReviewSnapshot: async (input) => {
          cleanupCalls.push({
            snapshotPath: input.snapshotPath,
            ...(input.roundId !== undefined ? { roundId: input.roundId } : {}),
          });
          return { cleaned: true };
        },
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        verifier,
        clock: clock.clock,
        timers: fakeTimers.timers,
        defaultHostId: "host_local",
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Watchdog", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      const startRound = async () =>
        (await runtime.executeAction(
          "review.start",
          {
            sessionId,
            seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
            isolationMode: "snapshot",
            softTimeoutMin: 1,
            hardTimeoutMin: 2,
          },
          agentToolCaller({}),
        )) as { round: { roundId: string; snapshotPath: string | null } };

      // Soft timeout reminds running seats; submit settles round and clears timers.
      const softRound = await startRound();
      assert.equal(fakeTimers.pendingCount(), 2);
      assert.deepEqual(
        [...fakeTimers.active.values()].map((entry) => entry.ms).sort((a, b) => a - b),
        [60_000, 120_000],
      );
      fakeTimers.fire(60_000);
      await waitFor(() => sends.length === 1, "soft timeout reminder");
      const actorId = runtime.stores.review.getSeat(softRound.round.roundId, "seat-a")?.actorId ?? "";
      assert.ok(actorId.length > 0);
      assert.equal(sends[0]?.actorId, actorId);
      assert.match(sends[0]?.prompt ?? "", /\[belay_soft_timeout\]/u);
      assert.equal(fakeTimers.pendingCount(), 1);
      assert.equal(runtime.stores.review.getRound(softRound.round.roundId)?.status, "running");
      const submitted = await runtime.submitSeatFromTool(actorId, {
        roundId: softRound.round.roundId,
        seatKey: "seat-a",
        verdict: "pass",
        summary: "Done after reminder",
        findings: [],
        closures: [],
      });
      assert.equal(submitted.roundStatus, "passed");
      assert.equal(fakeTimers.pendingCount(), 0);

      // Cancel clears timers.
      const cancelRound = await startRound();
      assert.equal(fakeTimers.pendingCount(), 2);
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: cancelRound.round.roundId },
        uiRpcCaller(true),
      );
      assert.equal(fakeTimers.pendingCount(), 0);

      // Hard timeout fails round, revokes seat token, stops actors, cleans snapshot, records event.
      const hardRound = await startRound();
      const hardSeat = runtime.stores.review.getSeat(hardRound.round.roundId, "seat-a");
      assert.ok(hardSeat?.actorId);
      assert.equal(fakeTimers.pendingCount(), 2);
      fakeTimers.fire(120_000);
      await waitFor(
        () => cleanupCalls.some((call) => call.roundId === hardRound.round.roundId),
        "hard timeout snapshot cleanup",
      );
      await waitFor(
        () =>
          runtime.stores.ledger
            .listEvents(sessionId, 100)
            .some((event) => event.eventType === "review_round_timed_out"),
        "hard timeout event",
      );
      const failedRound = runtime.stores.review.getRound(hardRound.round.roundId);
      assert.equal(failedRound?.status, "failed");
      const failedSeat = runtime.stores.review.getSeat(hardRound.round.roundId, "seat-a");
      assert.equal(failedSeat?.status, "failed");
      assert.equal(failedSeat?.nonceHash, null);
      assert.equal(
        runtime.spawnNonces.getTokenForActor(hardSeat.actorId ?? "", hardRound.round.roundId, "seat-a"),
        null,
      );
      assert.ok(stops.includes(hardSeat.actorId ?? ""));
      assert.equal(
        cleanupCalls.find((call) => call.roundId === hardRound.round.roundId)?.snapshotPath,
        hardRound.round.snapshotPath,
      );
      assert.equal(fakeTimers.pendingCount(), 0);
      assert.ok(
        fake.published.some(
          (entry) =>
            entry.channel === "belay" &&
            (entry.payload as { kind?: string; sessionId?: string }).kind === "state_changed" &&
            (entry.payload as { sessionId?: string }).sessionId === sessionId,
        ),
      );

      // Dispose clears any remaining timers.
      await startRound();
      assert.equal(fakeTimers.pendingCount(), 2);
      runtime.dispose();
      assert.equal(fakeTimers.pendingCount(), 0);
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E1b main-thread thread.idle attention reminder", () => {
  it("publishes a non-intrusive attention event for stale/protected/P0 and skips seat threads", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e1b-idle-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const fakeTimers = createFakeTimers();
      const { verifier } = createFakeVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        timers: fakeTimers.timers,
        defaultHostId: "host_local",
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        {
          title: "Main reminder",
          repoPath: REPO_PATH,
          threadId: "thr_main0001",
          projectId: "proj_sample0001",
        },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      runtime.stores.workspace.putGateLedger({
        ledgerId: "gtl_sample0001",
        sessionId,
        repoPath: REPO_PATH,
        tier: "fast",
        status: "passed",
        jobId: null,
        headSha: HEAD_SHA,
        treeFingerprintDigest: ALT_HASH,
        treeContentDigest: ALT_HASH,
        commands: ["npm test"],
        commandsDigest: ALT_HASH,
        commandResults: [],
        logPath: null,
        createdAt: 100,
        startedAt: 100,
        finishedAt: 200,
        updatedAt: 200,
      });
      runtime.stores.ledger.appendEvent({
        eventId: runtime.hash.randomId("evt"),
        sessionId,
        eventType: "protected_violation",
        payload: { paths: [".belay/config.json"] },
        nowMs: 200,
      });
      const finding: ReviewFindingRecord = {
        findingKey: "core:p0-blocker",
        sessionId,
        roundId: "rvr_sample0001",
        defectClass: "correctness",
        severity: "P0",
        status: "open",
        title: "P0 blocker",
        detail: "Synthetic P0 finding",
        file: "src/index.ts",
        line: 1,
        symbol: "main",
        evidence: ["proof"],
        raisedBy: ["seat-a"],
        disputeCount: 0,
        disputeReason: null,
        closureProof: null,
        closedBy: null,
        updatedAt: 200,
      };
      runtime.stores.review.upsertFindings([finding], 200);

      fake.emit("thread.idle", { thread: { id: "thr_main0001" } });
      fake.emit("thread.idle", { thread: { id: "thr_main0001" } });
      await waitFor(
        () =>
          fake.published.some(
            (entry) =>
              entry.channel === "belay" &&
              (entry.payload as { kind?: string }).kind === "attention",
          ),
        "main thread attention event",
      );
      const attention = fake.published
        .map((entry) => entry.payload as Record<string, unknown>)
        .find((payload) => payload["kind"] === "attention");
      assert.ok(attention);
      assert.equal(attention["sessionId"], sessionId);
      const reasons = attention["reasons"] as string[];
      assert.ok(reasons.includes("stale_gate"));
      assert.ok(reasons.includes("protected_violation"));
      assert.ok(reasons.includes("open_p0"));
      const attentionCount = fake.published.filter(
        (entry) => (entry.payload as { kind?: string }).kind === "attention",
      ).length;
      assert.equal(attentionCount, 1, "rapid duplicate thread.idle events must be deduplicated");

      // Unconfigured model override must list enabled profiles and hint to omit seats.
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              seats: [{ seatKey: "custom", providerId: "pi", model: "unconfigured/model" }],
              isolationMode: "snapshot",
            },
            agentToolCaller({}),
          ),
        /Enabled profiles:.*Omit "seats"/u,
      );

      // Running/authorized seat thread.idle must go through seat settlement and never
      // emit the main-thread attention reminder, even if originThreadId matches it.
      const started = await runtime.reviews.start({
        sessionId,
        repoPath: REPO_PATH,
        seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
        isolationMode: "snapshot",
        softTimeoutMin: 1,
        hardTimeoutMin: 2,
      });
      const seat = runtime.stores.review.getSeat(started.round.roundId, "seat-a");
      assert.ok(seat?.actorId);
      const meta = runtime.metaStore.getSessionMeta(sessionId);
      assert.ok(meta);
      runtime.metaStore.upsertSessionMeta({ ...meta, originThreadId: seat.actorId });
      fake.emit("thread.idle", { thread: { id: seat.actorId } });
      await waitFor(
        () => runtime.stores.review.getRound(started.round.roundId)?.status === "failed",
        "seat idle settlement",
      );
      // Wait for the one-shot Core terminal settlement before tearing down the ledger.
      await waitFor(
        () => runtime.stores.review.getRound(started.round.roundId)?.terminalHandledAt != null,
        "seat idle terminal settlement",
      );
      assert.equal(
        fake.published.filter(
          (entry) => (entry.payload as { kind?: string }).kind === "attention",
        ).length,
        attentionCount,
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

