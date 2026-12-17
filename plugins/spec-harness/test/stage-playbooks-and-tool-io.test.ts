import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  DEFAULT_GLOBAL_SETTINGS,
  DEFAULT_STAGE_MODEL_CASCADES,
  DEFAULT_STAGE_SKILLS,
  type GateRunSummary,
  type RunDetail,
  type RunRecord,
  type WaveRecord,
  clarificationOptionSchema,
  globalSettingsSchema,
} from "../lib/schemas.ts";
import { findingClosureSchema, incomingFindingSchema } from "../server/findings.ts";
import {
  OPERATOR_CALL_ACTION_NAMES,
  OperatorActionError,
  summarizeRunDetail,
} from "../server/operator-actions.ts";
import {
  buildDiffReviewPrompt,
  buildManagedThreadInstructions,
  buildPlanPrompt,
  buildRemediationPrompt,
  buildSpecReviewPrompt,
} from "../server/prompts.ts";
import {
  BUILT_IN_STAGE_PLAYBOOKS,
  buildReviewStagePlaybook,
  getBuiltInStagePlaybook,
} from "../server/stage-playbooks.ts";
import {
  buildToolErrorResult,
  buildToolResult,
  classifyStructuredToolError,
  compactPayloadForAgent,
  formatGateSummaryForAgent,
  serializeToolText,
} from "../server/tool-io.ts";
import { planPreflightInputSchema, plannedWaveInputSchema } from "../server/wave-dag.ts";

function makeSampleRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const now = Date.now();
  return {
    id: "run_sample01",
    projectKey: "git:example/acme-app",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/work/acme-app",
    hostId: "host_local",
    changeId: "add-retry-policy",
    openspecRoot: "/work/.bb/plugins/spec-harness/host-data/spec-harness/specs/acme/openspec",
    specLocation: "external_managed",
    title: "Add Retry Policy",
    track: "standard",
    stage: "plan",
    status: "waiting_approval",
    baseSha: "abc1234",
    planStatus: "draft",
    planSummary: "Split into w1a and w1b parallel slices plus w2 test wave.",
    currentWaveIndex: 0,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    activeThreadId: null,
    originThreadId: null,
    lastParentNoticeKey: null,
    activeModelStage: "plan",
    activeCandidateId: "mc_1",
    activeProviderId: "pi",
    activeModel: "deepseek-v4",
    attemptedCandidateIds: ["mc_1"],
    compactedThreadIds: [],
    autoApprovePlan: false,
    lastWorkerProviderId: null,
    lastWorkerModel: null,
    effectiveConcurrency: 4,
    maxWaveConcurrency: 4,
    tokensUsed: 0,
    preflight: null,
    reviewPreFingerprint: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: "Wave DAG execution plan is ready for operator review.",
    startedAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

function makeSampleWave(overrides: Partial<WaveRecord> = {}): WaveRecord {
  const now = Date.now();
  return {
    id: "wave_1",
    runId: "run_sample01",
    seq: 1,
    waveKey: "w1a",
    title: "Implement helper A",
    dependsOn: [],
    executionMode: "parallel_slices",
    maxConcurrency: 1,
    taskItems: ["Implement module A"],
    allowedScope: ["src/a.ts"],
    exemplars: ["src/existing.ts"],
    negativeCases: ["Handles null input"],
    verifyCommands: ["npm test"],
    status: "pending",
    threadId: null,
    checkpointId: null,
    worktreePath: null,
    branchName: null,
    baseSha: null,
    mergedSha: null,
    mergeStatus: "none",
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    attemptedCandidateIds: [],
    lastActivityAt: null,
    lastSideEffectHash: null,
    stalledAt: null,
    fastGate: null,
    diffGuard: null,
    summary: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeCleanGate(kind: "fast" | "milestone"): GateRunSummary {
  const fp = {
    isGit: true,
    branch: "main",
    headSha: "abcdef1234567890abcdef1234567890abcdef12",
    dirtyCount: 0,
    statusHash: "a".repeat(64),
    diffHash: "b".repeat(64),
    combinedHash: "c".repeat(64),
  };
  return {
    kind,
    passed: true,
    treeTampered: false,
    beforeFingerprint: fp,
    afterFingerprint: fp,
    results: [
      {
        id: "g_1",
        name: "tests",
        command: "npm test",
        passed: true,
        exitCode: 0,
        durationMs: 120,
        timedOut: false,
        required: true,
        outputTail: "all green verbose log ".repeat(50),
      },
    ],
    ranAt: Date.now(),
  };
}

describe("Built-in stage playbooks & AI Tool I/O optimization", () => {
  it("provides slim, self-consistent built-in playbooks for all 7 active stages within compact budgets and respects enableBuiltInStagePlaybooks toggle", () => {
    const expectedStages = [
      "spec_review",
      "preflight",
      "plan",
      "waves",
      "review",
      "remediation",
      "simplify",
    ] as const;
    const compactBudgets: Record<(typeof expectedStages)[number], number> = {
      spec_review: 2_200,
      preflight: 1_900,
      plan: 4_200,
      waves: 3_200,
      review: 3_800,
      remediation: 2_600,
      simplify: 2_400,
    };
    for (const stage of expectedStages) {
      const pb = getBuiltInStagePlaybook(stage, true);
      assert.ok(pb, `Expected built-in playbook for stage ${stage}`);
      assert.ok(
        pb.content.length <= compactBudgets[stage],
        `Playbook ${stage} length ${pb.content.length} exceeded compact budget ${compactBudgets[stage]}`,
      );
      assert.equal(getBuiltInStagePlaybook(stage, false), null);
      const instructions = buildManagedThreadInstructions({
        run: makeSampleRun({ stage }),
        wave: stage === "waves" ? makeSampleWave() : null,
        openBlockingCount: 1,
        pendingAmendmentsCount: 0,
        builtInPlaybook: pb,
      });
      assert.ok(
        instructions.length < 24_000,
        `Managed instructions for ${stage} (${instructions.length} chars) must stay well below BB's 32 KiB cap`,
      );
    }
    assert.equal(getBuiltInStagePlaybook("completed", true), null);
    assert.equal(getBuiltInStagePlaybook("fast_gate", true), null);

    // SKILL.md stays slim and no longer carries Mode B managed-thread invariants
    const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const skillContent = fs.readFileSync(
      path.join(pluginRoot, "skills/spec-harness/SKILL.md"),
      "utf8",
    );
    assert.ok(skillContent.length <= 8_500, `SKILL.md too large: ${skillContent.length}`);
    assert.doesNotMatch(skillContent, /## Mode B/);
    assert.doesNotMatch(skillContent, /first-line blocked recovery/i);

    // Review playbook is dynamically trimmed per lens
    const reviewA = buildReviewStagePlaybook("spec-and-edge");
    const reviewB = buildReviewStagePlaybook("security-and-regressions");
    const reviewC = buildReviewStagePlaybook("convergence");
    const reviewGeneral = buildReviewStagePlaybook("general");
    assert.equal(buildReviewStagePlaybook(), reviewGeneral);
    assert.match(reviewA, /Lens A/);
    assert.doesNotMatch(reviewA, /Lens B|Lens C/);
    assert.match(reviewB, /Lens B/);
    assert.doesNotMatch(reviewB, /Lens A|Lens C/);
    assert.match(reviewC, /Lens C/);
    assert.doesNotMatch(reviewC, /Lens A|Lens B/);
    assert.match(reviewGeneral, /General Lens/);
    for (const lensText of [reviewA, reviewB, reviewC]) {
      assert.ok(lensText.length <= 3_000, `Single-lens review playbook too large: ${lensText.length}`);
    }
    assert.ok(reviewGeneral.length <= 3_800, `Merged review playbook too large: ${reviewGeneral.length}`);
    const reviewAConfig = getBuiltInStagePlaybook("review", true, { reviewLens: "spec-and-edge" });
    assert.ok(reviewAConfig);
    assert.equal(reviewAConfig.content, reviewA);
    assert.ok(reviewAConfig.content.length <= 3_000);
    assert.doesNotMatch(reviewAConfig.content, /Lens B|Lens C/);
    assert.equal(getBuiltInStagePlaybook("review", true), BUILT_IN_STAGE_PLAYBOOKS.review);

    // Key discipline checks and stale/contradictory wording removal
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /1 WAVE OBJECT = 1 FRESH WORKER THREAD/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /Expand → Migrate → Contract/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /allowedScope.*test/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /high-fan-in shared files/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /Single-Run Scope Hygiene/i);
    assert.doesNotMatch(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /mandatory on `strict`|~400–600 LOC|2–3 real repo/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.spec_review.content, /skip_specs: true/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.preflight.content, /spec_harness_record_preflight/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /real-seam/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /spec_harness_propose_amendment/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /Under `strict`/);
    assert.doesNotMatch(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /Mental Mutation Check|undeclared edits fail closed/i);
    assert.match(reviewB, /All Writers of Shared Lifecycle State/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.review.content, /Re-Verification Discipline \(Round 2\+ Anti-Moving-Goalposts\)/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.review.content, /closures: \[\{ findingId, proof \}\]/);
    assert.doesNotMatch(BUILT_IN_STAGE_PLAYBOOKS.review.content, /Anchor 100|Anchor 75|Reverse Scope/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.remediation.content, /2-Strike/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.remediation.content, /Confirm root cause first/i);
    assert.doesNotMatch(BUILT_IN_STAGE_PLAYBOOKS.remediation.content, /Red-Capable|rank 3–5 hypotheses|3–5 falsifiable/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.simplify.content, /no changes needed/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.simplify.content, /behavioral coverage|assertion strength/i);
    assert.doesNotMatch(BUILT_IN_STAGE_PLAYBOOKS.simplify.content, /Never delete, weaken, rename, move, merge/i);

    // Cross-stage prompt handoff consistency: preflight.callers -> plan, premiseStrikes -> remediation
    const planPrompt = buildPlanPrompt({
      run: makeSampleRun({
        preflight: {
          summary: "Found shared schema",
          exemplars: ["src/a.ts"],
          callers: ["src/router.ts calls parseState"],
          risks: ["index.ts hotspot"],
          negativeCases: ["null input"],
          recordedAt: Date.now(),
        },
      }),
      existingWaves: [],
    });
    assert.match(planPrompt, /Callers & Shared State Writers: src\/router\.ts calls parseState/);
    assert.match(planPrompt, /Max Parallel Slices: 4/);

    // Single-pass standard planning (no prior preflight) instructs planner to ground & optionally submit preflight inline
    const singlePassPlanPrompt = buildPlanPrompt({
      run: makeSampleRun({ preflight: null }),
      existingWaves: [],
    });
    assert.match(singlePassPlanPrompt, /### Single-Pass Grounding \+ Wave DAG Planning/);
    assert.match(singlePassPlanPrompt, /preflight\?/);

    // P1-1: When enableBuiltInStagePlaybooks=false, plan/review prompts must NOT emit dangling Playbook pointers
    // and MUST provide self-contained fallback rules/schemas.
    const planPromptNoPlaybook = buildPlanPrompt({
      run: makeSampleRun(),
      existingWaves: [],
      builtInPlaybookEnabled: false,
    });
    assert.ok(!planPromptNoPlaybook.includes("Playbook in your system instructions"));
    assert.match(planPromptNoPlaybook, /### Wave DAG Design Rules/);
    assert.match(planPromptNoPlaybook, /exclusive_singleton/);

    const specReviewNoPlaybook = buildSpecReviewPrompt({
      run: makeSampleRun({ stage: "spec_review" }),
      builtInPlaybookEnabled: false,
    });
    assert.match(specReviewNoPlaybook, /closures: \[\{ findingId, proof \}\]/);
    assert.match(specReviewNoPlaybook, /'spec'\|'code'\|'convergence'\|'security'\|'goodhart'/);

    const diffReviewWithSignals = buildDiffReviewPrompt({
      run: makeSampleRun({ stage: "review" }),
      findings: [],
      auditSignals: [
        {
          ruleId: "test-skip-added",
          severity: "warn",
          file: "test/sample.test.ts",
          line: 14,
          message: "Added skipped/focused test directive (.skip() in \"test/sample.test.ts\").",
          excerpt: "it.skip(...)",
        },
      ],
      diffStat: "src/a.ts | 2 +-",
      unifiedDiff: "+export const a = 1;",
      diffTruncated: false,
      builtInPlaybookEnabled: false,
    });
    assert.match(diffReviewWithSignals, /## Automated Audit Signals \(Verify Semantically\)/);
    assert.match(diffReviewWithSignals, /\[test-skip-added\] `test\/sample\.test\.ts:14`/);
    assert.ok(
      diffReviewWithSignals.indexOf("## Automated Audit Signals (Verify Semantically)") <
        diffReviewWithSignals.indexOf("### Audit Scope"),
      "Automated Audit Signals must be rendered at the top before Audit Scope",
    );

    const diffReviewNoPlaybook = buildDiffReviewPrompt({
      run: makeSampleRun({ stage: "review" }),
      findings: [],
      diffStat: "src/a.ts | 2 +-",
      unifiedDiff: "+const x = 1;",
      diffTruncated: false,
      builtInPlaybookEnabled: false,
    });
    assert.match(diffReviewNoPlaybook, /closures: \[\{ findingId, proof \}\]/);
    assert.match(diffReviewNoPlaybook, /'spec'\|'code'\|'convergence'\|'security'\|'goodhart'/);

    const remPrompt = buildRemediationPrompt({
      run: makeSampleRun({ stage: "remediation", premiseStrikes: 1 }),
      wave: null,
      findings: [],
      lastGateFailure: null,
      lastDiffGuard: null,
    });
    assert.match(remPrompt, /Premise Strikes: 1/);
    assert.match(remPrompt, /Stop patching the failed premise/i);
    assert.doesNotMatch(remPrompt, /rank 3–5 hypotheses/i);

    // P2-F: Repeat blind-review remediation (reviewRound >= 2 even when premiseStrikes === 0) also warns to falsify prior assumptions
    const repeatReviewRemPrompt = buildRemediationPrompt({
      run: makeSampleRun({ stage: "remediation", premiseStrikes: 0, reviewRound: 2 }),
      wave: null,
      findings: [],
      lastGateFailure: null,
      lastDiffGuard: null,
    });
    assert.match(repeatReviewRemPrompt, /Review Round #2 repeat remediation/i);

    // Compact prompt volume regression guards (Route B Wave 3 prompt slimming)
    assert.ok(planPrompt.length < 2_400, `planPrompt too large: ${planPrompt.length}`);
    assert.ok(
      specReviewNoPlaybook.length < 1_500,
      `specReviewNoPlaybook too large: ${specReviewNoPlaybook.length}`,
    );
    assert.ok(
      diffReviewNoPlaybook.length < 2_200,
      `diffReviewNoPlaybook too large: ${diffReviewNoPlaybook.length}`,
    );
    assert.ok(remPrompt.length < 2_200, `remPrompt too large: ${remPrompt.length}`);

    // Toggle off omits built-in playbook cleanly
    const withoutPlaybook = buildManagedThreadInstructions({
      run: makeSampleRun(),
      wave: null,
      openBlockingCount: 0,
      pendingAmendmentsCount: 0,
      builtInPlaybook: getBuiltInStagePlaybook("plan", false),
    });
    assert.ok(!withoutPlaybook.includes("Built-In Stage Playbook:"));

    // GlobalSettings defaults enableBuiltInStagePlaybooks to true
    assert.equal(globalSettingsSchema.parse({}).enableBuiltInStagePlaybooks, true);
  });

  it("compacts tool payloads, strips null/empty noise, enforces strict maxChars truncation, and trims fingerprints in concise mode", () => {
    const compacted = compactPayloadForAgent({
      ok: true,
      passed: false,
      count: 0,
      blockedReason: null,
      changes: [],
      openBlockingFindings: [],
      pendingAmendments: [],
      slots: [],
      compactedThreadIds: [],
      attemptedCandidateIds: [],
      cascades: { plan: [], worker: [] },
      stageSkills: {},
      antiGoodhart: {
        enabled: true,
        protectedGlobs: [],
        disabledBuiltins: [],
        customRules: [],
      },
      nested: {
        worktreePath: null,
        dependsOn: [],
        allowedScope: [],
        verifyCommands: [],
        serviceTiers: [],
        results: [],
        title: "Wave 1",
      },
    }) as Record<string, unknown>;

    assert.equal(compacted.ok, true);
    assert.equal(compacted.passed, false);
    assert.equal(compacted.count, 0);
    assert.equal("blockedReason" in compacted, false);
    // P2-6 & P2-B: Semantically meaningful empty collections & config/security fields MUST be preserved;
    // only null fields & explicit telemetry noise arrays are stripped.
    assert.deepEqual(compacted.changes, []);
    assert.deepEqual(compacted.openBlockingFindings, []);
    assert.deepEqual(compacted.pendingAmendments, []);
    assert.deepEqual(compacted.slots, []);
    assert.deepEqual(compacted.cascades, { plan: [], worker: [] });
    assert.deepEqual(compacted.stageSkills, {});
    assert.deepEqual(compacted.antiGoodhart, {
      enabled: true,
      protectedGlobs: [],
      disabledBuiltins: [],
      customRules: [],
    });
    assert.equal("compactedThreadIds" in compacted, false);
    assert.equal("attemptedCandidateIds" in compacted, false);
    assert.deepEqual(compacted.nested, {
      dependsOn: [],
      allowedScope: [],
      verifyCommands: [],
      serviceTiers: [],
      results: [],
      title: "Wave 1",
    });

    // Compact JSON has no pretty-print newlines/indentation waste
    const compactRes = buildToolResult({ runId: "run_1", status: "running", extra: null });
    const compactText = compactRes.content[0]?.text ?? "";
    assert.ok(!compactText.includes("\n  "));
    assert.deepEqual(JSON.parse(compactText), { runId: "run_1", status: "running" });

    // P2-5: Hard character cap holds strictly across tiny caps, long custom hints, quotes & surrogate pairs
    const huge = {
      items: Array.from({ length: 200 }, (_, i) => ({
        id: i,
        body: `quote\\"slash\\\\🚀🔥${"x".repeat(40)}`,
      })),
    };
    for (const cap of [1, 10, 18, 24, 60, 100, 200, 512, 1_024]) {
      const out = serializeToolText(huge, {
        maxChars: cap,
        hintOnTruncate: "H".repeat(300),
      });
      assert.ok(
        out.length <= cap,
        `serializeToolText exceeded cap=${cap}: got length=${out.length}`,
      );
      if (cap >= 18) {
        const parsed = JSON.parse(out) as { truncated: boolean };
        assert.equal(parsed.truncated, true, `cap=${cap} must emit valid truncated JSON`);
      }
    }
    const truncatedText = serializeToolText(huge, { maxChars: 1_024 });
    assert.ok(truncatedText.length <= 1_024);
    const parsedTrunc = JSON.parse(truncatedText) as {
      truncated: boolean;
      originalChars: number;
      maxChars: number;
      hint: string;
      preview: string;
    };
    assert.equal(parsedTrunc.truncated, true);
    assert.ok(parsedTrunc.originalChars > 1_024);
    assert.match(parsedTrunc.hint, /concise/i);
    assert.ok(parsedTrunc.preview.length > 50);

    // P2-8: Gate summaries drop 64-char SHA fingerprints & passed outputTail in concise mode,
    // while detailed mode preserves full 8000-char outputTail AND `required` boolean.
    const cleanGate = makeCleanGate("milestone");
    const conciseGate = formatGateSummaryForAgent(cleanGate, "concise");
    assert.ok(conciseGate);
    assert.equal("beforeFingerprint" in conciseGate, false);
    assert.equal("afterFingerprint" in conciseGate, false);
    const conciseGateStr = JSON.stringify(conciseGate);
    assert.ok(!conciseGateStr.includes("a".repeat(64)));
    assert.ok(!conciseGateStr.includes("all green verbose log"));

    const firstResult = cleanGate.results[0];
    assert.ok(firstResult);
    const failedLongTail = `HEAD-${"E".repeat(6_500)}-TAIL`;
    const failingGate: GateRunSummary = {
      ...cleanGate,
      passed: false,
      results: [
        {
          ...firstResult,
          passed: false,
          exitCode: 1,
          required: true,
          outputTail: failedLongTail,
        },
      ],
    };
    const conciseFail = formatGateSummaryForAgent(failingGate, "concise") as {
      results: Array<{ outputTail?: string }>;
    };
    assert.equal(conciseFail.results[0]?.outputTail?.length, 800);
    const detailedGate = formatGateSummaryForAgent(failingGate, "detailed") as {
      beforeFingerprint: unknown;
      results: Array<{ outputTail: string; required: boolean }>;
    };
    assert.ok("beforeFingerprint" in detailedGate);
    assert.equal(detailedGate.results[0]?.outputTail, failedLongTail);
    assert.equal(detailedGate.results[0]?.required, true);

    // summarizeRunDetail omits duplicated activeWave in concise mode and provides nextHint
    const detail: RunDetail = {
      run: makeSampleRun({ milestoneGate: cleanGate }),
      project: {
        projectKey: "git:example/acme-app",
        displayName: "acme-app",
        bbProjectId: "proj_sample0001",
        identitySource: "git-common-dir",
        normalizedRemote: null,
        commonDir: null,
        workspacePath: "/work/acme-app",
        hostId: "host_local",
        defaultTrack: null,
        openspecRoot: null,
        fastGates: [],
        milestoneGates: [],
        antiGoodhartOverride: null,
        cascadeOverrides: {},
        stageSkillsOverrides: {},
        updatedAt: Date.now(),
      },
      waves: [makeSampleWave()],
      findings: [],
      amendments: [],
      clarifications: [],
      settledDecisions: [],
      reviewVotes: [],
      checkpoints: [],
      events: [],
      threads: [],
      holdouts: [],
      modelHealth: [],
      effectiveCascades: DEFAULT_STAGE_MODEL_CASCADES,
      effectiveStageSkills: DEFAULT_STAGE_SKILLS,
      budget: DEFAULT_GLOBAL_SETTINGS.budget,
    };
    const conciseSummary = summarizeRunDetail(detail, "concise");
    const detailedSummary = summarizeRunDetail(detail, "detailed");
    assert.equal("activeWave" in conciseSummary, false);
    assert.equal(conciseSummary.activeWaveKey, "w1a");
    assert.match(conciseSummary.nextHint, /plan\.approve/i);
    assert.ok("activeWave" in detailedSummary);
    assert.ok(
      serializeToolText(conciseSummary, { detail: "concise" }).length <
        JSON.stringify(detailedSummary, null, 2).length * 0.6,
    );
  });

  it("enforces strict action enum, complete Zod .describe() metadata on nested schemas, and structured recoverable errors", () => {
    // Strict action enum covers help, schema, and all 61 operator actions
    const actionEnum = z.enum(OPERATOR_CALL_ACTION_NAMES);
    assert.equal(actionEnum.safeParse("help").success, true);
    assert.equal(actionEnum.safeParse("schema").success, true);
    assert.equal(actionEnum.safeParse("run.assess_route").success, false);
    assert.equal(actionEnum.safeParse("spec.create").success, true);
    assert.equal(actionEnum.safeParse("plan.update_draft").success, true);
    assert.equal(actionEnum.safeParse("plan.approve").success, true);
    assert.equal(actionEnum.safeParse("wave.expand_scope").success, true);
    assert.equal(actionEnum.safeParse("wave.replan_slice").success, true);
    assert.equal(actionEnum.safeParse("run.update_options").success, true);
    assert.equal(actionEnum.safeParse("finding.uphold").success, true);
    assert.equal(actionEnum.safeParse("finding.approve_p0_waiver").success, true);
    assert.equal(actionEnum.safeParse("finding.reject_p0_waiver").success, true);
    assert.equal(actionEnum.safeParse("oversight.add_focus").success, true);
    assert.equal(actionEnum.safeParse("oversight.approve_milestone").success, true);
    assert.equal(actionEnum.safeParse("oversight.approve_delivery").success, true);
    assert.equal(actionEnum.safeParse("oversight.request_remediation").success, true);
    assert.equal(actionEnum.safeParse("run.approve_plan").success, false);
    assert.equal(OPERATOR_CALL_ACTION_NAMES.length, 63);

    // All nested stage tool schemas carry rich .describe() annotations
    for (const [key, field] of Object.entries(plannedWaveInputSchema.shape)) {
      assert.ok(field.description && field.description.length > 10, `plannedWaveInputSchema.${key} missing description`);
    }
    for (const [key, field] of Object.entries(incomingFindingSchema.shape)) {
      assert.ok(field.description && field.description.length > 10, `incomingFindingSchema.${key} missing description`);
    }
    for (const [key, field] of Object.entries(findingClosureSchema.shape)) {
      assert.ok(field.description && field.description.length > 10, `findingClosureSchema.${key} missing description`);
    }
    for (const [key, field] of Object.entries(clarificationOptionSchema.shape)) {
      assert.ok(field.description && field.description.length > 10, `clarificationOptionSchema.${key} missing description`);
    }
    assert.ok(planPreflightInputSchema.description && planPreflightInputSchema.description.length > 10);
    for (const [key, field] of Object.entries(planPreflightInputSchema.shape)) {
      assert.ok(field.description && field.description.length > 10, `planPreflightInputSchema.${key} missing description`);
    }

    // Structured recoverable errors classify DAG failures, Zod errors, and permission blocks cleanly
    const dagErr = classifyStructuredToolError(
      new Error("Concurrent parallel_slices waves w1a and w1b have overlapping allowedScope: src/index.ts"),
      { toolName: "spec_harness_submit_plan" },
    );
    assert.equal(dagErr.code, "invalid_wave_dag");
    assert.equal(dagErr.retryable, true);
    assert.match(dagErr.recoveryHint ?? "", /disjoint allowedScope/i);

    // P1-3: Generic "command_failed" wrapper MUST NOT short-circuit domain classifiers
    const wrappedDagErr = classifyStructuredToolError(
      new Error("Concurrent parallel_slices waves w1a and w1b have overlapping allowedScope: src/index.ts"),
      { toolName: "spec_harness_call", code: "command_failed" },
    );
    assert.equal(wrappedDagErr.code, "invalid_wave_dag");
    assert.equal(wrappedDagErr.retryable, true);
    assert.match(wrappedDagErr.recoveryHint ?? "", /disjoint allowedScope/i);

    const wrappedTamperErr = classifyStructuredToolError(
      new Error("Workspace tree tampered during read-only review"),
      { toolName: "spec_harness_call", code: "command_failed" },
    );
    assert.equal(wrappedTamperErr.code, "workspace_tampered");
    assert.equal(wrappedTamperErr.retryable, false);

    // P1-A: Real runtime stage/state mismatch errors classify as `invalid_stage_state` with recoveryHint
    for (const msg of [
      'Cannot approve plan while run run_1 is in stage "waves".',
      'Cannot reject plan while run run_1 is in stage "review".',
      'Action rejected: run run_1 is in stage "waves", expected one of ["plan"].',
      "Cannot pause completed run: run_1",
      'Stage "fast_gate" runs on Host and does not use a model thread.',
      'Wave w1 has status "passed" and does not require retry.',
      "Cannot clean up worktree while wave w1 is still running. Pause safely first.",
      "Cannot roll back while a slice merge is in progress for run run_1.",
      'Pending clarification "clr_1" was already resolved.',
    ]) {
      const stageErr = classifyStructuredToolError(new Error(msg), {
        toolName: "spec_harness_call",
        code: "command_failed",
      });
      assert.equal(stageErr.code, "invalid_stage_state", `Expected invalid_stage_state for: ${msg}`);
      assert.ok(stageErr.recoveryHint);
    }

    const permErr = classifyStructuredToolError(
      new Error("Permission denied: restricted thread"),
      { toolName: "spec_harness_call" },
    );
    assert.equal(permErr.code, "permission_denied");
    assert.equal(permErr.retryable, false);

    const zodParsed = plannedWaveInputSchema.safeParse({ waveKey: "bad key!", title: "x" });
    assert.equal(zodParsed.success, false);
    const zodErr = classifyStructuredToolError(zodParsed.error, {
      toolName: "spec_harness_submit_plan",
    });
    assert.equal(zodErr.code, "invalid_params");
    assert.equal(zodErr.retryable, true);
    assert.ok((zodErr.issues?.length ?? 0) >= 2);

    const opErr = new OperatorActionError("Invalid params", "invalid_value", "Use schema", [
      { path: "changeId", message: "Required" },
    ]);
    const toolErrRes = buildToolErrorResult(opErr, {
      toolName: "spec_harness_call",
      action: "spec.create",
      code: opErr.code,
      hint: opErr.hint,
      issues: opErr.issues,
    });
    assert.equal(toolErrRes.isError, true);
    const parsedErr = JSON.parse(toolErrRes.content[0]?.text ?? "{}") as {
      ok: boolean;
      error: { code: string; recoveryHint: string; retryable: boolean; issues: unknown[] };
    };
    assert.equal(parsedErr.ok, false);
    assert.equal(parsedErr.error.code, "invalid_value");
    assert.equal(parsedErr.error.retryable, true);
    assert.equal(parsedErr.error.issues.length, 1);
  });
});
