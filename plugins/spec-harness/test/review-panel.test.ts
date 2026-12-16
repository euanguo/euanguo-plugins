import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type FindingRecord,
  type ModelCandidate,
  type ReviewVoteRecord,
  createEmptyCascades,
} from "../lib/schemas.ts";
import { inferVendorFamily as inferSharedVendorFamily } from "../lib/vendor-family.ts";
import {
  inferVendorFamily,
  makeModelSignature,
  resolveEffectiveStageSkills,
  selectModelCandidate,
  selectParallelReviewPanel,
} from "../server/model-router.ts";
import { aggregateReviewPanel, assignReviewLenses } from "../server/review-panel.ts";

const NOW = 1_700_000_500_000;

function cand(
  id: string,
  providerId: string,
  model: string,
  extra: Partial<ModelCandidate> = {},
): ModelCandidate {
  return { id, providerId, model, enabled: true, ...extra };
}

function makeVote(
  slotIndex: number,
  overrides: Partial<ReviewVoteRecord> = {},
): ReviewVoteRecord {
  return {
    id: `rv_${slotIndex}`,
    runId: "run_panel_1",
    reviewRound: 1,
    slotIndex,
    threadId: `thr_rev_${slotIndex}`,
    candidateId: `c_${slotIndex}`,
    providerId: slotIndex === 0 ? "codex" : "antigravity-pro",
    model: slotIndex === 0 ? "gpt-5.4" : "gemini-4-hydrogen",
    vendorFamily: slotIndex === 0 ? "openai" : "google",
    lens: slotIndex === 0 ? "spec-and-edge" : "security-and-regressions",
    status: "submitted",
    verdict: "pass",
    summary: "Clean",
    findingsCount: 0,
    error: null,
    createdAt: NOW - 5000,
    completedAt: NOW,
    ...overrides,
  };
}

describe("vendor-family & parallel review panel", () => {
  it("infers Vendor Families accurately and avoids cross-provider same-family review collisions", () => {
    assert.equal(inferVendorFamily("claude-code", "claude-sonnet-4"), "anthropic");
    assert.equal(inferVendorFamily("pi", "anthropic/claude-opus-4"), "anthropic");
    assert.equal(inferVendorFamily("codex", "gpt-5.4"), "openai");
    assert.equal(inferVendorFamily("antigravity-pro", "gemini-4-hydrogen"), "google");
    assert.equal(inferVendorFamily("pi", "magpie/group/deepseek-v4.1-flash-free"), "deepseek");

    const cascades = {
      ...createEmptyCascades(),
      diff_review: [
        cand("r_same_family", "pi", "anthropic/claude-opus-4"),
        cand("r_diff_family", "codex", "gpt-5.4"),
      ],
    };
    const picked = selectModelCandidate({
      stage: "diff_review",
      hostId: "host_local",
      cascades,
      healthRecords: [],
      lastWorkerSignature: makeModelSignature("claude-code", "claude-sonnet-4"),
      heterogeneousReview: true,
      now: NOW,
    });
    assert.equal(picked.candidate?.id, "r_diff_family");
    assert.equal(picked.heterogeneousCollisionAvoided, true);
  });

  it("selects parallel heterogeneous review panel maximizing Vendor Family diversity and quota pool isolation", () => {
    const cascades = {
      ...createEmptyCascades(),
      diff_review: [
        cand("r1", "pi", "deepseek-v4", { quotaPoolKey: "pool-a" }),
        cand("r2", "codex", "gpt-5.4", { quotaPoolKey: "pool-b" }),
        cand("r3", "codex", "gpt-5.4-mini", { quotaPoolKey: "pool-b" }),
        cand("r4", "antigravity-pro", "gemini-4-hydrogen", { quotaPoolKey: "pool-c" }),
      ],
    };

    const panel = selectParallelReviewPanel({
      panelSize: 2,
      hostId: "host_local",
      cascades,
      healthRecords: [],
      lastWorkerSignature: makeModelSignature("pi", "deepseek-v4"),
      heterogeneousReview: true,
      now: NOW,
    });

    assert.equal(panel.members.length, 2);
    assert.deepEqual(
      panel.members.map((m) => m.vendorFamily),
      ["openai", "google"],
    );
    assert.deepEqual(assignReviewLenses(2), [
      "spec-and-edge",
      "security-and-regressions",
    ]);
  });

  it("enforces GAP != PASS and closure consensus across parallel reviewers", () => {
    const existingOpen: FindingRecord = {
      id: "fnd_existing",
      runId: "run_panel_1",
      chainKey: "security:src/auth.ts:authcheck",
      severity: "P1",
      maxSeverity: "P1",
      dimension: "security",
      file: "src/auth.ts",
      line: 22,
      title: "Missing token check",
      detail: "Endpoint skips token verification",
      fix: "Verify bearer token",
      status: "open",
      closureProof: null,
      reviewRound: 1,
      createdAt: NOW - 10_000,
      updatedAt: NOW - 10_000,
    };

    // Case 1: Reviewer #1 passes and closes finding, Reviewer #2 fails (GAP) -> MUST NOT PASS!
    const gapRes = aggregateReviewPanel({
      runId: "run_panel_1",
      reviewRound: 2,
      existingFindings: [],
      votes: [
        {
          vote: makeVote(0),
          payload: { verdict: "pass", summary: "Looks great", findings: [], closures: [] },
        },
        {
          vote: makeVote(1, { status: "failed", verdict: null, error: "Provider 503" }),
          payload: null,
        },
      ],
      treeTampered: false,
      now: NOW,
    });
    assert.equal(gapRes.effectivePassed, false);
    assert.equal(gapRes.allSubmitted, false);
    assert.equal(gapRes.gapErrors.length, 1);

    // Case 2: Reviewer #1 tries to close fnd_existing while Reviewer #2 re-raises same chainKey -> closure rejected!
    const conflictRes = aggregateReviewPanel({
      runId: "run_panel_1",
      reviewRound: 2,
      existingFindings: [existingOpen],
      votes: [
        {
          vote: makeVote(0),
          payload: {
            verdict: "pass",
            summary: "Looks fixed",
            findings: [],
            closures: [{ findingId: "fnd_existing", proof: "Added verifyToken middleware on line 24" }],
          },
        },
        {
          vote: makeVote(1, { verdict: "fail", findingsCount: 1 }),
          payload: {
            verdict: "fail",
            summary: "Bypass remains",
            findings: [
              {
                chainKey: "security:src/auth.ts:authcheck",
                severity: "P0",
                dimension: "security",
                file: "src/auth.ts",
                line: 24,
                title: "Missing token check",
                detail: "Middleware still bypasses OPTIONS/HEAD improperly",
                fix: "Enforce check before route handler",
              },
            ],
            closures: [],
          },
        },
      ],
      treeTampered: false,
      now: NOW,
    });
    assert.equal(conflictRes.effectivePassed, false);
    assert.equal(conflictRes.openBlockingCount, 1);
    assert.equal(conflictRes.rejectedClosures.length, 1);
    assert.equal(conflictRes.upserts[0]?.severity, "P0");

    // Case 3 (P2-1): Reviewer #2 re-raises by findingId with reworded title & no chainKey -> STILL blocks Reviewer #1 closure!
    const byIdConflict = aggregateReviewPanel({
      runId: "run_panel_1",
      reviewRound: 2,
      existingFindings: [existingOpen],
      votes: [
        {
          vote: makeVote(0),
          payload: {
            verdict: "pass",
            summary: "Looks fixed",
            findings: [],
            closures: [{ findingId: "fnd_existing", proof: "Added auth guard in router" }],
          },
        },
        {
          vote: makeVote(1, { verdict: "fail", findingsCount: 1 }),
          payload: {
            verdict: "fail",
            summary: "Auth check still bypassable",
            findings: [
              {
                findingId: "fnd_existing",
                severity: "P1",
                dimension: "code",
                file: "src/router.ts",
                line: 40,
                title: "Reworded auth bypass title",
                detail: "Unauthenticated request still reaches handler",
                fix: "Apply verifyToken before route dispatch",
              },
            ],
            closures: [],
          },
        },
      ],
      treeTampered: false,
      now: NOW,
    });
    assert.equal(byIdConflict.effectivePassed, false);
    assert.equal(byIdConflict.openBlockingCount, 1);
    assert.equal(byIdConflict.rejectedClosures.length, 1);
    // Re-raising by findingId updates existing finding rather than creating duplicate
    assert.equal(byIdConflict.upserts.length, 1);
    assert.equal(byIdConflict.upserts[0]?.id, "fnd_existing");

    // P2-3: Shared lib/vendor-family.ts is single source of truth for both server and UI
    assert.equal(inferVendorFamily, inferSharedVendorFamily);
    for (const [provider, model, expected] of [
      ["pi", "moonshot/kimi-k2", "moonshot"],
      ["pi", "zhipu/glm-4.7", "zhipu"],
      ["pi", "mistral/devstral-2", "mistral"],
      ["pi", "meta/llama-4-maverick", "meta"],
      ["pi", "google/gemma-3-27b", "google"],
    ] as const) {
      assert.equal(inferSharedVendorFamily(provider, model), expected);
    }
  });

  it("resolves effective per-stage skills with explicit empty project override", () => {
    const effective = resolveEffectiveStageSkills(
      {
        plan: ["software-design-philosophy"],
        spec_review: [],
        preflight: [],
        worker: ["oil-frontend"],
        worker_strong: [],
        diff_review: ["ce-code-review"],
        simplify: ["ce-simplify-code"],
        remediation: [],
      },
      {
        stageSkillsOverrides: {
          worker: [],
          diff_review: ["ce-code-review", "property-based-testing"],
        },
      },
    );
    assert.deepEqual(effective.worker, []);
    assert.deepEqual(effective.diff_review, ["ce-code-review", "property-based-testing"]);
    assert.deepEqual(effective.simplify, ["ce-simplify-code"]);
  });
});
