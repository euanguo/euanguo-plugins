import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UI_ONLY_LOCK_LABELS } from "../hooks/catalog-logic.ts";
import {
  AUDIT_STATUS_META, REVIEW_COVERAGE_META, REVIEW_ROUND_META, REVIEW_SEAT_META,
  auditBannerCopy, auditBannerHeading, filterSessions, parseWorkbenchSubPath,
  selectThreadSession, selectThreadSessions, summarizeFindings,
} from "../hooks/cockpit-logic.ts";
import {
  buildPackMention, buildPhaseMention, buildPlaybookMention,
  filterAndGroupComposerItems, flattenPickerItems,
} from "../hooks/composer-picker-logic.ts";
import {
  compileLiveRoutingSkill, createEmptyPhaseDraft, createEmptyPlaybookDraft,
  createEmptySkillPackDraft, filterStudioCatalog, movePhase, parseSeatsCsv,
  removePhase, utf8ByteLength, validatePlaybookDraft, validateSkillPackDraft,
} from "../hooks/studio-logic.ts";
import type { PlaybookSummaryView, SessionSummaryView, SkillPackSummaryView } from "../hooks/use-workflow-data.ts";
import type { AuditStatus, FindingState } from "../lib/domain-types.ts";
import { ROUTING_SKILL_MAX_BYTES, parseWorkflowMentionId } from "../lib/playbook.ts";

const AUDIT_STATUSES: readonly AuditStatus[] = [
  "verified",
  "gate_failed",
  "stale_gate",
  "unverified_commit",
  "open_blocking_findings",
  "protected_violation",
];

const PLAYBOOKS: readonly PlaybookSummaryView[] = [
  {
    id: "poteto-engineering",
    title: "Poteto Engineering",
    description: "自适应交付",
    scope: "builtin",
    phaseCount: 4,
    phaseIds: ["frame", "implement", "blind_review", "deliver"],
    overriddenScopes: [],
  },
  {
    id: "team-flow",
    title: "团队定制流",
    description: "项目仓库级覆盖",
    scope: "project_repo",
    phaseCount: 2,
    phaseIds: ["plan", "ship"],
    overriddenScopes: ["global"],
  },
  {
    id: "global-flow",
    title: "全局通用流",
    description: "跨项目复用",
    scope: "global",
    phaseCount: 3,
    phaseIds: ["think", "build", "check"],
    overriddenScopes: [],
  },
  {
    id: "ext-flow",
    title: "外置项目流",
    description: "项目外置配置",
    scope: "project_external",
    phaseCount: 2,
    phaseIds: ["draft", "verify"],
    overriddenScopes: [],
  },
];

const PACKS: readonly SkillPackSummaryView[] = [
  {
    id: "code-review",
    title: "严格代码审查",
    description: "只读审查",
    scope: "builtin",
    profile: "reviewer_strong",
    workspaceMode: "repo_tree_readonly",
    skills: ["ce-code-review"],
    overriddenScopes: [],
  },
  {
    id: "local-audit",
    title: "安全检查",
    description: "项目自定义",
    scope: "project_external",
    profile: "reviewer_strong",
    workspaceMode: "repo_tree_readonly",
    skills: ["security-scan"],
    overriddenScopes: [],
  },
];

function makeSession(overrides: Partial<SessionSummaryView>): SessionSummaryView {
  return {
    sessionId: "ses_1",
    projectId: "proj_sample0001",
    projectKey: "proj_sample0001",
    hostId: "host_local",
    environmentId: "env_primary",
    repoPath: "/work/acme-app",
    baseBranch: "main",
    baseSha: "1111111111111111111111111111111111111111",
    originThreadId: "thr_sample0001",
    title: "示例会话",
    task: "重构订单通知",
    playbookId: "poteto-engineering",
    playbookScope: "builtin",
    activePhaseId: "implement",
    status: "active",
    signoffApprovedAt: null,
    signoffNote: null,
    decisions: [],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeFinding(overrides: Partial<FindingState>): FindingState {
  return {
    findingKey: "f-1",
    chainKey: "f-1",
    severity: "P1",
    status: "open",
    title: "示例问题",
    detail: "详细描述",
    file: "src/index.ts",
    line: 12,
    proof: "复现步骤",
    raisedBy: ["seat-a"],
    disputeCount: 0,
    closedBy: null,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("composer picker logic", () => {
  it("groups items in project -> global -> builtin order with repo before external", () => {
    const groups = filterAndGroupComposerItems(PLAYBOOKS, PACKS, "", "all");
    assert.deepEqual(groups.map((g) => g.label), ["当前项目", "全局", "内置"]);
    assert.deepEqual(
      groups[0]?.items.map((entry) => entry.item.id),
      ["team-flow", "ext-flow", "local-audit"],
    );
    assert.equal(flattenPickerItems(groups).length, 6);
  });

  it("filters by kind and search query across phase ids and skill names", () => {
    const onlyPacks = filterAndGroupComposerItems(PLAYBOOKS, PACKS, "security", "pack");
    assert.equal(flattenPickerItems(onlyPacks).length, 1);
    assert.equal(flattenPickerItems(onlyPacks)[0]?.item.id, "local-audit");

    const byPhase = filterAndGroupComposerItems(PLAYBOOKS, PACKS, "blind_review", "playbook");
    assert.deepEqual(flattenPickerItems(byPhase).map((e) => e.item.id), ["poteto-engineering"]);
  });

  it("encodes playbook, phase single/resume, and pack mentions losslessly", () => {
    const pb = PLAYBOOKS[0];
    const pk = PACKS[0];
    assert.ok(pb && pk);
    const m1 = buildPlaybookMention(pb);
    const m2 = buildPhaseMention(pb, { id: "implement", title: "实现" }, "single");
    const m3 = buildPhaseMention(pb, { id: "blind_review", title: "盲审" }, "resume");
    const m4 = buildPackMention(pk);

    assert.deepEqual(parseWorkflowMentionId(m1.id), { kind: "playbook", scope: "builtin", id: "poteto-engineering" });
    assert.deepEqual(parseWorkflowMentionId(m2.id), { kind: "phase", scope: "builtin", playbookId: "poteto-engineering", phaseId: "implement", mode: "single" });
    assert.deepEqual(parseWorkflowMentionId(m3.id), { kind: "phase", scope: "builtin", playbookId: "poteto-engineering", phaseId: "blind_review", mode: "resume" });
    assert.deepEqual(parseWorkflowMentionId(m4.id), { kind: "pack", scope: "builtin", id: "code-review" });
    assert.equal(m4.label, "单节点 · 严格代码审查");
  });
});

describe("cockpit logic & UI-only lock labels", () => {
  it("maps every audit status cleanly with honest blocking count", () => {
    for (const status of AUDIT_STATUSES) {
      assert.ok(AUDIT_STATUS_META[status].label.length > 0);
    }
    assert.equal(AUDIT_STATUS_META.verified.tone, "emerald");
    assert.equal(AUDIT_STATUS_META.gate_failed.tone, "destructive");
    assert.equal(AUDIT_STATUS_META.stale_gate.tone, "amber");
    assert.equal(AUDIT_STATUS_META.protected_violation.tone, "destructive");
    assert.equal(auditBannerHeading("open_blocking_findings", 3), "仍有 3 条阻断 Finding 未闭环");
    const baseAudit = {
      headSha: "6fdf25e000000000000000000000000000000000",
      baseSha: "6fdf25e000000000000000000000000000000000",
      latestGreenGateSha: "6fdf25e000000000000000000000000000000000",
      verifiedTreeMatches: true,
      openP0: 0, openP1: 0, openP2: 0, openP3: 0, openBlocking: 0,
      missingGateTiers: ["milestone" as const],
      failedGateTiers: [],
      reviewCoverage: "running" as const,
      protectedViolations: [],
      signoffRequired: false,
      signoffApproved: false,
      reason: "Missing green gate tier(s): milestone.",
    };
    const missingCopy = auditBannerCopy({ ...baseAudit, auditStatus: "stale_gate" });
    assert.equal(missingCopy.heading, "缺少必需绿灯门禁档位");
    assert.match(missingCopy.detail, /6fdf25e.*milestone/u);
    assert.equal(auditBannerCopy({ ...baseAudit, auditStatus: "stale_gate", latestGreenGateSha: null, verifiedTreeMatches: false }).heading, "尚未执行宿主机门禁");
    assert.equal(auditBannerCopy({ ...baseAudit, auditStatus: "stale_gate", missingGateTiers: [], verifiedTreeMatches: false }).heading, AUDIT_STATUS_META.stale_gate.label);
    for (const cov of ["none", "running", "incomplete", "failed", "passed", "cancelled"] as const) {
      assert.ok(REVIEW_COVERAGE_META[cov].label.length > 0);
    }
    assert.ok(REVIEW_ROUND_META.cancelled.label.length > 0);
    assert.ok(REVIEW_SEAT_META.cancelled.label.length > 0);
  });

  it("summarizes findings, selects active thread session, and filters workbench sessions", () => {
    const counts = summarizeFindings([
      makeFinding({ findingKey: "a", severity: "P0", status: "open" }),
      makeFinding({ findingKey: "b", severity: "P1", status: "open" }),
      makeFinding({ findingKey: "c", severity: "P2", status: "closed" }),
      makeFinding({ findingKey: "d", severity: "P3", status: "waived" }),
    ]);
    assert.deepEqual(counts, { openP0: 1, openP1: 1, openP2: 0, openP3: 0, openTotal: 2, closedTotal: 1, waivedTotal: 1 });

    const sessions = [
      makeSession({ sessionId: "ses_old", originThreadId: "thr_a", status: "completed", updatedAt: 9000 }),
      makeSession({ sessionId: "ses_wait", originThreadId: "thr_a", status: "awaiting_signoff", updatedAt: 1000 }),
      makeSession({ sessionId: "ses_paused", originThreadId: "thr_a", status: "paused", updatedAt: 8000 }),
      makeSession({ sessionId: "ses_other", originThreadId: "thr_b", status: "active", updatedAt: 5000 }),
    ];
    assert.equal(selectThreadSession(sessions, "thr_a")?.sessionId, "ses_wait");
    assert.deepEqual(selectThreadSessions(sessions, "thr_a").map((s) => s.sessionId), ["ses_wait", "ses_paused", "ses_old"]);
    assert.equal(selectThreadSession(sessions, "thr_none"), null);
    assert.deepEqual(filterSessions(sessions, "active").map((s) => s.sessionId), ["ses_other"]);
    assert.deepEqual(filterSessions(sessions, "paused").map((s) => s.sessionId), ["ses_paused"]);
    assert.deepEqual(filterSessions(sessions, "awaiting_signoff").map((s) => s.sessionId), ["ses_wait"]);
    assert.deepEqual(filterSessions(sessions, "completed").map((s) => s.sessionId), ["ses_old"]);
  });

  it("parses workbench subPaths and exposes all three v2 UI-only locks", () => {
    assert.deepEqual(parseWorkbenchSubPath(""), { space: "sessions", sessionId: null });
    assert.deepEqual(parseWorkbenchSubPath("session/ses_abc"), { space: "sessions", sessionId: "ses_abc" });
    assert.deepEqual(parseWorkbenchSubPath("studio/playbook/poteto-engineering"), {
      space: "studio", editKind: "playbook", editId: "poteto-engineering",
    });
    assert.deepEqual(parseWorkbenchSubPath("config"), { space: "config" });
    assert.equal(UI_ONLY_LOCK_LABELS.p0_waiver, "P0 豁免必须界面确认");
    assert.equal(UI_ONLY_LOCK_LABELS.policy_relaxation, "策略放宽必须界面确认");
    assert.equal(UI_ONLY_LOCK_LABELS.delivery_signoff, "交付签收需界面确认（可选）");
  });
});

describe("studio draft & live routing skill preview", () => {
  it("reorders phases, protects final phase removal, and parses review seats CSV", () => {
    const phases = [
      { ...createEmptyPhaseDraft(1), id: "alpha" },
      { ...createEmptyPhaseDraft(2), id: "beta" },
    ];
    assert.deepEqual(movePhase(phases, 0, 1).map((p) => p.id), ["beta", "alpha"]);
    assert.deepEqual(removePhase(phases, 0).map((p) => p.id), ["beta"]);
    const firstPhase = phases[0];
    assert.ok(firstPhase);
    assert.equal(removePhase([firstPhase], 0).length, 1);
    assert.deepEqual(parseSeatsCsv("a, b，a\nc"), ["a", "b", "c"]);
  });

  it("validates playbook/pack drafts, blocks Class B skills, and respects 1400 B budget", () => {
    const pbDraft = {
      ...createEmptyPlaybookDraft("project_external"),
      id: "demo-flow",
      title: "演示流",
      phases: [
        { ...createEmptyPhaseDraft(1), id: "plan", title: "规划", reviewSeatsCsv: "s1, s2" },
        { ...createEmptyPhaseDraft(2), id: "ship", title: "交付", requireGateTier: "fast" as const },
      ],
    };
    const pbCheck = validatePlaybookDraft(pbDraft);
    assert.equal(pbCheck.error, null);
    assert.ok(pbCheck.spec);

    const preview = compileLiveRoutingSkill(pbDraft, PACKS, {
      uiOnlyLocks: ["p0_waiver", "policy_relaxation"],
      gates: { fast: ["npm test"] },
    });
    assert.equal(preview.maxBytes, ROUTING_SKILL_MAX_BYTES);
    assert.equal(preview.bytes, utf8ByteLength(preview.markdown));
    assert.ok(preview.bytes <= ROUTING_SKILL_MAX_BYTES);
    assert.match(preview.markdown, /demo-flow/);

    const badPack = { ...createEmptySkillPackDraft("global"), skills: ["arena"] };
    assert.match(validateSkillPackDraft(badPack).error ?? "", /forbidden/iu);

    const filtered = filterStudioCatalog(PLAYBOOKS, PACKS, "全局", "all");
    assert.equal(filtered.playbooks.length, 1);
    assert.equal(filtered.packs.length, 0);
  });
});
