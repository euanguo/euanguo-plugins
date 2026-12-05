/**
 * Shared UI presentation helpers so labels, relative times, bilingual skill descriptions,
 * and semantic badges stay 100% consistent across all Evolve views.
 */

export const MEMORY_KIND_META: Record<
  string,
  { readonly label: string; readonly shortLabel: string; readonly badgeClass: string }
> = {
  constraint: {
    label: "强约束",
    shortLabel: "约束",
    badgeClass: "evolve-badge-danger border-0",
  },
  decision: {
    label: "架构决策",
    shortLabel: "决策",
    badgeClass: "evolve-badge-info border-0",
  },
  pitfall: {
    label: "踩坑避险",
    shortLabel: "避坑",
    badgeClass: "evolve-badge-warning border-0",
  },
  preference: {
    label: "工程偏好",
    shortLabel: "偏好",
    badgeClass: "evolve-badge-success border-0",
  },
  fact: {
    label: "项目事实",
    shortLabel: "事实",
    badgeClass: "",
  },
  workflow_issue: {
    label: "流程问题",
    shortLabel: "流程",
    badgeClass: "evolve-badge-warning border-0",
  },
  deterministic_check: {
    label: "代码门禁",
    shortLabel: "门禁",
    badgeClass: "evolve-badge-warning border-0",
  },
  rule_overlay: {
    label: "规则建议",
    shortLabel: "规则",
    badgeClass: "evolve-badge-info border-0",
  },
};

export interface CandidateWikiRelationBadge {
  readonly relation: "conflict" | "overlap" | "match";
  readonly entryId: string;
}

export function parseCandidateWikiRelations(
  evidence: string | null | undefined,
): CandidateWikiRelationBadge[] {
  if (!evidence) return [];
  const out: CandidateWikiRelationBadge[] = [];
  const seen = new Set<string>();
  const re = /\[wiki:(conflict|overlap|match)=([^\]]+)\]/gu;
  for (const match of evidence.matchAll(re)) {
    const relation = match[1] as "conflict" | "overlap" | "match";
    const entryId = match[2]?.trim();
    if (!entryId) continue;
    const key = `${relation}:${entryId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ relation, entryId });
  }
  return out;
}

export function getKindMeta(kind: string): {
  readonly label: string;
  readonly shortLabel: string;
  readonly badgeClass: string;
} {
  return (
    MEMORY_KIND_META[kind] ?? {
      label: kind,
      shortLabel: kind,
      badgeClass: "",
    }
  );
}

export function formatRelativeTime(input: string | number | null | undefined): string {
  if (input === null || input === undefined || input === "") return "-";
  const ts = typeof input === "number" ? input : Date.parse(input);
  if (!Number.isFinite(ts)) return String(input);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86_400 * 30) return `${Math.floor(diffSec / 86_400)} 天前`;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function splitBilingualDescription(description: string): {
  readonly tag: string | null;
  readonly zhSummary: string;
  readonly enDetail: string | null;
} {
  const trimmed = description.trim();
  const sepIdx = trimmed.indexOf(" — ");
  const zhPart = sepIdx >= 0 ? trimmed.slice(0, sepIdx).trim() : trimmed;
  const enDetail = sepIdx >= 0 ? trimmed.slice(sepIdx + 3).trim() : null;
  const tagMatch = /^【([^】]+)】\s*(.*)$/u.exec(zhPart);
  if (tagMatch) {
    return {
      tag: tagMatch[1]?.trim() || null,
      zhSummary: tagMatch[2]?.trim() || zhPart,
      enDetail,
    };
  }
  return {
    tag: null,
    zhSummary: zhPart,
    enDetail,
  };
}

export function codegraphStatusLabel(status: string): string {
  switch (status) {
    case "ready":
      return "已就绪";
    case "indexing":
      return "建图中";
    case "error":
      return "异常";
    case "unavailable":
      return "不可用";
    default:
      return "未建图";
  }
}

export function codegraphStatusBadgeClass(status: string): string {
  if (status === "ready") return "evolve-badge-success border-0";
  if (status === "indexing") return "evolve-badge-info border-0";
  if (status === "error" || status === "unavailable") {
    return "evolve-badge-danger border-0";
  }
  return "";
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const el = document.createElement("textarea");
      el.value = text;
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}
