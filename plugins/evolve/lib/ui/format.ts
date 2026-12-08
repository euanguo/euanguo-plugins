/**
 * Shared UI presentation helpers so labels, relative times, bilingual skill descriptions,
 * and semantic badges stay 100% consistent across all Evolve views.
 */

import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import type { MemoryRecordKind, MemoryTier } from "../schemas/evolve.ts";

export const MEMORY_TIER_META: Record<
  MemoryTier,
  {
    readonly label: string;
    readonly shortLabel: string;
    readonly badgeClass: string;
    readonly hint: string;
  }
> = {
  hot: {
    label: "核心 Hot",
    shortLabel: "Hot",
    badgeClass: "evolve-badge-warning border-0",
    hint: "高活跃约束或常用决策，每回合优先直注",
  },
  fuzzy: {
    label: "聚簇 Fuzzy",
    shortLabel: "Fuzzy",
    badgeClass: "evolve-badge-info border-0",
    hint: "多条低频记忆折叠而成的主题概要节点，可按需钻取成员",
  },
  warm: {
    label: "温层 Warm",
    shortLabel: "Warm",
    badgeClass: "border-border/80 bg-accent/40 text-foreground",
    hint: "中等热度记忆，命中检索或得到正反馈后会晋升为 Hot",
  },
  deep: {
    label: "深层 Deep",
    shortLabel: "Deep",
    badgeClass: "border-border/70 text-muted-foreground",
    hint: "已折叠归属于 Fuzzy 聚簇的细节记忆；默认不占上下文预算",
  },
};

export function getTierMeta(input?: {
  readonly tier?: MemoryTier;
  readonly recordKind?: MemoryRecordKind;
}): {
  readonly tier: MemoryTier;
  readonly label: string;
  readonly shortLabel: string;
  readonly badgeClass: string;
  readonly hint: string;
} {
  const tier: MemoryTier =
    input?.tier ?? (input?.recordKind === "fuzzy" ? "fuzzy" : "hot");
  return {
    tier,
    ...MEMORY_TIER_META[tier],
  };
}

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

/**
 * Removes redundant `"<truncated prefix>: <full text>"` prefixes produced when a
 * candidate's auto-truncated title was concatenated with its own full content.
 */
export function cleanDuplicateMemoryPrefix(text: string): string {
  const trimmed = text.trim();
  const sepMatch = /^(.{10,120}?)(?:…|\.{3})?\s*[:：]\s+([\s\S]+)$/u.exec(trimmed);
  if (!sepMatch) return text;
  const rawPrefix = (sepMatch[1] ?? "").trim();
  const body = (sepMatch[2] ?? "").trim();
  if (!rawPrefix || body.length <= rawPrefix.length) return text;
  const normalizedPrefix = rawPrefix.replace(/[\s….,;:!?，。；：！？]+$/gu, "");
  if (normalizedPrefix.length >= 10 && body.startsWith(normalizedPrefix)) {
    return body;
  }
  return text;
}

/**
 * Formats long technical identifiers (e.g. `candidate:<64-char-hash>`) into
 * readable compact labels so badges/buttons never blow out mobile viewports.
 */
export function formatCompactTargetId(id: string, maxLen = 28): string {
  if (id.length <= maxLen) return id;
  const colonIdx = id.indexOf(":");
  if (colonIdx > 0 && colonIdx < 16) {
    const prefix = id.slice(0, colonIdx + 1);
    const rest = id.slice(colonIdx + 1);
    if (rest.length > 14) {
      return `${prefix}${rest.slice(0, 8)}…${rest.slice(-4)}`;
    }
  }
  const head = Math.max(8, Math.floor((maxLen - 1) * 0.65));
  const tail = Math.max(4, maxLen - head - 1);
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

/**
 * Strips shared leading indentation from extracted AST symbol bodies so narrow
 * mobile code previews don't waste horizontal space on outer class/block tabs.
 */
export function dedentCodeSnippet(code: string): string {
  const lines = code.split("\n");
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (!line.trim()) continue;
    const match = /^([ \t]*)/u.exec(line);
    const indentLen = match?.[1]?.length ?? 0;
    if (indentLen < minIndent) minIndent = indentLen;
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0) return code;
  return lines
    .map((line) => (line.trim() ? line.slice(minIndent) : ""))
    .join("\n");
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

export interface FormattedWorktreeLabel {
  /** Prominent label: BB worktree alias when set, otherwise Git branch / folder / HEAD. */
  readonly primary: string;
  /** Distinct Git branch when a non-identical alias is present; otherwise null. */
  readonly branch: string | null;
  /** Compact inline display (`别名 · 分支` or `分支`). */
  readonly combined: string;
  /** Final folder segment of the worktree path, if available. */
  readonly folderName: string | null;
  readonly hasAlias: boolean;
}

/**
 * Formats a BB Worktree using both its BB-assigned `alias` (`environment.name`)
 * and its Git `branch`, avoiding duplicate labels when alias matches branch.
 */
export function formatWorktreeLabel(input: {
  readonly alias?: string | null;
  readonly branch?: string | null;
  readonly path?: string | null;
}): FormattedWorktreeLabel {
  const cleanAlias = input.alias?.trim() || null;
  const cleanBranch = input.branch?.trim() || null;
  const folderName = input.path
    ? (input.path.split(/[\\/]/).filter(Boolean).at(-1) ?? null)
    : null;

  if (cleanAlias && cleanAlias !== cleanBranch) {
    return {
      primary: cleanAlias,
      branch: cleanBranch,
      combined: cleanBranch ? `${cleanAlias} · ${cleanBranch}` : cleanAlias,
      folderName,
      hasAlias: true,
    };
  }

  const fallback = cleanBranch ?? folderName ?? "HEAD";
  return {
    primary: fallback,
    branch: cleanBranch,
    combined: fallback,
    folderName,
    hasAlias: false,
  };
}

export function matchesWorktreeFilter(
  wt: {
    readonly alias?: string | null;
    readonly branch?: string | null;
    readonly path?: string | null;
  },
  queryLower: string,
): boolean {
  if (!queryLower) return true;
  return (
    (wt.alias ?? "").toLowerCase().includes(queryLower) ||
    (wt.branch ?? "").toLowerCase().includes(queryLower) ||
    (wt.path ?? "").toLowerCase().includes(queryLower)
  );
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (text.length === 0) return false;
  return experimental_copyToClipboard({ text });
}
