import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionRecord } from "../belay-core/domain/index.ts";
import { BUILTIN_BELAY_RECIPES } from "../lib/bb-policy.ts";
import type { ListedSkillSummary } from "../hooks/catalog-logic.ts";
import {
  AUDIT_STATUS_META,
  BREAKER_STATE_META,
  SCENARIO_VERDICT_META,
  SESSION_STATUS_LABELS,
  auditBannerCopy,
  filterSessions,
  filterSessionsByPaths,
  formatDurationMs,
  formatTimeShort,
  gateDurationMs,
  parseWorkbenchSubPath,
  selectThreadSession,
  selectThreadSessions,
  sessionAttentionTone,
  sessionNeedsAttention,
  shortDigest,
  shortSha,
  summarizeFindings,
} from "../hooks/cockpit-logic.ts";
import {
  buildRecipeMention,
  buildSkillMention,
  filterAndGroupComposerItems,
  flattenPickerItems,
  groupTierOfSkillSource,
} from "../hooks/composer-picker-logic.ts";

function makeSession(
  overrides: Partial<SessionRecord> & { originThreadId?: string | null; projectId?: string | null } = {},
): SessionRecord & { originThreadId: string | null; projectId: string | null } {
  return {
    sessionId: "ses_sample001",
    repoPath: "/repos/acme-app",
    targetBranch: "main",
    title: "订单通知改造",
    status: "active",
    baseSha: "1234567890abcdef",
    checkpointSha: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_001_000,
    originThreadId: null,
    projectId: null,
    ...overrides,
  };
}

function makeSkill(overrides: Partial<ListedSkillSummary> = {}): ListedSkillSummary {
  const name = overrides.name ?? "sample-check";
  return {
    name,
    rootDir: `/repos/acme-app/.agents/skills/${name}`,
    entryPath: `/repos/acme-app/.agents/skills/${name}/SKILL.md`,
    frontmatter: {
      name,
      description: "Verify synthetic sample constraints.",
    },
    source: "repo_agents",
    ...overrides,
  };
}

describe("cockpit-logic", () => {
  it("exposes metadata for every audit status, verdict, session status, and breaker state", () => {
    for (const status of [
      "verified",
      "verified_with_debt",
      "gate_failed",
      "stale_gate",
      "unverified_commit",
      "open_blocking_findings",
      "protected_violation",
    ] as const) {
      assert.ok(AUDIT_STATUS_META[status].label.length > 0);
      const copy = auditBannerCopy({
        auditStatus: status,
        scenarioCounts: { total: 4, pass: 3, stale: 0, fail: 1, blocked: 0 },
        openBlockingFindings: 2,
        openDebtCount: 1,
        activeRoundCount: 0,
        activeWorktreeCount: 0,
        hasSignoff: false,
      });
      assert.ok(copy.heading.length > 0);
      assert.ok(copy.detail.length > 0);
    }

    assert.equal(SCENARIO_VERDICT_META.PASS.label, "PASS");
    assert.equal(SCENARIO_VERDICT_META.FAIL.variant, "destructive");
    assert.equal(SCENARIO_VERDICT_META.BLOCKED.variant, "outline");
    assert.equal(SESSION_STATUS_LABELS.paused, "已暂停");
    assert.equal(BREAKER_STATE_META.TRIPPED.variant, "destructive");
  });

  it("never claims all contracts passed when BLOCKED, FAIL, or zero scenarios exist", () => {
    const mkAudit = (
      auditStatus: "verified" | "verified_with_debt",
      scenarioCounts: { total: number; pass: number; stale: number; fail: number; blocked: number },
      openDebtCount: number,
    ) =>
      auditBannerCopy({
        auditStatus,
        scenarioCounts,
        openBlockingFindings: 0,
        openDebtCount,
        activeRoundCount: 0,
        activeWorktreeCount: 0,
        hasSignoff: false,
      });

    const debtBlocked = mkAudit("verified_with_debt", { total: 3, pass: 2, stale: 0, fail: 0, blocked: 1 }, 1);
    assert.match(debtBlocked.heading, /1 项待偿债务.*1 项场景未通过/u);
    assert.doesNotMatch(debtBlocked.detail, /核心验收已通过/u);
    assert.match(debtBlocked.detail, /2\/3/u);
    assert.match(debtBlocked.detail, /BLOCKED 1/u);

    const debtEmpty = mkAudit("verified_with_debt", { total: 0, pass: 0, stale: 0, fail: 0, blocked: 0 }, 2);
    assert.match(debtEmpty.detail, /尚未登记验收场景/u);
    assert.doesNotMatch(debtEmpty.detail, /核心验收已通过/u);

    const debtAllPass = mkAudit("verified_with_debt", { total: 2, pass: 2, stale: 0, fail: 0, blocked: 0 }, 1);
    assert.match(debtAllPass.detail, /验收场景 2\/2 已通过/u);

    const verifiedFail = mkAudit("verified", { total: 2, pass: 1, stale: 0, fail: 1, blocked: 0 }, 0);
    assert.match(verifiedFail.heading, /1 项场景待完成/u);
    assert.doesNotMatch(verifiedFail.heading, /全部契约通过/u);
    assert.match(verifiedFail.detail, /FAIL 1/u);

    const verifiedEmpty = mkAudit("verified", { total: 0, pass: 0, stale: 0, fail: 0, blocked: 0 }, 0);
    assert.match(verifiedEmpty.heading, /尚未登记验收场景/u);
    assert.doesNotMatch(verifiedEmpty.heading, /全部契约通过/u);

    const verifiedAllPass = mkAudit("verified", { total: 2, pass: 2, stale: 0, fail: 0, blocked: 0 }, 0);
    assert.equal(verifiedAllPass.heading, AUDIT_STATUS_META.verified.label);

    const unverifiedBlocked = auditBannerCopy({
      auditStatus: "unverified_commit",
      scenarioCounts: { total: 3, pass: 2, stale: 0, fail: 0, blocked: 1 },
      openBlockingFindings: 0,
      openDebtCount: 0,
      activeRoundCount: 0,
      activeWorktreeCount: 0,
      hasSignoff: false,
    });
    assert.match(unverifiedBlocked.heading, /待验收.*1 项场景未通过/u);
    assert.doesNotMatch(unverifiedBlocked.heading, /未经宿主机门禁验证/u);
    assert.match(unverifiedBlocked.detail, /BLOCKED 1/u);

    const unverifiedEmpty = auditBannerCopy({
      auditStatus: "unverified_commit",
      scenarioCounts: { total: 0, pass: 0, stale: 0, fail: 0, blocked: 0 },
      openBlockingFindings: 0,
      openDebtCount: 0,
      activeRoundCount: 0,
      activeWorktreeCount: 0,
      hasSignoff: false,
    });
    assert.match(unverifiedEmpty.heading, /尚未登记验收场景/u);
  });

  it("summarizes findings accurately and separates waived findings from closed ones", () => {
    const summary = summarizeFindings(
      [
        { findingKey: "f-p0", severity: "P0", status: "open" },
        { findingKey: "f-p1", severity: "P1", status: "disputed" },
        { findingKey: "f-p2", severity: "P2", status: "open" },
        { findingKey: "f-p3", severity: "P3", status: "open" },
        { findingKey: "f-fixed", severity: "P1", status: "fixed" },
        { findingKey: "f-waived", severity: "P0", status: "closed" },
        { findingKey: "f-stale-waived", severity: "P1", status: "open" },
      ],
      [{ findingKey: "f-waived" }, { findingKey: "f-stale-waived" }],
    );
    assert.deepEqual(summary, {
      openP0: 1,
      openP1: 2,
      openP2: 1,
      openP3: 1,
      openTotal: 5,
      closedTotal: 1,
      waivedTotal: 1,
    });
  });

  it("filters sessions by status, paths, and originThreadId ranking", () => {
    const s1 = makeSession({ sessionId: "ses_sample001", status: "paused", updatedAt: 100, originThreadId: "thr_sample0001" });
    const s2 = makeSession({ sessionId: "ses_sample002", status: "active", updatedAt: 50, originThreadId: "thr_sample0001" });
    const s3 = makeSession({ sessionId: "ses_sample003", status: "completed", repoPath: "/repos/acme-web", originThreadId: "thr_sample0002" });

    assert.equal(filterSessions([s1, s2, s3], "all").length, 3);
    assert.deepEqual(filterSessions([s1, s2, s3], "active").map((s) => s.sessionId), ["ses_sample002"]);
    assert.deepEqual(filterSessionsByPaths([s1, s2, s3], ["/repos/acme-web"]).map((s) => s.sessionId), ["ses_sample003"]);
    assert.equal(filterSessionsByPaths([s1, s2, s3], null).length, 3);

    const threadMatched = selectThreadSessions([s1, s2, s3], "thr_sample0001");
    assert.deepEqual(threadMatched.map((s) => s.sessionId), ["ses_sample002", "ses_sample001"]);
    assert.equal(selectThreadSession([s1, s2, s3], "thr_sample0001")?.sessionId, "ses_sample002");
  });

  it("parses workbench routes for sessions, skills, and config", () => {
    assert.deepEqual(parseWorkbenchSubPath(undefined), { space: "sessions", sessionId: null });
    assert.deepEqual(parseWorkbenchSubPath("sessions"), { space: "sessions", sessionId: null });
    assert.deepEqual(parseWorkbenchSubPath("/session/ses_sample001/"), { space: "sessions", sessionId: "ses_sample001" });
    assert.deepEqual(parseWorkbenchSubPath("skills"), { space: "skills" });
    assert.deepEqual(parseWorkbenchSubPath("config"), { space: "config" });
    assert.deepEqual(parseWorkbenchSubPath("settings"), { space: "config" });
    assert.deepEqual(parseWorkbenchSubPath("unknown"), { space: "sessions", sessionId: null });
  });

  it("detects sessions needing human attention (P0, tripped breaker, or required signoff)", () => {
    const base = {
      audit: {
        auditStatus: "verified" as const,
        scenarioCounts: { total: 1, pass: 1, stale: 0, fail: 0, blocked: 0 },
        openBlockingFindings: 0,
        openDebtCount: 0,
        activeRoundCount: 0,
        activeWorktreeCount: 0,
        hasSignoff: false,
      },
      breaker: {
        status: "CLOSED" as const,
        lastProgressDigest: null,
        seenProgressDigests: [],
        passedScenarioIds: [],
        everPassedScenarioIds: [],
        lastErrorSignature: null,
        consecutiveNoProgressCount: 0,
        consecutiveSameErrorCount: 0,
        tripReason: null,
        tripDetail: null,
        totalIterations: 1,
        updatedAt: 0,
      },
      findings: [],
      meta: {
        sessionId: "ses_sample001",
        projectId: null,
        hostId: null,
        environmentId: null,
        originThreadId: null,
        playbookId: null,
        signoff: null,
        updatedAt: 0,
      },
    };
    assert.equal(sessionNeedsAttention(base, false), false);
    assert.equal(sessionAttentionTone(base, false), null);
    assert.equal(sessionNeedsAttention(base, true), true);
    assert.equal(sessionAttentionTone(base, true), "warning");
    assert.equal(
      sessionAttentionTone({ ...base, audit: { ...base.audit, openDebtCount: 1 } }, false),
      "warning",
    );
    assert.equal(
      sessionAttentionTone(
        { ...base, audit: { ...base.audit, scenarioCounts: { total: 2, pass: 1, stale: 0, fail: 1, blocked: 0 } } },
        false,
      ),
      "warning",
    );
    assert.equal(
      sessionAttentionTone({ ...base, audit: { ...base.audit, openBlockingFindings: 1 } }, false),
      "critical",
    );
    assert.equal(
      sessionAttentionTone({ ...base, audit: { ...base.audit, auditStatus: "gate_failed" } }, false),
      "critical",
    );
    assert.equal(
      sessionAttentionTone({ ...base, audit: { ...base.audit, auditStatus: "protected_violation" } }, false),
      "critical",
    );
    assert.equal(sessionNeedsAttention({ ...base, breaker: { ...base.breaker, status: "TRIPPED" } }, false), true);
    assert.equal(sessionAttentionTone({ ...base, breaker: { ...base.breaker, status: "TRIPPED" } }, false), "critical");
    assert.equal(
      sessionNeedsAttention(
        {
          ...base,
          findings: [
            {
              findingKey: "f-1",
              sessionId: "ses_sample001",
              roundId: "rvr_sample001",
              defectClass: "correctness",
              severity: "P0",
              status: "open",
              title: "Crash",
              detail: "Nil deref",
              file: null,
              line: null,
              symbol: null,
              evidence: [],
              raisedBy: ["seat-primary"],
              disputeCount: 0,
              disputeReason: null,
              closureProof: null,
              closedBy: null,
              updatedAt: 0,
            },
          ],
        },
        false,
      ),
      true,
    );
  });

  it("formats SHAs, digests, durations, and timestamps cleanly", () => {
    assert.equal(shortSha("abcdef1234567890"), "abcdef1");
    assert.equal(shortSha(null), "—");
    assert.equal(shortDigest("0123456789abcdef"), "01234567");
    assert.equal(formatDurationMs(0), "0ms");
    assert.equal(formatDurationMs(450), "450ms");
    assert.equal(formatDurationMs(2300), "2.3s");
    assert.equal(formatDurationMs(65_000), "1m5s");
    assert.equal(gateDurationMs({ createdAt: 1000, finishedAt: 4500, commandResults: [] }), 3500);
    assert.equal(gateDurationMs({ createdAt: 1000, finishedAt: 4500, commandResults: [{ durationMs: 250 }, { durationMs: 750 }] }), 1000);
    assert.match(formatTimeShort(1_700_000_000_000), /^\d{2}:\d{2}:\d{2}$/u);
    assert.equal(formatTimeShort(Number.NaN), "—");
  });
});

describe("composer-picker-logic", () => {
  const skills: readonly ListedSkillSummary[] = [
    makeSkill({ name: "repo-lint", source: "repo_agents" }),
    makeSkill({ name: "global-docs", source: "global_agents", rootDir: "/home/u/.agents/skills/global-docs" }),
    makeSkill({ name: "lock-audit", source: "lockfile", rootDir: "/repos/acme-app/.belay/skills/lock-audit" }),
  ];

  it("maps skill sources to tier groups accurately", () => {
    assert.equal(groupTierOfSkillSource("repo_agents"), "project");
    assert.equal(groupTierOfSkillSource("global_agents"), "global");
    assert.equal(groupTierOfSkillSource("lockfile"), "builtin_skill");
    assert.equal(groupTierOfSkillSource("builtin"), "builtin_skill");
  });

  it("filters and groups built-in recipes and discovered skills", () => {
    const allGroups = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "", "all");
    assert.deepEqual(allGroups.map((g) => g.tier), ["builtin", "builtin_skill", "project", "global"]);
    assert.equal(flattenPickerItems(allGroups).length, BUILTIN_BELAY_RECIPES.length + skills.length);

    const recipeOnly = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "blind-review", "recipe");
    assert.equal(flattenPickerItems(recipeOnly).length, 1);
    assert.equal(flattenPickerItems(recipeOnly)[0]?.kind, "recipe");

    const potetoMatch = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "poteto-flow", "recipe");
    assert.equal(flattenPickerItems(potetoMatch).length, 1);
    assert.equal(flattenPickerItems(potetoMatch)[0]?.kind, "recipe");

    const storyMatch = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "release-story-hunt", "recipe");
    assert.equal(flattenPickerItems(storyMatch).length, 1);
    assert.equal(flattenPickerItems(storyMatch)[0]?.kind, "recipe");

    const stepMatch = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "blind", "recipe");
    assert.equal(flattenPickerItems(stepMatch).length, 2);

    const skillOnly = filterAndGroupComposerItems(BUILTIN_BELAY_RECIPES, skills, "global", "skill");
    assert.equal(flattenPickerItems(skillOnly).length, 1);
    assert.equal(flattenPickerItems(skillOnly)[0]?.kind, "skill");
  });

  it("builds `@belay` mention parts matching the server mention provider format", () => {
    const recipe = BUILTIN_BELAY_RECIPES[0];
    assert.ok(recipe);
    assert.deepEqual(buildRecipeMention(recipe), {
      provider: "belay",
      id: `recipe:${recipe.id}`,
      label: `配方 · ${recipe.title}`,
    });

    assert.deepEqual(buildSkillMention(skills[0] as ListedSkillSummary, "proj_sample0001"), {
      provider: "belay",
      id: "skills:proj_sample0001:repo-lint",
      label: "技能 · repo-lint",
    });

    assert.deepEqual(buildSkillMention(skills[0] as ListedSkillSummary, null), {
      provider: "belay",
      id: "skills::repo-lint",
      label: "技能 · repo-lint",
    });
  });
});
