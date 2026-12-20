import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FINDING_SEVERITIES, ReviewVerdictOutputSchema, type FindingState,
  type GateLedgerRecord, type TreeFingerprint,
} from "../lib/domain-types.ts";
import {
  compilePlaybookToRoutingSkill, encodeWorkflowMentionId, parseWorkflowMentionId,
  PlaybookSpecSchema, ROUTING_SKILL_MAX_BYTES,
} from "../lib/playbook.ts";
import { DEFAULT_GLOBAL_POLICY, mergePoliciesMonotonic } from "../lib/policy-schema.ts";
import {
  assertAtomicSkills, compileSkillPackPrompt, SkillPackSpecSchema,
} from "../lib/skill-pack.ts";
import { evaluateCommitEligibility, evaluateSessionAudit } from "../kernel/commit-guard.ts";
import {
  guardFindingWaive, isBlockingFinding, reduceReviewVerdict,
} from "../kernel/finding-reducer.ts";
import { assignHeterogeneousSeats } from "../kernel/model-cascade.ts";
import {
  buildReviewVerdictContractText, buildReviewVerdictExample, compileReviewSeatPrompt,
} from "../kernel/review-prompt.ts";
import { DEFAULT_CAPABILITY_PROFILES } from "../lib/default-profiles.ts";
import potetoEngineering from "../playbooks/poteto-engineering.json" with { type: "json" };
import tddBugfix from "../playbooks/tdd-bugfix.json" with { type: "json" };
import openspecDelivery from "../playbooks/openspec-delivery.json" with { type: "json" };
import researchRfc from "../playbooks/research-rfc.json" with { type: "json" };
import securityHardening from "../playbooks/security-hardening.json" with { type: "json" };
import codeReviewPack from "../node-packs/code-review.json" with { type: "json" };
import potetoArchitectPack from "../node-packs/poteto-architect.json" with { type: "json" };
import potetoSimplifyPack from "../node-packs/poteto-simplify.json" with { type: "json" };
import researchPack from "../node-packs/research.json" with { type: "json" };
import parallelResearchPack from "../node-packs/parallel-research.json" with { type: "json" };

function fp(tag: string): TreeFingerprint {
  const hex = tag.repeat(64).slice(0, 64);
  return {
    algorithm: "sha256",
    statusDigest: hex,
    ignoredDigest: "0".repeat(64),
    untrackedDigest: hex,
    gitMetaDigest: "1".repeat(64),
    entryCount: 1,
    capturedAt: 1_000,
  };
}

function greenGate(treeFingerprint: TreeFingerprint, headSha: string | null = "aaaaaaa"): GateLedgerRecord {
  return {
    id: "gate_01",
    sessionId: "ses_sample01",
    tier: "fast",
    status: "passed",
    commands: ["npm test"],
    commandSetHash: "2".repeat(64),
    treeFingerprint,
    headSha,
    exitCode: 0,
    timedOut: false,
    durationMs: 120,
    outputTail: "ok",
    spillPath: null,
    jobId: null,
    createdAt: 1_000,
    finishedAt: 1_120,
  };
}

describe("v2 domain assets and prompt anti-drift", () => {
  const packs = [codeReviewPack, potetoArchitectPack, potetoSimplifyPack, researchPack, parallelResearchPack]
    .map((raw) => SkillPackSpecSchema.parse(raw));
  const playbooks = [potetoEngineering, tddBugfix, openspecDelivery, researchRfc, securityHardening]
    .map((raw) => PlaybookSpecSchema.parse(raw));

  it("validates all 5 built-in playbooks and 5 skill packs with linked IDs", () => {
    const packIds = new Set(packs.map((p) => p.id));
    for (const pb of playbooks) {
      for (const phase of pb.phases) {
        if (phase.skillPackId) assert.ok(packIds.has(phase.skillPackId), `missing pack ${phase.skillPackId}`);
      }
      for (const mode of ["full", "single_phase", "resume_from"] as const) {
        const compiled = compilePlaybookToRoutingSkill(pb, {
          packs,
          policy: DEFAULT_GLOBAL_POLICY,
          phaseId: pb.phases[0]!.id,
          mode,
        });
        const bytes = new TextEncoder().encode(compiled).byteLength;
        assert.ok(bytes <= ROUTING_SKILL_MAX_BYTES, `${pb.id} (${mode}) exceeded 1.4 KB: ${bytes}`);
        assert.ok(compiled.includes("wh_session"));
        assert.ok(compiled.includes("wh_gate"));
        assert.ok(compiled.includes("wh_review"));
        assert.ok(compiled.includes("wh_workspace"));
      }
    }
  });

  it("keeps review prompt contract and example strictly aligned with ReviewVerdictOutputSchema", () => {
    const contract = buildReviewVerdictContractText();
    for (const severity of FINDING_SEVERITIES) {
      assert.ok(contract.includes(JSON.stringify(severity)), `contract missing ${severity}`);
    }
    const example = buildReviewVerdictExample();
    const parsed = ReviewVerdictOutputSchema.parse(example);
    assert.ok(parsed.findings.some((f) => f.severity === "P3"));
    const prompt = compileReviewSeatPrompt({
      roundId: "rev_01",
      seatKey: "blast-radius",
      angle: "check regressions",
      fence: 1,
      task: "review sample change",
      repoPath: "/work/acme-app",
      diffBaseRef: "main",
      diffStat: "1 file changed",
      diffPatch: "+const ok = true;",
      openFindings: [{
        findingKey: "server/a.ts:10",
        chainKey: "server/a.ts:10",
        severity: "P1",
        status: "open",
        title: "issue",
        detail: "detail",
        file: "server/a.ts",
        line: 10,
        proof: null,
        raisedBy: ["secret-seat-model"],
        disputeCount: 0,
        closedBy: "secret-author",
        updatedAt: 1,
      }],
      skills: [],
    });
    assert.ok(!prompt.includes("secret-seat-model"));
    assert.ok(!prompt.includes("secret-author"));
    assert.ok(prompt.includes("wh_submit_review"));
    assert.ok(prompt.includes("# Inspection Strategy"));
    assert.ok(prompt.includes("targeted search or file outlines before reading full source files"));
    assert.ok(prompt.includes("Never sacrifice depth on real risk") || prompt.includes("Keep full rigor on real risk"));
    assert.ok(!/\b(antigravity|agy|claude|codex|gemini|openai)\b/iu.test(prompt), "inspection prompt must stay provider-agnostic");
    const incPrompt = compileReviewSeatPrompt({
      roundId: "rev_02", seatKey: "blast-radius", angle: "check regressions", fence: 1,
      task: "re-review sample change", repoPath: "/work/acme-app", diffBaseRef: "main",
      diffStat: "1 file changed", diffPatch: "+const ok = true;", openFindings: [], skills: [],
      incrementalDiff: { stat: "1 file changed", patch: "+const delta = 1;" },
    });
    assert.ok(incPrompt.includes("Start from ## Changes Since Previous Round, # Open Findings"));
  });

  it("caps the open-findings prompt block and keeps blocking findings first", () => {
    const openFindings: FindingState[] = Array.from({ length: 60 }, (_, index) => ({
      findingKey: `plan:${100 + index}-item-${index}`,
      chainKey: `chain-${index}`,
      severity: index === 59 ? "P0" : index % 3 === 0 ? "P1" : "P2",
      status: "open",
      title: `问题 ${index}`,
      detail: "细节".repeat(400),
      file: "docs/plan.md",
      line: 100 + index,
      proof: "证据".repeat(200),
      raisedBy: ["secret-seat-model"],
      disputeCount: 0,
      closedBy: "secret-author",
      updatedAt: 1,
    }));
    const prompt = compileReviewSeatPrompt({
      roundId: "rev_cap",
      seatKey: "blast-radius",
      angle: "check",
      fence: 1,
      task: "review plan",
      repoPath: "/work/acme-app",
      diffBaseRef: "HEAD",
      diffStat: "",
      diffPatch: "",
      openFindings,
      skills: [],
    });
    const start = prompt.indexOf("# Open Findings");
    const end = prompt.indexOf("# Skills");
    const block = prompt.slice(start, end);
    assert.ok(block.length < 14_000, `open findings block too large: ${block.length}`);
    assert.ok(block.includes("plan:159-item-59"), "P0 finding should survive the cap");
    assert.ok(block.includes("more open findings omitted"));
    assert.ok(!block.includes('wh_review(action="findings")'), "seat prompt must not reference unavailable wh_review tool");
    assert.ok(prompt.includes("Stay focused on the diff"));
    assert.ok(block.length < JSON.stringify(openFindings).length);
  });

  it("rejects Class B orchestrators in skill packs and splits budget fairly", () => {
    for (const bad of ["interrogate", "arena", "swarm", "poteto-mode", "figure-it-out", "workflow-harness", "spec-harness", "plugin:arena", "poteto_mode"]) {
      assert.throws(() => assertAtomicSkills([bad]), /NON_ATOMIC_SKILL/u);
    }
    const pack = SkillPackSpecSchema.parse({
      schemaVersion: 2,
      id: "multi-test",
      title: "Multi",
      profile: "researcher",
      workspaceMode: "repo_tree_readonly",
      skills: ["alpha", "beta", "missing-skill"],
      instructions: "Test fair budget splitting.",
    });
    const out = compileSkillPackPrompt(
      pack,
      [
        { name: "alpha", path: "/work/alpha/SKILL.md", body: "A".repeat(4000) },
        { name: "beta", path: "/work/beta/SKILL.md", body: "B".repeat(4000) },
      ],
      { totalBudgetChars: 1600, perSkillCapChars: 1000 },
    );
    assert.ok(out.includes("alpha"));
    assert.ok(out.includes("beta"));
    assert.ok(out.includes("read_file: /work/alpha/SKILL.md"));
    assert.ok(out.includes("read_file: /work/beta/SKILL.md"));
    assert.ok(out.includes("missing-skill"));
  });

  it("round-trips Composer mention wire codecs", () => {
    const cases = [
      "playbook:builtin:poteto-engineering",
      "phase:global:tdd-bugfix:blind_review:single",
      "phase:project_repo:openspec-delivery:implement:resume",
      "pack:project_external:code-review",
    ];
    for (const raw of cases) {
      const parsed = parseWorkflowMentionId(raw);
      assert.ok(parsed, `failed to parse ${raw}`);
      assert.equal(encodeWorkflowMentionId(parsed), raw);
    }
    assert.equal(parseWorkflowMentionId("preset:builtin:foo"), null);
    assert.equal(parseWorkflowMentionId("phase:builtin:foo:bar:invalid"), null);
  });

  it("enforces monotonic policy merge with default UI-only locks excluding delivery_signoff", () => {
    assert.deepEqual(DEFAULT_GLOBAL_POLICY.uiOnlyLocks, ["p0_waiver", "policy_relaxation"]);
    const blocked = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, {
      maxReviewSeats: 12,
      protectedGlobs: ["secrets/**"],
    });
    assert.equal(blocked.maxReviewSeats, DEFAULT_GLOBAL_POLICY.maxReviewSeats);
    assert.ok(blocked.protectedGlobs.includes("secrets/**"));
    assert.ok(blocked.relaxationWarnings.some((w) => w.field === "maxReviewSeats" && !w.applied));

    const relaxed = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, {
      maxReviewSeats: 10,
      allowRelaxation: true,
    });
    assert.equal(relaxed.maxReviewSeats, 10);
    assert.ok(relaxed.relaxationWarnings.some((w) => w.field === "maxReviewSeats" && w.applied));
  });
});

describe("finding reducer, heterogeneous cascade, and honest audit guard", () => {
  it("treats P3 as non-blocking, enforces cross-seat veto, waiver revocation, and UI-only P0 waive", () => {
    const p3Only = reduceReviewVerdict({
      existing: [],
      verdicts: [{
        seatKey: "s1",
        verdict: {
          verdict: "pass",
          summary: "minor note only",
          findings: [{
            findingKey: "src/a.ts:5-style",
            severity: "P3",
            status: "open",
            title: "minor wording",
            detail: "non-blocking note",
            file: "src/a.ts",
            line: 5,
          }],
          closures: [],
        },
      }],
      minBlockingSeverity: "P1",
      now: 10,
    });
    assert.equal(p3Only.effectivePassed, true);
    assert.equal(p3Only.openP3, 1);
    assert.equal(p3Only.openBlocking, 0);
    assert.equal(isBlockingFinding(p3Only.findings[0]!, "P2"), false);

    const existingWaived: FindingState = {
      findingKey: "src/auth.ts:12",
      chainKey: "auth-bypass",
      severity: "P1",
      status: "waived",
      title: "missing guard",
      detail: "detail",
      file: "src/auth.ts",
      line: 12,
      proof: null,
      raisedBy: ["s1"],
      disputeCount: 0,
      waiveReason: "temporary",
      closedBy: null,
      updatedAt: 5,
    };
    const escalated = reduceReviewVerdict({
      existing: [existingWaived],
      verdicts: [
        {
          seatKey: "s1",
          verdict: {
            verdict: "fail",
            summary: "actually P0",
            findings: [{
              findingKey: "src/auth.ts:12",
              chainKey: "auth-bypass",
              severity: "P0",
              status: "open",
              title: "missing guard",
              detail: "remote bypass",
              file: "src/auth.ts",
              line: 12,
            }],
            closures: [],
          },
        },
        {
          seatKey: "s2",
          verdict: {
            verdict: "pass",
            summary: "trying to close",
            findings: [],
            closures: [{ findingKey: "src/auth.ts:12", proof: "Added guard test proving fix works." }],
          },
        },
      ],
      now: 20,
    });
    assert.deepEqual(escalated.revokedWaivers, ["src/auth.ts:12"]);
    assert.equal(escalated.findings[0]?.status, "open");
    assert.equal(escalated.findings[0]?.severity, "P0");
    assert.equal(escalated.rejectedClosures[0]?.reason, "cross_seat_veto");

    const blockedWaive = guardFindingWaive({
      finding: escalated.findings[0]!,
      policy: DEFAULT_GLOBAL_POLICY,
      callerVerifiedUi: false,
    });
    assert.equal(blockedWaive.allowed, false);
    const allowedWaive = guardFindingWaive({
      finding: escalated.findings[0]!,
      policy: DEFAULT_GLOBAL_POLICY,
      callerVerifiedUi: true,
    });
    assert.equal(allowedWaive.allowed, true);
  });

  it("closes findings by stable identity without nearby-line or self-seat vetoes, and ignores duplicate closures", () => {
    const target: FindingState = {
      findingKey: "plan:174-health",
      chainKey: "health-integral",
      severity: "P0",
      status: "open",
      title: "health 计划无法落地",
      detail: "detail",
      file: "docs/plan.md",
      line: 174,
      proof: null,
      raisedBy: ["s1"],
      disputeCount: 0,
      closedBy: null,
      updatedAt: 1,
    };
    const verdict = (seatKey: string, line: number, findingKey: string, title: string) => ({
      seatKey,
      verdict: {
        verdict: "fail" as const,
        summary: "still checking",
        findings: [{
          findingKey,
          severity: "P1" as const,
          status: "open" as const,
          title,
          detail: "unrelated nearby issue",
          file: "docs/plan.md",
          line,
        }],
        closures: [{ findingKey: "plan:174-health", proof: "plan 174 已按建议修正并复核通过" }],
      },
    });
    const reduced = reduceReviewVerdict({
      existing: [target],
      verdicts: [
        verdict("s1", 176, "plan:176-other", "并发锁设计存在缺口"),
        verdict("s2", 188, "plan:188-other", "日志格式发生漂移"),
      ],
      minBlockingSeverity: "P1",
      now: 10,
    });
    const closed = reduced.findings.find((finding) => finding.findingKey === "plan:174-health");
    assert.equal(closed?.status, "closed");
    assert.equal(closed?.closedBy, "s1");
    // Duplicate closure from s2 is a no-op; nearby-line findings are not vetoes.
    assert.equal(reduced.rejectedClosures.length, 0);
    assert.equal(reduced.openBlocking, 2);

    // A genuine other-seat report of the same finding still vetoes the closure.
    const vetoed = reduceReviewVerdict({
      existing: [target],
      verdicts: [
        verdict("s1", 176, "plan:176-other", "并发锁设计存在缺口"),
        {
          seatKey: "s2",
          verdict: {
            verdict: "fail",
            summary: "same issue persists",
            findings: [{
              findingKey: "plan:174-health",
              chainKey: "health-integral",
              severity: "P0",
              status: "open",
              title: "health 计划无法落地",
              detail: "still broken",
              file: "docs/plan.md",
              line: 174,
            }],
            closures: [],
          },
        },
      ],
      minBlockingSeverity: "P1",
      now: 20,
    });
    assert.equal(vetoed.findings.find((finding) => finding.findingKey === "plan:174-health")?.status, "open");
    assert.ok(vetoed.rejectedClosures.some((rejected) => rejected.reason === "cross_seat_veto"));

    // Closures of findings already closed in a previous round are ignored, not rejected.
    const stale = reduceReviewVerdict({
      existing: [{ ...target, status: "closed", closedBy: "s1", proof: "closed earlier" }],
      verdicts: [{
        seatKey: "s2",
        verdict: {
          verdict: "pass",
          summary: "verify closed",
          findings: [],
          closures: [{ findingKey: "plan:174-health", proof: "confirmed already closed" }],
        },
      }],
      now: 30,
    });
    assert.equal(stale.rejectedClosures.length, 0);
    assert.equal(stale.effectivePassed, true);
  });

  it("merges CJK-title duplicates and treats minBlockingSeverity as the pass boundary", () => {
    const merged = reduceReviewVerdict({
      existing: [],
      verdicts: [{
        seatKey: "s1",
        verdict: {
          verdict: "fail",
          summary: "same issue twice",
          findings: [
            {
              findingKey: "plan:174-health-a",
              severity: "P1",
              status: "open",
              title: "计划的健康指标无法落地",
              detail: "first",
              file: "docs/plan.md",
              line: 174,
            },
            {
              findingKey: "plan:175-health-b",
              severity: "P1",
              status: "open",
              title: "计划的健康指标无法落地",
              detail: "second",
              file: "docs/plan.md",
              line: 176,
            },
          ],
          closures: [],
        },
      }],
      minBlockingSeverity: "P1",
      now: 40,
    });
    assert.equal(merged.findings.length, 1);

    const p2Only = reduceReviewVerdict({
      existing: [],
      verdicts: [{
        seatKey: "s1",
        verdict: {
          verdict: "fail",
          summary: "non-blocking only",
          findings: [{
            findingKey: "plan:180-p2",
            severity: "P2",
            status: "open",
            title: "minor issue",
            detail: "non-blocking under P1 threshold",
          }],
          closures: [],
        },
      }],
      minBlockingSeverity: "P1",
      now: 50,
    });
    assert.equal(p2Only.openBlocking, 0);
    assert.equal(p2Only.effectivePassed, true);
  });

  it("assigns distinct vendor families and degrades transparently when diversity runs out", () => {
    const profile = DEFAULT_CAPABILITY_PROFILES.find((p) => p.id === "reviewer_strong")!;
    const picked = assignHeterogeneousSeats({
      seatKeys: ["a", "b"],
      profile,
      heterogeneity: "prefer",
      cooldowns: [],
      nowMs: 1_000,
    });
    assert.equal(picked.ok, true);
    if (picked.ok) {
      assert.notEqual(picked.seats[0]!.vendorFamily, picked.seats[1]!.vendorFamily);
      assert.equal(picked.seats[0]!.degraded, false);
      assert.equal(picked.seats[1]!.degraded, false);
    }

    const cooling = assignHeterogeneousSeats({
      seatKeys: ["a", "b"],
      profile,
      heterogeneity: "prefer",
      cooldowns: [
        { providerId: "pi", model: "deepseek-v4.1-flash-free", untilMs: 10_000, reason: "429" },
        { providerId: "claude-code", model: "claude-sonnet-4-5", untilMs: 10_000, reason: "429" },
      ],
      nowMs: 1_000,
    });
    assert.equal(cooling.ok, true);
    if (cooling.ok) assert.equal(cooling.seats[1]!.degraded, true);

    const overridden = assignHeterogeneousSeats({
      seatKeys: ["a"],
      profile,
      heterogeneity: "none",
      cooldowns: [],
      nowMs: 1_000,
      override: { providerId: "pi", model: "custom/model", reasoningLevel: "max" },
    });
    assert.equal(overridden.ok, true);
    if (overridden.ok) {
      assert.equal(overridden.seats[0]!.candidate.model, "custom/model");
      assert.equal(overridden.seats[0]!.candidate.reasoningLevel, "max");
    }
  });

  it("computes honest auditStatus and optional delivery_signoff eligibility", () => {
    const f1 = fp("a");
    const f2 = fp("b");
    const policy = { gates: { fast: ["npm test"] }, uiOnlyLocks: DEFAULT_GLOBAL_POLICY.uiOnlyLocks };

    assert.equal(
      evaluateSessionAudit({
        baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
        gateLedgers: [greenGate(f1)], findings: [], protectedViolations: ["package-lock.json"], policy,
      }).auditStatus,
      "protected_violation",
    );
    assert.equal(
      evaluateSessionAudit({
        baseSha: "aaaaaaa", headSha: "bbbbbbb", currentFingerprint: f2,
        gateLedgers: [greenGate(f1, "aaaaaaa")], findings: [], protectedViolations: [], policy,
      }).auditStatus,
      "unverified_commit",
    );
    assert.equal(
      evaluateSessionAudit({
        baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f2,
        gateLedgers: [greenGate(f1)], findings: [], protectedViolations: [], policy,
      }).auditStatus,
      "stale_gate",
    );
    assert.equal(
      evaluateCommitEligibility({
        baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
        gateLedgers: [greenGate(f1)], findings: [], protectedViolations: [], policy,
      }).ok,
      true,
    );
    const needSignoff = evaluateCommitEligibility({
      baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
      gateLedgers: [greenGate(f1)], findings: [], protectedViolations: [], policy,
      requireHumanSignoff: true, signoffApproved: false,
    });
    assert.equal(needSignoff.ok, false);
    if (!needSignoff.ok) assert.equal(needSignoff.code, "SIGNOFF_REQUIRED");
  });

  it("reports gate_failed on newer tier failure over same fingerprint, recovers on green, and tracks reviewCoverage", () => {
    const f1 = fp("c");
    const policy = { gates: { fast: ["npm test"] }, uiOnlyLocks: DEFAULT_GLOBAL_POLICY.uiOnlyLocks };
    const fastPass: GateLedgerRecord = { ...greenGate(f1, "aaaaaaa"), id: "g_fast", tier: "fast", createdAt: 1_000, finishedAt: 1_100 };
    const milestoneFail: GateLedgerRecord = {
      ...greenGate(f1, "aaaaaaa"), id: "g_ms_fail", tier: "milestone", status: "failed", exitCode: 1, createdAt: 2_000, finishedAt: 2_100,
    };
    const milestonePass: GateLedgerRecord = {
      ...greenGate(f1, "aaaaaaa"), id: "g_ms_pass", tier: "milestone", status: "passed", exitCode: 0, createdAt: 3_000, finishedAt: 3_100,
    };

    const failedAudit = evaluateSessionAudit({
      baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
      gateLedgers: [fastPass, milestoneFail], findings: [], protectedViolations: [], policy,
    });
    assert.equal(failedAudit.auditStatus, "gate_failed");
    assert.deepEqual(failedAudit.failedGateTiers, ["milestone"]);
    assert.equal(failedAudit.reviewCoverage, "none");

    const blockedCommit = evaluateCommitEligibility({
      baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
      gateLedgers: [fastPass, milestoneFail], findings: [], protectedViolations: [], policy,
    });
    assert.equal(blockedCommit.ok, false);
    if (!blockedCommit.ok) assert.equal(blockedCommit.code, "GATE_FAILED");

    const recovered = evaluateSessionAudit({
      baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
      gateLedgers: [fastPass, milestoneFail, milestonePass], findings: [], protectedViolations: [], policy,
    });
    assert.equal(recovered.auditStatus, "verified");
    assert.deepEqual(recovered.failedGateTiers, []);

    for (const status of ["running", "incomplete", "failed", "passed", "cancelled"] as const) {
      const withRound = evaluateSessionAudit({
        baseSha: "aaaaaaa", headSha: "aaaaaaa", currentFingerprint: f1,
        gateLedgers: [fastPass], findings: [], protectedViolations: [], policy,
        reviewRounds: [{ status: "passed", createdAt: 10 }, { status, createdAt: 20 }],
      });
      assert.equal(withRound.reviewCoverage, status);
    }
  });
});
