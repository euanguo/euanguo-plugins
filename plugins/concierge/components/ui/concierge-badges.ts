import type { MessageKey } from "../../lib/domain/i18n.ts";
import type {
  AgentExchangeDto,
  ApprovalRequestDto,
  BriefingHorizon,
  DataSourceKind,
  DecisionLogDto,
  ResolvedLocale,
  WorkerTaskDto,
} from "../../lib/schemas/concierge.ts";

export function formatSourceKindLabel(
  kind: DataSourceKind | "system",
  locale: ResolvedLocale,
): string {
  switch (kind) {
    case "rss":
      return "RSS";
    case "calendar":
      return locale === "zh" ? "日历" : "Calendar";
    case "email":
      return locale === "zh" ? "邮件" : "Email";
    case "notion":
      return "Notion";
    case "local_vault":
      return locale === "zh" ? "本地笔记" : "Local Vault";
    case "mcp_cli":
      return locale === "zh" ? "CLI 探针" : "CLI Probe";
    default:
      return locale === "zh" ? "系统" : "System";
  }
}

export function formatHorizonLabel(
  horizon: BriefingHorizon,
  locale: ResolvedLocale,
): string {
  switch (horizon) {
    case "now":
      return locale === "zh" ? "即刻" : "Now";
    case "next":
      return locale === "zh" ? "随后" : "Next";
    case "later":
      return locale === "zh" ? "稍后" : "Later";
    case "nice_to_know":
      return locale === "zh" ? "阅知" : "Nice to Know";
  }
}

export function decisionOutcomeBadgeClass(
  outcome: DecisionLogDto["outcome"],
): string {
  switch (outcome) {
    case "allowed":
      return "concierge-badge-success";
    case "denied":
    case "blocked":
      return "concierge-badge-danger";
    default:
      return "concierge-badge-warning";
  }
}

export function formatDecisionOutcomeLabel(
  outcome: DecisionLogDto["outcome"],
  locale: ResolvedLocale,
): string {
  if (locale !== "zh") return outcome;
  switch (outcome) {
    case "allowed":
      return "自动放行";
    case "denied":
      return "已拒绝";
    case "blocked":
      return "已拦截";
    default:
      return "转人确认";
  }
}

export function workerStatusMeta(status: WorkerTaskDto["status"]): {
  labelKey: MessageKey;
  badgeClass: string;
} {
  switch (status) {
    case "queued":
      return { labelKey: "workerStatusQueued", badgeClass: "concierge-badge-warning" };
    case "running":
      return { labelKey: "workerStatusRunning", badgeClass: "concierge-badge-info" };
    case "waiting":
      return { labelKey: "workerStatusWaiting", badgeClass: "concierge-badge-warning" };
    case "done":
      return { labelKey: "workerStatusDone", badgeClass: "concierge-badge-success" };
    case "failed":
      return { labelKey: "workerStatusFailed", badgeClass: "concierge-badge-danger" };
    case "stopped":
      return { labelKey: "workerStatusStopped", badgeClass: "" };
  }
}

export function approvalStatusMeta(status: ApprovalRequestDto["status"]): {
  labelKey: MessageKey;
  badgeClass: string;
} {
  switch (status) {
    case "approved":
      return { labelKey: "approvalStatusApproved", badgeClass: "concierge-badge-success" };
    case "denied":
      return { labelKey: "approvalStatusDenied", badgeClass: "concierge-badge-danger" };
    case "expired":
      return { labelKey: "approvalStatusExpired", badgeClass: "concierge-badge-warning" };
    default:
      return { labelKey: "metricApprovals", badgeClass: "concierge-badge-warning" };
  }
}

export function exchangeStatusBadgeClass(status: AgentExchangeDto["status"]): string {
  switch (status) {
    case "answered":
      return "concierge-badge-success";
    case "escalated":
    case "expired":
      return "concierge-badge-warning";
    default:
      return "concierge-badge-info";
  }
}
