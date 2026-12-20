import type {
  AuditStatus, FindingState, GateLedgerStatus, PhaseKind, PhaseStatus,
  ReviewCoverage, ReviewRoundStatus, ReviewSeatStatus, SessionAudit, SessionStatus, TreeFingerprint, WorktreeState,
} from "../lib/domain-types.ts";
import type { SessionSummaryView } from "./use-workflow-data.ts";

/** Pure labels, tones, counters, and routing helpers for Cockpit & Workbench UI. */

export interface AuditStatusMeta {
  readonly label: string;
  readonly tone: "emerald" | "amber" | "destructive";
  readonly alertVariant: "default" | "destructive";
  readonly showOpenBlocking: boolean;
}

export const AUDIT_STATUS_META: Readonly<Record<AuditStatus, AuditStatusMeta>> = {
  verified: {
    label: "宿主机门禁已验 · 匹配当前工作树",
    tone: "emerald",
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
  unverified_commit: {
    label: "当前 HEAD 未经宿主机门禁验证",
    tone: "amber",
    alertVariant: "destructive",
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

export function auditBannerHeading(status: AuditStatus, openBlocking: number): string {
  if (status === "open_blocking_findings") return `仍有 ${openBlocking} 条阻断 Finding 未闭环`;
  return AUDIT_STATUS_META[status].label;
}

export function auditBannerCopy(audit: SessionAudit): { readonly heading: string; readonly detail: string } {
  if (audit.auditStatus === "stale_gate") {
    if (!audit.latestGreenGateSha) {
      return { heading: "尚未执行宿主机门禁", detail: "请先运行 wh_gate 验证当前工作树。" };
    }
    if (audit.missingGateTiers.length > 0 && audit.verifiedTreeMatches) {
      return {
        heading: "缺少必需绿灯门禁档位",
        detail: `工作树与最近绿灯一致（${shortSha(audit.latestGreenGateSha)}），尚缺：${audit.missingGateTiers.join("、")}。`,
      };
    }
    return { heading: AUDIT_STATUS_META.stale_gate.label, detail: "工作树自上次绿灯门禁后已有改动，请重新运行 wh_gate。" };
  }
  const map: Partial<Record<AuditStatus, string>> = {
    verified: audit.reviewCoverage === "none" ? "工作树已匹配最新绿灯门禁，尚未发起独立盲审。"
      : audit.reviewCoverage === "running" ? "工作树已匹配最新绿灯门禁，独立盲审进行中。"
        : audit.reviewCoverage === "passed" ? "工作树已匹配最新绿灯门禁且无阻断项。"
          : `工作树已匹配最新绿灯门禁；最近盲审状态：${REVIEW_COVERAGE_META[audit.reviewCoverage].label}。`,
    gate_failed: `当前工作树门禁失败：${audit.failedGateTiers.join("、") || "请查看门禁日志"}。`,
    unverified_commit: audit.latestGreenGateSha ? "当前 HEAD 已超出上次绿灯门禁，请重新运行 wh_gate。" : "当前 HEAD 超出基线且尚无绿灯门禁记录。",
    open_blocking_findings: `P0 ${audit.openP0} · P1 ${audit.openP1} · P2 ${audit.openP2}，请修复或豁免后继续。`,
    protected_violation: "检测到受保护路径被改动，请检查下方越界路径。",
  };
  return { heading: auditBannerHeading(audit.auditStatus, audit.openBlocking), detail: map[audit.auditStatus] ?? audit.reason };
}

export const SESSION_STATUS_LABELS: Readonly<Record<SessionStatus, string>> = {
  active: "进行中",
  paused: "已暂停",
  awaiting_signoff: "待签收",
  completed: "已完成",
  abandoned: "已放弃",
};

export const SESSION_STATUS_BADGE: Readonly<Record<SessionStatus, "default" | "secondary" | "outline" | "destructive">> = {
  active: "default",
  paused: "outline",
  awaiting_signoff: "destructive",
  completed: "secondary",
  abandoned: "outline",
};

export const PHASE_KIND_LABELS: Readonly<Record<PhaseKind, string>> = {
  think: "构思",
  build: "实现",
  verify: "验证",
  review: "盲审",
  deliver: "交付",
};

export const PHASE_STATUS_LABELS: Readonly<Record<PhaseStatus, string>> = {
  pending: "待进行",
  active: "当前阶段",
  completed: "已完成",
  skipped: "已跳过",
};

export const GATE_STATUS_META: Readonly<Record<GateLedgerStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }>> = {
  running: { label: "运行中", variant: "default" },
  passed: { label: "已通过", variant: "secondary" },
  failed: { label: "失败", variant: "destructive" },
  unconfigured: { label: "未配置", variant: "outline" },
  cancelled: { label: "已取消", variant: "outline" },
};

export const REVIEW_COVERAGE_META: Readonly<Record<ReviewCoverage, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }>> = {
  none: { label: "独立审查：未执行", variant: "outline" },
  running: { label: "独立审查：盲审中", variant: "default" },
  incomplete: { label: "独立审查：未完成", variant: "destructive" },
  failed: { label: "独立审查：存在阻断", variant: "destructive" },
  passed: { label: "独立审查：已通过", variant: "secondary" },
  cancelled: { label: "独立审查：已取消", variant: "outline" },
};

export const REVIEW_ROUND_META: Readonly<Record<ReviewRoundStatus, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }>> = {
  running: { label: "盲审中", variant: "default" },
  passed: { label: "通过", variant: "secondary" },
  failed: { label: "存在阻断项", variant: "destructive" },
  incomplete: { label: "未完成（fail-closed）", variant: "destructive" },
  cancelled: { label: "已取消", variant: "outline" },
};

export const REVIEW_SEAT_META: Readonly<Record<ReviewSeatStatus, { label: string; dotClass: string }>> = {
  pending: { label: "等待", dotClass: "bg-muted-foreground/50" },
  running: { label: "运行", dotClass: "animate-pulse bg-primary" },
  submitted: { label: "已提交", dotClass: "bg-emerald-500" },
  failed: { label: "失败", dotClass: "bg-destructive" },
  stale: { label: "过期", dotClass: "bg-amber-500" },
  timed_out: { label: "超时", dotClass: "bg-destructive" },
  cancelled: { label: "已取消", dotClass: "bg-muted-foreground/40" },
};

export const WORKTREE_STATE_LABELS: Readonly<Record<WorktreeState, string>> = {
  creating: "创建中",
  active: "活跃",
  kept: "保留",
  merged: "已合并",
  cleaned: "已清理",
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

export function summarizeFindings(findings: readonly FindingState[]): FindingsSummary {
  let openP0 = 0;
  let openP1 = 0;
  let openP2 = 0;
  let openP3 = 0;
  let closedTotal = 0;
  let waivedTotal = 0;
  for (const item of findings) {
    if (item.status === "closed") {
      closedTotal += 1;
      continue;
    }
    if (item.status === "waived") {
      waivedTotal += 1;
      continue;
    }
    if (item.severity === "P0") openP0 += 1;
    else if (item.severity === "P1") openP1 += 1;
    else if (item.severity === "P2") openP2 += 1;
    else openP3 += 1;
  }
  return { openP0, openP1, openP2, openP3, openTotal: openP0 + openP1 + openP2 + openP3, closedTotal, waivedTotal };
}

export type SessionFilterValue = "all" | "active" | "paused" | "awaiting_signoff" | "completed";

export function filterSessions(
  sessions: readonly SessionSummaryView[],
  filter: SessionFilterValue,
): readonly SessionSummaryView[] {
  if (filter === "all") return sessions;
  return sessions.filter((s) => s.status === filter);
}

const LIVE_STATUS_RANK: Readonly<Record<SessionStatus, number>> = {
  awaiting_signoff: 0,
  active: 1,
  paused: 2,
  completed: 3,
  abandoned: 4,
};

export function selectThreadSessions(
  sessions: readonly SessionSummaryView[],
  threadId: string,
): SessionSummaryView[] {
  return sessions
    .filter((s) => s.originThreadId === threadId)
    .sort((a, b) => LIVE_STATUS_RANK[a.status] - LIVE_STATUS_RANK[b.status] || b.updatedAt - a.updatedAt);
}

export function selectThreadSession(
  sessions: readonly SessionSummaryView[],
  threadId: string,
): SessionSummaryView | null {
  return selectThreadSessions(sessions, threadId)[0] ?? null;
}

export type WorkbenchRoute =
  | { readonly space: "sessions"; readonly sessionId: string | null }
  | { readonly space: "studio"; readonly editKind?: "playbook" | "pack"; readonly editId?: string }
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
  if (parts[0] === "studio") {
    if (parts[1] === "playbook" && parts[2]) return { space: "studio", editKind: "playbook", editId: parts[2] };
    if (parts[1] === "pack" && parts[2]) return { space: "studio", editKind: "pack", editId: parts[2] };
    return { space: "studio" };
  }
  if (parts[0] === "config" || parts[0] === "settings") return { space: "config" };
  return { space: "sessions", sessionId: null };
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

export function shortDigest(fp: TreeFingerprint | null | undefined): string {
  if (!fp) return "—";
  return fp.statusDigest.slice(0, 8);
}

export function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}
