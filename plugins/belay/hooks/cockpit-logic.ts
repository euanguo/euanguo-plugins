import type {
  AcceptanceVerdict,
  AuditStatus,
  DebtKind,
  GateStatus,
  ReviewFindingRecord,
  ReviewRoundStatus,
  ReviewSeatStatus,
  SessionRecord,
  SessionStatus,
  WorktreeStatus,
} from "../belay-core/domain/index.ts";
import type {
  BelayCircuitBreakerView,
  BelayFindingWaiver,
  BelaySessionAudit,
  BelaySessionDetail,
} from "../lib/bb-domain.ts";

/** Pure labels, tones, counters, and routing helpers for Belay Cockpit & Workbench UI. */

export type BelayBadgeVariant = "default" | "secondary" | "outline" | "destructive";

export interface AuditStatusMeta {
  readonly label: string;
  readonly tone: "emerald" | "amber" | "destructive";
  readonly alertVariant: "default" | "destructive";
  readonly showOpenBlocking: boolean;
}

export const AUDIT_STATUS_META: Readonly<Record<AuditStatus, AuditStatusMeta>> = {
  verified: {
    label: "宿主机门禁已验 · 全部契约通过",
    tone: "emerald",
    alertVariant: "default",
    showOpenBlocking: false,
  },
  verified_with_debt: {
    label: "门禁已验 · 存在登记中的分支债务",
    tone: "amber",
    alertVariant: "default",
    showOpenBlocking: false,
  },
  gate_failed: {
    label: "当前工作树存在失败门禁",
    tone: "destructive",
    alertVariant: "destructive",
    showOpenBlocking: false,
  },
  stale_gate: {
    label: "工作树有新改动，最新门禁指纹已过期",
    tone: "amber",
    alertVariant: "default",
    showOpenBlocking: false,
  },
  stale_scenario: {
    label: "工作树有新改动，验收场景回执已过期",
    tone: "amber",
    alertVariant: "default",
    showOpenBlocking: false,
  },
  unverified_commit: {
    label: "当前 HEAD 未经宿主机门禁验证",
    tone: "amber",
    alertVariant: "default",
    showOpenBlocking: false,
  },
  open_blocking_findings: {
    label: "仍有阻断 Finding 未闭环",
    tone: "destructive",
    alertVariant: "destructive",
    showOpenBlocking: true,
  },
  protected_violation: {
    label: "受保护路径越界",
    tone: "destructive",
    alertVariant: "destructive",
    showOpenBlocking: false,
  },
};

export function auditBannerCopy(audit: BelaySessionAudit): {
  readonly heading: string;
  readonly detail: string;
} {
  const { scenarioCounts } = audit;
  const stale = scenarioCounts.stale ?? 0;
  const incomplete = scenarioCounts.blocked + scenarioCounts.fail + stale;
  switch (audit.auditStatus) {
    case "verified":
      if (incomplete > 0) {
        return {
          heading: `宿主机门禁已验 · ${incomplete} 项场景待完成`,
          detail: `验收场景 ${scenarioCounts.pass}/${scenarioCounts.total} 通过（FAIL ${scenarioCounts.fail} / BLOCKED ${scenarioCounts.blocked}），无阻断发现与未结债务。`,
        };
      }
      if (scenarioCounts.total === 0) {
        return {
          heading: "宿主机门禁已验 · 尚未登记验收场景",
          detail: "宿主机门禁已通过，无阻断发现与未结债务；建议登记验收场景后再完成会话。",
        };
      }
      return {
        heading: AUDIT_STATUS_META.verified.label,
        detail: `验收场景 ${scenarioCounts.pass}/${scenarioCounts.total} 通过，无阻断发现与未结债务。`,
      };
    case "verified_with_debt":
      if (incomplete > 0) {
        return {
          heading: `门禁已验 · ${audit.openDebtCount} 项待偿债务 · ${incomplete} 项场景未通过`,
          detail: `验收场景 ${scenarioCounts.pass}/${scenarioCounts.total} 通过（FAIL ${scenarioCounts.fail} / BLOCKED ${scenarioCounts.blocked}），且当前分支仍绑定 ${audit.openDebtCount} 项跨会话延迟债务，须在债务上限内偿还或界面豁免。`,
        };
      }
      if (scenarioCounts.total === 0) {
        return {
          heading: `门禁已验 · ${audit.openDebtCount} 项待偿债务`,
          detail: `宿主机门禁已通过，尚未登记验收场景，且当前分支仍绑定 ${audit.openDebtCount} 项跨会话延迟债务，须在债务上限内偿还或界面豁免。`,
        };
      }
      return {
        heading: `门禁已验 · ${audit.openDebtCount} 项待偿债务`,
        detail: `验收场景 ${scenarioCounts.pass}/${scenarioCounts.total} 已通过，但当前分支仍绑定 ${audit.openDebtCount} 项跨会话延迟债务，须在债务上限内偿还或界面豁免。`,
      };
    case "gate_failed":
      return {
        heading: AUDIT_STATUS_META.gate_failed.label,
        detail: "请展开下方门禁日志排查失败或超时命令，修复后重新运行 belay_verify(gate_run)。",
      };
    case "stale_gate":
      return {
        heading: AUDIT_STATUS_META.stale_gate.label,
        detail: "工作树指纹已变化或尚未执行门禁，请重新运行 belay_verify(gate_run)。",
      };
    case "stale_scenario":
      return {
        heading: AUDIT_STATUS_META.stale_scenario.label,
        detail: "工作树内容已变化导致验收场景回执过期，请重新运行 belay_verify(accept_run)。",
      };
    case "unverified_commit":
      if (incomplete > 0) {
        return {
          heading: `待验收 · ${incomplete} 项场景未通过`,
          detail: `验收场景 ${scenarioCounts.pass}/${scenarioCounts.total} 通过（FAIL ${scenarioCounts.fail} / BLOCKED ${scenarioCounts.blocked}），全部场景转 PASS 且门禁就绪后方可完成会话。`,
        };
      }
      if (scenarioCounts.total === 0) {
        return {
          heading: "尚未登记验收场景",
          detail: "请先登记验收场景并运行宿主机门禁/验收检查，完成后再结束会话。",
        };
      }
      return {
        heading: AUDIT_STATUS_META.unverified_commit.label,
        detail: "当前提交超出最近绿灯门禁基线，提交前请先完成宿主机门禁验证。",
      };
    case "open_blocking_findings":
      return {
        heading: `仍有 ${audit.openBlockingFindings} 条阻断 Finding 未闭环`,
        detail: "请修复代码并提交闭环证据，或在核实后通过界面进行豁免。",
      };
    case "protected_violation":
      return {
        heading: AUDIT_STATUS_META.protected_violation.label,
        detail: "检测到受保护路径或 Anti-Goodhart 规则违规，请还原受保护文件后重试。",
      };
  }
}

export const SESSION_STATUS_LABELS: Readonly<Record<SessionStatus, string>> = {
  active: "进行中",
  paused: "已暂停",
  completed: "已完成",
  abandoned: "已放弃",
};

export const SESSION_STATUS_BADGE: Readonly<Record<SessionStatus, BelayBadgeVariant>> = {
  active: "default",
  paused: "outline",
  completed: "secondary",
  abandoned: "outline",
};

export const SCENARIO_VERDICT_META: Readonly<
  Record<AcceptanceVerdict, { readonly label: string; readonly variant: BelayBadgeVariant }>
> = {
  PASS: { label: "PASS", variant: "secondary" },
  FAIL: { label: "FAIL", variant: "destructive" },
  BLOCKED: { label: "BLOCKED", variant: "outline" },
};

export const GATE_STATUS_META: Readonly<
  Record<GateStatus, { readonly label: string; readonly variant: BelayBadgeVariant }>
> = {
  running: { label: "运行中", variant: "default" },
  passed: { label: "已通过", variant: "secondary" },
  failed: { label: "失败", variant: "destructive" },
  cancelled: { label: "已取消", variant: "outline" },
  timed_out: { label: "超时", variant: "destructive" },
};

export const REVIEW_ROUND_META: Readonly<
  Record<ReviewRoundStatus, { readonly label: string; readonly variant: BelayBadgeVariant }>
> = {
  running: { label: "盲审中", variant: "default" },
  passed: { label: "通过", variant: "secondary" },
  failed: { label: "存在阻断项", variant: "destructive" },
  cancelled: { label: "已取消", variant: "outline" },
};

export const REVIEW_SEAT_META: Readonly<
  Record<ReviewSeatStatus, { readonly label: string; readonly dotClass: string }>
> = {
  running: { label: "运行", dotClass: "animate-pulse bg-primary" },
  submitted: { label: "已提交", dotClass: "bg-emerald-500" },
  failed: { label: "失败", dotClass: "bg-destructive" },
  cancelled: { label: "已取消", dotClass: "bg-muted-foreground/40" },
};

export const WORKTREE_STATE_LABELS: Readonly<Record<WorktreeStatus, string>> = {
  active: "活跃",
  merged: "已合并",
  cleaned: "已清理",
};

export const BREAKER_STATE_META: Readonly<
  Record<BelayCircuitBreakerView["status"], { readonly label: string; readonly variant: BelayBadgeVariant }>
> = {
  CLOSED: { label: "熔断器正常", variant: "secondary" },
  HALF_OPEN: { label: "半开试探", variant: "outline" },
  TRIPPED: { label: "已熔断", variant: "destructive" },
};

export const DEBT_KIND_LABELS: Readonly<Record<DebtKind, string>> = {
  deferred_review: "延迟审查",
  deferred_gate: "延迟门禁",
  deferred_scenario: "延迟验收",
};

export const FINDING_STATUS_LABELS: Readonly<Record<ReviewFindingRecord["status"], string>> = {
  open: "待处理",
  fixed: "已修复",
  disputed: "已申诉",
  disproved_candidate: "反证候选（仍阻断）",
  closed: "已闭环",
};

export interface FindingsSummary {
  readonly openP0: number;
  readonly openP1: number;
  readonly openP2: number;
  readonly openP3: number;
  readonly openTotal: number;
  readonly closedTotal: number;
  readonly waivedTotal: number;
}

export function summarizeFindings(
  findings: readonly Pick<ReviewFindingRecord, "findingKey" | "severity" | "status">[],
  waivers: readonly Pick<BelayFindingWaiver, "findingKey">[] = [],
): FindingsSummary {
  const waivedKeys = new Set(waivers.map((w) => w.findingKey));
  let openP0 = 0;
  let openP1 = 0;
  let openP2 = 0;
  let openP3 = 0;
  let closedTotal = 0;
  let waivedTotal = 0;
  for (const item of findings) {
    if (waivedKeys.has(item.findingKey) && item.status === "closed") {
      waivedTotal += 1;
      continue;
    }
    if (item.status === "closed" || item.status === "fixed") {
      closedTotal += 1;
      continue;
    }
    if (item.severity === "P0") openP0 += 1;
    else if (item.severity === "P1") openP1 += 1;
    else if (item.severity === "P2") openP2 += 1;
    else openP3 += 1;
  }
  return {
    openP0,
    openP1,
    openP2,
    openP3,
    openTotal: openP0 + openP1 + openP2 + openP3,
    closedTotal,
    waivedTotal,
  };
}

export function deriveHeadSha(detail: BelaySessionDetail): string | null {
  return (
    detail.gateLedgers[0]?.headSha ??
    detail.reviewRounds[0]?.headSha ??
    detail.commits[0]?.sha ??
    detail.session.checkpointSha ??
    detail.session.baseSha
  );
}

export function deriveProtectedViolations(detail: BelaySessionDetail): number {
  if (detail.audit.auditStatus === "protected_violation") return 1;
  return detail.events.filter((evt) => evt.eventType.includes("protected_violation")).length;
}

export type BelayAttentionTone = "critical" | "warning" | null;

export function sessionAttentionTone(
  detail: Pick<BelaySessionDetail, "audit" | "breaker" | "findings" | "meta">,
  requireSignoff = false,
): BelayAttentionTone {
  if (
    detail.breaker.status === "TRIPPED" ||
    detail.audit.openBlockingFindings > 0 ||
    detail.findings.some(
      (f) =>
        (f.status === "open" || f.status === "disproved_candidate") && f.severity === "P0",
    ) ||
    detail.audit.auditStatus === "gate_failed" ||
    detail.audit.auditStatus === "protected_violation"
  ) {
    return "critical";
  }
  if (
    detail.audit.openDebtCount > 0 ||
    detail.audit.scenarioCounts.fail > 0 ||
    (detail.audit.scenarioCounts.stale ?? 0) > 0 ||
    detail.audit.auditStatus === "stale_scenario" ||
    (requireSignoff && detail.meta.signoff === null)
  ) {
    return "warning";
  }
  return null;
}

export function sessionNeedsAttention(
  detail: Pick<BelaySessionDetail, "audit" | "breaker" | "findings" | "meta">,
  requireSignoff = false,
): boolean {
  return sessionAttentionTone(detail, requireSignoff) !== null;
}

export type SessionFilterValue = "all" | SessionStatus;

export function filterSessions<T extends SessionRecord>(
  sessions: readonly T[],
  filter: SessionFilterValue,
): readonly T[] {
  if (filter === "all") return sessions;
  return sessions.filter((s) => s.status === filter);
}

export function filterSessionsByPaths<T extends SessionRecord>(
  sessions: readonly T[],
  allowedPaths: readonly string[] | null,
): readonly T[] {
  if (!allowedPaths || allowedPaths.length === 0) return sessions;
  const set = new Set(allowedPaths);
  return sessions.filter((s) => set.has(s.repoPath));
}

export interface ThreadScopedSession extends SessionRecord {
  readonly originThreadId: string | null;
  readonly projectId: string | null;
}

const LIVE_STATUS_RANK: Readonly<Record<SessionStatus, number>> = {
  active: 0,
  paused: 1,
  completed: 2,
  abandoned: 3,
};

export function selectThreadSessions<T extends Pick<ThreadScopedSession, "originThreadId" | "status" | "updatedAt">>(
  sessions: readonly T[],
  threadId: string,
): T[] {
  return sessions
    .filter((s) => s.originThreadId === threadId)
    .sort((a, b) => LIVE_STATUS_RANK[a.status] - LIVE_STATUS_RANK[b.status] || b.updatedAt - a.updatedAt);
}

export function selectThreadSession<T extends Pick<ThreadScopedSession, "originThreadId" | "status" | "updatedAt">>(
  sessions: readonly T[],
  threadId: string,
): T | null {
  return selectThreadSessions(sessions, threadId)[0] ?? null;
}

export type WorkbenchRoute =
  | { readonly space: "sessions"; readonly sessionId: string | null }
  | { readonly space: "skills" }
  | { readonly space: "config" };

export function parseWorkbenchSubPath(subPath: string | undefined): WorkbenchRoute {
  const raw = (subPath ?? "").replace(/^\/+|\/+$/gu, "");
  if (!raw || raw === "sessions") return { space: "sessions", sessionId: null };
  const parts = raw.split("/").map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
  if (parts[0] === "session" && parts[1]) return { space: "sessions", sessionId: parts[1] };
  if (parts[0] === "skills") return { space: "skills" };
  if (parts[0] === "config" || parts[0] === "settings") return { space: "config" };
  return { space: "sessions", sessionId: null };
}

export function gateDurationMs(ledger: {
  readonly createdAt: number;
  readonly finishedAt: number | null;
  readonly commandResults: readonly { readonly durationMs: number }[];
}): number {
  const summed = ledger.commandResults.reduce((acc, item) => acc + Math.max(0, item.durationMs), 0);
  if (summed > 0) return summed;
  if (ledger.finishedAt !== null) return Math.max(0, ledger.finishedAt - ledger.createdAt);
  return 0;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(sec < 10 ? 1 : 0)}s` : `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`;
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "—";
}

export function shortDigest(digest: string | null | undefined): string {
  return digest ? digest.slice(0, 8) : "—";
}

export function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}
