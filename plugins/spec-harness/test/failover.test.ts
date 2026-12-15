import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_FAILOVER_POLICY,
  type ModelCandidate,
  type RunRecord,
  createEmptyCascades,
} from "../lib/schemas.ts";
import {
  buildHandoffCapsule,
  classifyTurnFailure,
  planFailover,
} from "../server/failover.ts";

const NOW = 1_700_000_200_000;

function makeRun(): RunRecord {
  return {
    id: "run_failover_1",
    projectKey: "gitdir_sample0001",
    projectName: "sample-portal",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/repos/sample-portal",
    hostId: "host_local",
    openspecRoot: null,
    specLocation: null,
    changeId: "refactor-checkout",
    title: "Refactor Checkout",
    track: "standard",
    stage: "waves",
    status: "waiting_agent",
    baseSha: "111aaaa",
    currentWaveIndex: 0,
    activeThreadId: "thr_sample0001",
    originThreadId: null,
    lastParentNoticeKey: null,
    activeModelStage: "worker",
    activeCandidateId: "m1",
    activeProviderId: "pi",
    activeModel: "model-a",
    lastWorkerProviderId: "pi",
    lastWorkerModel: "model-a",
    reviewPreFingerprint: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 0,
    attemptedCandidateIds: [],
    compactedThreadIds: [],
    autoApprovePlan: false,
    planStatus: "none",
    planSummary: null,
    maxWaveConcurrency: 4,
    effectiveConcurrency: 4,
    preflight: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: null,
    startedAt: NOW - 30_000,
    updatedAt: NOW - 1000,
    completedAt: null,
  };
}

describe("failover", () => {
  it("classifies transient, auth/billing, rate-limit, and context-window failures", () => {
    assert.equal(
      classifyTurnFailure({
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: false,
        httpStatusCode: 401,
        errorMessage: "USER_INACTIVE",
      }),
      "auth_or_billing",
    );
    assert.equal(
      classifyTurnFailure({
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: false,
        errorCategory: "rate-limit",
        httpStatusCode: 429,
      }),
      "rate_limit",
    );
    assert.equal(
      classifyTurnFailure({
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "context-window-exceeded",
      }),
      "context_window",
    );
    assert.equal(
      classifyTurnFailure({
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: false,
        errorCategory: "stream-disconnected",
      }),
      "transient",
    );
  });

  it("retries transient errors in-place up to maxRetries, then switches same-provider model on the EXACT same thread", () => {
    const m1: ModelCandidate = {
      id: "m1",
      providerId: "pi",
      model: "model-a",
      enabled: true,
      maxRetries: 1,
    };
    const m2: ModelCandidate = {
      id: "m2",
      providerId: "pi",
      model: "model-b",
      enabled: true,
      compactOnSwitch: true,
    };
    const cascades = { ...createEmptyCascades(), worker: [m1, m2] };
    const run = makeRun();

    const attempt1 = planFailover({
      run,
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        requestId: "req_1",
        attemptNumber: 1,
        inputAccepted: false,
        errorCategory: "overloaded",
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["m1"]),
      now: NOW,
    });
    assert.equal(attempt1.action, "retry_in_place");

    // Attempt 2 exceeds maxRetries -> same-provider switch reusing the SAME thread!
    const attempt2 = planFailover({
      run,
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        requestId: "req_2",
        attemptNumber: 2,
        inputAccepted: false,
        errorCategory: "overloaded",
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["m1"]),
      now: NOW,
    });
    assert.equal(attempt2.action, "switch_same_provider_same_thread");
    if (attempt2.action === "switch_same_provider_same_thread") {
      assert.equal(attempt2.threadId, "thr_sample0001");
      assert.equal(attempt2.toCandidate.id, "m2");
      assert.equal(attempt2.compactFirst, true);
      assert.ok(attempt2.cooldownCandidate);
    }
  });

  it("switches cross-provider by spawning a successor thread with Handoff Capsule, honoring inputAccepted safety split", () => {
    const m1: ModelCandidate = { id: "m1", providerId: "pi", model: "model-a", enabled: true };
    const m2: ModelCandidate = { id: "m2", providerId: "codex", model: "gpt-5.4", enabled: true };
    const cascades = { ...createEmptyCascades(), worker: [m1, m2] };
    const run = makeRun();

    const plan = planFailover({
      run,
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        httpStatusCode: 401,
        errorMessage: "unauthorized",
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["m1"]),
      now: NOW,
    });
    assert.equal(plan.action, "handoff_cross_provider_new_thread");
    if (plan.action === "handoff_cross_provider_new_thread") {
      assert.equal(plan.previousThreadId, "thr_sample0001");
      assert.equal(plan.toCandidate.providerId, "codex");
      assert.equal(plan.includeLiveGitSnapshot, true);
    }

    // With pauseOnMidTurnDirtyFailover=true and inputAccepted=true, pause cleanly
    const paused = planFailover({
      run,
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        httpStatusCode: 429,
      },
      cascades,
      healthRecords: [],
      policy: { ...DEFAULT_FAILOVER_POLICY, pauseOnMidTurnDirtyFailover: true },
      attemptedCandidateIds: new Set(["m1"]),
      now: NOW,
    });
    assert.equal(paused.action, "pause_for_human");

    const capsule = buildHandoffCapsule({
      run,
      wave: null,
      previousThreadId: "thr_sample0001",
      previousProviderId: "pi",
      previousModel: "model-a",
      failureReason: "HTTP 401",
      inputAccepted: true,
      transcriptDigest: "Implemented retry helper in src/retry.ts",
      gitStatusShort: " M src/retry.ts",
      gitDiffStat: " src/retry.ts | 14 ++++++++++++++",
    });
    assert.match(capsule, /@thread:thr_sample0001/);
    assert.match(capsule, /MID-TURN FAILURE/);
    assert.match(capsule, /src\/retry\.ts/);
  });

  it("compacts in-place ONCE on context-window-exceeded, then rotates instead of looping", () => {
    const m1: ModelCandidate = { id: "m1", providerId: "codex", model: "gpt-5.4", enabled: true };
    const m2: ModelCandidate = { id: "m2", providerId: "codex", model: "gpt-5.4-mini", enabled: true };
    const cascades = { ...createEmptyCascades(), worker: [m1, m2] };

    const first = planFailover({
      run: makeRun(),
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "context-window-exceeded",
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["m1"]),
      alreadyCompactedThread: false,
      now: NOW,
    });
    assert.equal(first.action, "compact_and_retry_same_thread");

    const second = planFailover({
      run: makeRun(),
      stage: "worker",
      currentCandidate: m1,
      signal: {
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "context-window-exceeded",
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["m1"]),
      alreadyCompactedThread: true,
      now: NOW,
    });
    assert.equal(second.action, "switch_same_provider_same_thread");
  });
});
