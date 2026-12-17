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

  it("skips cooled-down/unavailable reviewer channels and backfills seats from remaining healthy cascade candidates", () => {
    const cascades = {
      ...createEmptyCascades(),
      diff_review: [
        cand("r_codex_1", "codex", "gpt-5.4", { quotaPoolKey: "pool-codex" }),
        cand("r_google_expired", "antigravity-pro", "gemini-4-hydrogen", {
          quotaPoolKey: "pool-google",
        }),
        cand("r_codex_2", "codex", "gpt-5.4-mini", { quotaPoolKey: "pool-codex" }),
        cand("r_pi_same_worker", "pi", "deepseek-v4", { quotaPoolKey: "pool-pi" }),
      ],
    };

    // Case 1: antigravity-pro is unavailable (OAuth expired); r_pi_same_worker is healthy -> fills 2 seats without seats_short
    const catalogOneDown = [
      {
        providerId: "codex",
        name: "Codex",
        available: true,
        permissionModes: ["full" as const],
        models: [
          {
            model: "gpt-5.4",
            displayName: "GPT 5.4",
            description: "",
            isDefault: true,
            reasoningLevels: [],
            defaultReasoningLevel: null,
            serviceTiers: [],
          },
          {
            model: "gpt-5.4-mini",
            displayName: "GPT 5.4 Mini",
            description: "",
            isDefault: false,
            reasoningLevels: [],
            defaultReasoningLevel: null,
            serviceTiers: [],
          },
        ],
        error: null,
      },
      {
        providerId: "antigravity-pro",
        name: "Antigravity Pro",
        available: false,
        permissionModes: ["full" as const],
        models: [],
        error: "OAuth expired",
      },
      {
        providerId: "pi",
        name: "Pi",
        available: true,
        permissionModes: ["full" as const],
        models: [
          {
            model: "deepseek-v4",
            displayName: "DeepSeek v4",
            description: "",
            isDefault: true,
            reasoningLevels: [],
            defaultReasoningLevel: null,
            serviceTiers: [],
          },
        ],
        error: null,
      },
    ];

    const panel = selectParallelReviewPanel({
      panelSize: 2,
      hostId: "host_local",
      cascades,
      healthRecords: [],
      catalog: catalogOneDown,
      lastWorkerSignature: makeModelSignature("pi", "deepseek-v4"),
      heterogeneousReview: true,
      now: NOW,
    });
    assert.equal(panel.members.length, 2);
    assert.deepEqual(
      panel.members.map((m) => m.candidate.id),
      ["r_codex_1", "r_pi_same_worker"],
    );

    // Case 2: Both antigravity-pro and pi are unavailable/in cooldown -> backfills with r_codex_2 (same quotaPoolKey) instead of failing short
    const panelSamePoolBackfill = selectParallelReviewPanel({
      panelSize: 2,
      hostId: "host_local",
      cascades,
      healthRecords: [
        {
          key: "host_local::pi::deepseek-v4",
          hostId: "host_local",
          providerId: "pi",
          model: "deepseek-v4",
          quotaPoolKey: "pool-pi",
          consecutiveFailures: 2,
          cooldownUntil: NOW + 60_000,
          lastError: "rate limited",
          updatedAt: NOW,
        },
      ],
      catalog: catalogOneDown,
      lastWorkerSignature: makeModelSignature("pi", "deepseek-v4"),
      heterogeneousReview: true,
      now: NOW,
    });
    assert.equal(panelSamePoolBackfill.members.length, 2);
    assert.deepEqual(
      panelSamePoolBackfill.members.map((m) => m.candidate.id),
      ["r_codex_1", "r_codex_2"],
    );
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

  it("dedupes cross-seat same-location P2 findings and blocks closure consensus on location matches", () => {
    const duplicatePanel = aggregateReviewPanel({
      runId: "run_panel_1",
      reviewRound: 1,
      existingFindings: [],
      votes: [
        {
          vote: makeVote(0),
          payload: {
            verdict: "pass",
            summary: "Minor non-blocking note",
            findings: [
              {
                severity: "P2",
                dimension: "code",
                file: "src/parser.ts",
                line: 18,
                title: "Missing null guard before parsing payload",
                detail: "English seat evidence",
                fix: "Add null guard",
              },
            ],
            closures: [],
          },
        },
        {
          vote: makeVote(1),
          payload: {
            verdict: "pass",
            summary: "Minor non-blocking note in Chinese",
            findings: [
              {
                severity: "P2",
                dimension: "code",
                file: "src/parser.ts",
                line: 18,
                title: "解析载荷前缺少空值保护",
                detail: "中文席位证据",
                fix: "补充空值保护",
              },
            ],
            closures: [],
          },
        },
      ],
      treeTampered: false,
      now: NOW,
    });
    assert.equal(duplicatePanel.upserts.length, 1, "heterogeneous seats must merge same-location P2");
    assert.equal(duplicatePanel.upserts[0]?.severity, "P2");
    assert.match(duplicatePanel.upserts[0]?.detail ?? "", /English seat evidence/);
    assert.match(duplicatePanel.upserts[0]?.detail ?? "", /中文席位证据/);
    assert.equal(duplicatePanel.openBlockingCount, 0);
    assert.equal(duplicatePanel.effectivePassed, true, "P2 must never block delivery");

    const existingOpen: FindingRecord = {
      id: "fnd_loc_consensus",
      runId: "run_panel_1",
      chainKey: "security:src/auth.ts:tokencheck",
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
    const locationClosureConflict = aggregateReviewPanel({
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
            closures: [
              {
                findingId: "fnd_loc_consensus",
                proof: "Added verifyToken middleware on auth route line 24",
              },
            ],
          },
        },
        {
          vote: makeVote(1),
          payload: {
            verdict: "fail",
            summary: "Auth check still bypassable",
            findings: [
              {
                severity: "P1",
                dimension: "security",
                file: "src\\Auth.ts",
                line: 22,
                title: "令牌校验缺失，存在绕过路径",
                detail: "中文席位证据：OPTIONS 请求仍绕过鉴权",
                fix: "对所有方法统一校验令牌",
              },
            ],
            closures: [],
          },
        },
      ],
      treeTampered: false,
      now: NOW + 1000,
    });
    assert.equal(locationClosureConflict.effectivePassed, false);
    assert.equal(locationClosureConflict.rejectedClosures.length, 1);
    assert.match(locationClosureConflict.rejectedClosures[0]?.reason ?? "", /consensus/i);
    assert.equal(locationClosureConflict.openBlockingCount, 1);
    assert.equal(locationClosureConflict.upserts.length, 1);
    assert.equal(locationClosureConflict.upserts[0]?.id, "fnd_loc_consensus");
    assert.match(locationClosureConflict.upserts[0]?.detail ?? "", /Endpoint skips token verification/);
    assert.match(locationClosureConflict.upserts[0]?.detail ?? "", /OPTIONS 请求仍绕过鉴权/);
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
