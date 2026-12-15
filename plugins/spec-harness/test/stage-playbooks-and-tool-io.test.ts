import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
  buildManagedThreadInstructions,
  buildPlanPrompt,
  buildRemediationPrompt,
} from "../server/prompts.ts";
import {
  BUILT_IN_STAGE_PLAYBOOKS,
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
import { plannedWaveInputSchema } from "../server/wave-dag.ts";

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
  it("provides deep, self-consistent built-in playbooks for all 7 active stages within BB's 32 KiB cap and respects enableBuiltInStagePlaybooks toggle", () => {
    const expectedStages = [
      "spec_review",
      "preflight",
      "plan",
      "waves",
      "review",
      "remediation",
      "simplify",
    ] as const;
    for (const stage of expectedStages) {
      const pb = getBuiltInStagePlaybook(stage, true);
      assert.ok(pb, `Expected built-in playbook for stage ${stage}`);
      assert.ok(
        pb.content.length >= 2_000 && pb.content.length <= 16_000,
        `Playbook ${stage} length ${pb.content.length} outside deep budget [2000..16000]`,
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

    // Key deep discipline checks across all 7 stage playbooks
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /1 WAVE OBJECT = 1 FRESH WORKER THREAD/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /Expand → Migrate → Contract/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /allowedScope.*test/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.spec_review.content, /skip_specs: true/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.preflight.content, /spec_harness_record_preflight/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /Mental Mutation Check/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.waves.content, /spec_harness_propose_amendment/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.review.content, /Anchor 100/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.review.content, /All Writers of Shared Lifecycle State/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.remediation.content, /2-Strike/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.remediation.content, /Red-Capable/i);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.simplify.content, /PROTECT PROOF TESTS/);
    assert.match(BUILT_IN_STAGE_PLAYBOOKS.simplify.content, /no changes needed/i);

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

    const remPrompt = buildRemediationPrompt({
      run: makeSampleRun({ stage: "remediation", premiseStrikes: 1 }),
      wave: null,
      findings: [],
      lastGateFailure: null,
      lastDiffGuard: null,
    });
    assert.match(remPrompt, /Premise Strikes: 1/);
    assert.match(remPrompt, /Falsify the premise first/i);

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
      pendingAmendments: [],
      nested: {
        worktreePath: null,
        dependsOn: [],
        results: [],
        title: "Wave 1",
      },
    }) as Record<string, unknown>;

    assert.equal(compacted.ok, true);
    assert.equal(compacted.passed, false);
    assert.equal(compacted.count, 0);
    assert.equal("blockedReason" in compacted, false);
    assert.deepEqual(compacted.changes, []);
    assert.equal("pendingAmendments" in compacted, false);
    assert.deepEqual(compacted.nested, { results: [], title: "Wave 1" });

    // Compact JSON has no pretty-print newlines/indentation waste
    const compactRes = buildToolResult({ runId: "run_1", status: "running", extra: null });
    const compactText = compactRes.content[0]?.text ?? "";
    assert.ok(!compactText.includes("\n  "));
    assert.deepEqual(JSON.parse(compactText), { runId: "run_1", status: "running" });

    // Hard character cap produces valid JSON truncation envelope strictly <= maxChars
    const huge = { items: Array.from({ length: 400 }, (_, i) => ({ id: i, body: "x".repeat(80) })) };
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

    // Gate summaries drop 64-char SHA fingerprints & passed outputTail in concise mode unless tampered
    const cleanGate = makeCleanGate("milestone");
    const conciseGate = formatGateSummaryForAgent(cleanGate, "concise");
    assert.ok(conciseGate);
    assert.equal("beforeFingerprint" in conciseGate, false);
    assert.equal("afterFingerprint" in conciseGate, false);
    const conciseGateStr = JSON.stringify(conciseGate);
    assert.ok(!conciseGateStr.includes("a".repeat(64)));
    assert.ok(!conciseGateStr.includes("all green verbose log"));

    const detailedGate = formatGateSummaryForAgent(cleanGate, "detailed");
    assert.ok(detailedGate && "beforeFingerprint" in detailedGate);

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
    // Strict action enum covers help, schema, and all 50 operator actions
    const actionEnum = z.enum(OPERATOR_CALL_ACTION_NAMES);
    assert.equal(actionEnum.safeParse("help").success, true);
    assert.equal(actionEnum.safeParse("schema").success, true);
    assert.equal(actionEnum.safeParse("spec.create").success, true);
    assert.equal(actionEnum.safeParse("plan.approve").success, true);
    assert.equal(actionEnum.safeParse("run.approve_plan").success, false);
    assert.equal(OPERATOR_CALL_ACTION_NAMES.length, 52);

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

    // Structured recoverable errors classify DAG failures, Zod errors, and permission blocks cleanly
    const dagErr = classifyStructuredToolError(
      new Error("Concurrent parallel_slices waves w1a and w1b have overlapping allowedScope: src/index.ts"),
      { toolName: "spec_harness_submit_plan" },
    );
    assert.equal(dagErr.code, "invalid_wave_dag");
    assert.equal(dagErr.retryable, true);
    assert.match(dagErr.recoveryHint ?? "", /disjoint allowedScope/i);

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
