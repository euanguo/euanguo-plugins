import type {
  ComposerAttachment,
  ComposerDraftReplacement,
  ComposerDraftSnapshot,
  ComposerMention,
} from "@get-bb/plugin-sdk/app";
import {
  BASE64_WIRE_OVERHEAD,
  DEFAULT_WIRE_GUARD_MB,
  METERED_WIRE_GUARD_MB,
  estimateWireBytes,
} from "../shared/policy-rules.ts";
import type {
  ApprovalSummary,
  ErrorCategory,
  MachineRole,
  MigrationStrategy,
  PeerMatchStatus,
  TransferJobPhase,
  WorkingFileEntry,
} from "../shared/types.ts";
import { GANGWAY_MENTION_PROVIDER_ID } from "./constants.ts";

export interface PeerMentionItem {
  readonly version: 1;
  readonly peerHostId: string;
  readonly repoKey: string;
  readonly branch: string;
}

const MENTION_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function encodePeerMentionItemId(input: {
  readonly peerHostId: string;
  readonly repoKey: string;
  readonly branch?: string | null;
}): string {
  const hostId = input.peerHostId.trim();
  if (!hostId || hostId.includes(":") || MENTION_CONTROL_CHAR_RE.test(hostId)) {
    throw new Error("Invalid peerHostId for Gangway mention itemId.");
  }
  const repoKey = input.repoKey.trim();
  if (!repoKey || MENTION_CONTROL_CHAR_RE.test(repoKey)) {
    throw new Error("Invalid repoKey for Gangway mention itemId.");
  }
  const branchRaw = (input.branch ?? "").trim() || "HEAD";
  if (MENTION_CONTROL_CHAR_RE.test(branchRaw)) {
    throw new Error("Invalid branch for Gangway mention itemId.");
  }
  return `v1:${encodeURIComponent(hostId)}:${encodeURIComponent(repoKey)}:${encodeURIComponent(branchRaw)}`;
}

export function parsePeerMentionItemId(itemId: string): PeerMentionItem | null {
  if (typeof itemId !== "string" || itemId.length === 0 || itemId.length > 1024) {
    return null;
  }
  if (!itemId.startsWith("v1:")) return null;
  const parts = itemId.split(":");
  if (parts.length !== 4) return null;
  const [, encodedHostId, encodedRepoKey, encodedBranch] = parts;
  if (!encodedHostId || !encodedRepoKey || !encodedBranch) return null;
  try {
    const peerHostId = decodeURIComponent(encodedHostId);
    const repoKey = decodeURIComponent(encodedRepoKey);
    const branch = decodeURIComponent(encodedBranch);
    if (!peerHostId || peerHostId.includes(":") || !repoKey || !branch) return null;
    if (
      MENTION_CONTROL_CHAR_RE.test(peerHostId) ||
      MENTION_CONTROL_CHAR_RE.test(repoKey) ||
      MENTION_CONTROL_CHAR_RE.test(branch)
    ) {
      return null;
    }
    return {
      version: 1,
      peerHostId,
      repoKey,
      branch,
    };
  } catch {
    return null;
  }
}

export function formatPeerMentionLabel(
  machineLabel: string,
  branch: string | null | undefined,
): string {
  const cleanHost = machineLabel.trim() || "对端";
  const cleanBranch = (branch ?? "").trim() || "HEAD";
  return `${cleanHost} · ${cleanBranch}`;
}

export type ApprovalDecisionChoice =
  | "approve"
  | "reject"
  | "fallback_isolated";

export type ApprovalSubmissionValue =
  | { readonly approved: true }
  | { readonly approved: false }
  | { readonly approved: false; readonly fallbackIsolated: true };

/**
 * Produces payloads aligned with `src/server/policy/approval.ts#isApprovedValue`.
 */
export function buildApprovalValue(
  choice: ApprovalDecisionChoice,
): ApprovalSubmissionValue {
  if (choice === "approve") return { approved: true };
  if (choice === "fallback_isolated") {
    return { approved: false, fallbackIsolated: true };
  }
  return { approved: false };
}

export interface ApprovalPayloadView extends ApprovalSummary {
  readonly moreCount: number;
}

const VALID_APPROVAL_ACTIONS = new Set<ApprovalSummary["action"]>([
  "transfer",
  "migrate",
  "offload_verify",
  "direct_apply",
]);

const VALID_POLICY_TIERS = new Set<ApprovalSummary["tier"]>([
  "tier0_readonly",
  "tier1_isolated",
  "tier2_approval",
]);

const VALID_APPROVAL_DESTINATIONS = new Set<ApprovalSummary["destination"]>([
  "isolated_ref",
  "isolated_worktree",
  "staging_patch",
  "direct_worktree",
]);

export function parseApprovalPayload(raw: unknown): ApprovalPayloadView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.requestId !== "string" ||
    typeof record.sourceHostId !== "string" ||
    typeof record.targetHostId !== "string" ||
    typeof record.summary !== "string" ||
    !VALID_APPROVAL_ACTIONS.has(record.action as ApprovalSummary["action"]) ||
    !VALID_POLICY_TIERS.has(record.tier as ApprovalSummary["tier"]) ||
    !VALID_APPROVAL_DESTINATIONS.has(
      record.destination as ApprovalSummary["destination"],
    )
  ) {
    return null;
  }

  const samplePaths = Array.isArray(record.samplePaths)
    ? record.samplePaths.filter((item): item is string => typeof item === "string")
    : [];
  const reasons = Array.isArray(record.reasons)
    ? record.reasons.filter((item): item is string => typeof item === "string")
    : [];

  return {
    requestId: record.requestId,
    action: record.action as ApprovalSummary["action"],
    tier: record.tier as ApprovalSummary["tier"],
    sourceHostId: record.sourceHostId,
    targetHostId: record.targetHostId,
    destination: record.destination as ApprovalSummary["destination"],
    summary: record.summary,
    estimatedWireBytes:
      typeof record.estimatedWireBytes === "number" &&
      Number.isFinite(record.estimatedWireBytes)
        ? Math.max(0, Math.floor(record.estimatedWireBytes))
        : 0,
    fileCount:
      typeof record.fileCount === "number" && Number.isFinite(record.fileCount)
        ? Math.max(0, Math.floor(record.fileCount))
        : samplePaths.length,
    commitCount:
      typeof record.commitCount === "number" && Number.isFinite(record.commitCount)
        ? Math.max(0, Math.floor(record.commitCount))
        : 0,
    samplePaths,
    reasons,
    alternativeIsolatedOption:
      typeof record.alternativeIsolatedOption === "string"
        ? record.alternativeIsolatedOption
        : null,
    moreCount:
      typeof record.moreCount === "number" && Number.isFinite(record.moreCount)
        ? Math.max(0, Math.floor(record.moreCount))
        : 0,
  };
}

export function isGangwayPeerMention(
  mention: ComposerMention,
  providerId: string = GANGWAY_MENTION_PROVIDER_ID,
): boolean {
  return mention.kind === "plugin" && mention.provider === providerId;
}

/**
 * Remove all `gangway-peer` mention chips from a composer draft while keeping
 * remaining text, mention UTF-16 ranges, and attachments consistent.
 */
export function stripPeerMentionsFromDraft(
  draft: ComposerDraftSnapshot,
  providerId: string = GANGWAY_MENTION_PROVIDER_ID,
): ComposerDraftReplacement {
  const targets = draft.mentions
    .filter((m) => isGangwayPeerMention(m, providerId))
    .sort((a, b) => a.from - b.from);

  if (targets.length === 0) {
    return draft;
  }

  let text = draft.text;
  const kept: ComposerMention[] = draft.mentions.filter(
    (m) => !isGangwayPeerMention(m, providerId),
  );

  // Apply deletions from end -> start so earlier offsets remain exact.
  const descending = [...targets].sort((a, b) => b.from - a.from);
  const rebased = kept.map((m) => ({ ...m }));

  for (const target of descending) {
    const start = Math.max(0, Math.min(text.length, target.from));
    let end = Math.max(start, Math.min(text.length, target.to));
    // Collapse a single trailing space inserted after the chip to avoid double spaces.
    if (text[end] === " " && (start === 0 || text[start - 1] === " ")) {
      end += 1;
    }
    const delta = end - start;
    text = `${text.slice(0, start)}${text.slice(end)}`;
    for (let i = 0; i < rebased.length; i += 1) {
      const m = rebased[i]!;
      if (m.from >= end) {
        rebased[i] = { ...m, from: m.from - delta, to: m.to - delta };
      } else if (m.to > start) {
        rebased[i] = { ...m, to: Math.min(m.to, start) };
      }
    }
  }

  return {
    text,
    mentions: rebased,
    attachments: [...draft.attachments] as ComposerAttachment[],
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const rounded =
    unitIdx === 0
      ? Math.round(value).toString()
      : value >= 100
        ? value.toFixed(0)
        : value.toFixed(1).replace(/\.0$/, "");
  return `${rounded} ${units[unitIdx]}`;
}

export function formatRttMs(rttMs: number | null): string {
  if (rttMs === null || !Number.isFinite(rttMs) || rttMs < 0) return "—";
  return `${Math.round(rttMs)} ms`;
}

/**
 * Formats an epoch timestamp in the user's local timezone (never bare UTC ISO).
 */
export function formatLocalTimestamp(
  epochMs: number | null | undefined,
  options?: { readonly includeSeconds?: boolean },
): string {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) {
    return "尚未记录";
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(options?.includeSeconds ? { second: "2-digit" } : {}),
      hour12: false,
    }).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toLocaleString();
  }
}

export function formatRelativeOrLocalTime(
  epochMs: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) {
    return "尚未记录";
  }
  const deltaSec = Math.round((nowMs - epochMs) / 1000);
  if (deltaSec >= 0 && deltaSec < 45) return "刚刚";
  if (deltaSec >= 45 && deltaSec < 3600) {
    return `${Math.floor(deltaSec / 60)} 分钟前`;
  }
  const date = new Date(epochMs);
  const now = new Date(nowMs);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    try {
      const hm = new Intl.DateTimeFormat(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(date);
      return `今天 ${hm}`;
    } catch {
      return formatLocalTimestamp(epochMs);
    }
  }
  return formatLocalTimestamp(epochMs);
}

export interface UiErrorRecovery {
  readonly category: ErrorCategory;
  readonly dataReassurance: string;
  readonly plainCause: string;
  readonly primaryActionLabel: string;
  readonly technicalDetail: string;
}

function truncateDetail(raw: string, maxChars = 480): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 3)}...`;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function inferErrorCategory(
  err: unknown,
  fallback: ErrorCategory = "unknown",
): ErrorCategory {
  const raw = extractErrorMessage(err).toLowerCase();
  if (raw.includes("not_implemented") || raw.includes("not implemented")) {
    return "not_implemented";
  }
  if (
    raw.includes("path_outside_root") ||
    raw.includes("allowedcloneroots") ||
    raw.includes("allowed clone root")
  ) {
    return "path_outside_root";
  }
  if (raw.includes("secret_blocked") || raw.includes("credential file")) {
    return "secret_blocked";
  }
  if (raw.includes("size_guard") || raw.includes("exceeds wire guard")) {
    return "size_guard";
  }
  if (raw.includes("target_not_empty")) return "policy_denied";
  if (raw.includes("policy_denied")) return "policy_denied";
  if (
    raw.includes("conflict") ||
    raw.includes("cas") ||
    raw.includes("expectedoldsha") ||
    raw.includes("sha256 mismatch")
  ) {
    return "conflict_cas";
  }
  if (raw.includes("enospc") || raw.includes("disk full") || raw.includes("no space")) {
    return "disk_full";
  }
  if (raw.includes("timed out") || raw.includes("timeout") || raw.includes("etimedout")) {
    return "timeout";
  }
  if (raw.includes("cancelled") || raw.includes("canceled") || raw.includes("aborted")) {
    return "cancelled";
  }
  if (
    raw.includes("offline") ||
    raw.includes("econnrefused") ||
    raw.includes("econnreset") ||
    raw.includes("ehostunreach") ||
    raw.includes("disconnected") ||
    raw.includes("unreachable") ||
    raw.includes("worker exited")
  ) {
    return "offline";
  }
  if (raw.includes("git ") || raw.includes("fatal:") || raw.includes("bundle")) {
    return "git_error";
  }
  return fallback;
}

/**
 * 4-step safe-data error state matching `ai-ux-iron-laws` #4:
 * 1) Reassure user data is untouched
 * 2) Plain-language cause
 * 3) One clear primary recovery action label
 * 4) Collapsible redacted technical details
 */
export function buildUiErrorState(
  err: unknown,
  explicitCategory?: ErrorCategory | null,
): UiErrorRecovery {
  const category = explicitCategory ?? inferErrorCategory(err);
  const technicalDetail = truncateDetail(extractErrorMessage(err));

  switch (category) {
    case "offline":
      return {
        category,
        dataReassurance: "本地文件与分支均未被修改；已完成的分片已安全保留。",
        plainCause: "对端设备当前离线或暂时无法连接。",
        primaryActionLabel: "重新检查连接",
        technicalDetail,
      };
    case "timeout":
      return {
        category,
        dataReassurance: "当前工作区与分支未受影响；已传输分片可用于续传。",
        plainCause: "当前网络下等待响应超时。",
        primaryActionLabel: "继续传输",
        technicalDetail,
      };
    case "conflict_cas":
      return {
        category,
        dataReassurance: "没有任何改动被覆盖；对端较新的提交或文件已完整保留。",
        plainCause: "目标分支或文件在本次操作准备期间发生了变化。",
        primaryActionLabel: "刷新差异后重试",
        technicalDetail,
      };
    case "policy_denied":
      return {
        category,
        dataReassurance: "未修改任何文件或引用。",
        plainCause: "该操作需要你在界面中明确确认后才能继续。",
        primaryActionLabel: "改用隔离工作树",
        technicalDetail,
      };
    case "path_outside_root":
      return {
        category,
        dataReassurance: "未在允许目录之外写入任何文件。",
        plainCause: "目标目录不在该设备允许的克隆根目录内。",
        primaryActionLabel: "重新选择目录",
        technicalDetail,
      };
    case "secret_blocked":
      return {
        category,
        dataReassurance: "密钥与凭据文件未被读取、传输或覆盖。",
        plainCause: "检测到受保护的敏感凭据文件，已按默认规则拦截。",
        primaryActionLabel: "刷新并取消勾选敏感文件",
        technicalDetail,
      };
    case "size_guard":
      return {
        category,
        dataReassurance: "尚未发送任何数据。",
        plainCause: "预估传输流量超过当前流量保护阈值。",
        primaryActionLabel: "调整选择后重试",
        technicalDetail,
      };
    case "disk_full":
      return {
        category,
        dataReassurance: "现有仓库文件未被破坏；临时传输分片可安全清理。",
        plainCause: "目标设备可用磁盘空间不足。",
        primaryActionLabel: "重试",
        technicalDetail,
      };
    case "git_error":
      return {
        category,
        dataReassurance: "当前活跃分支未被覆盖；隔离引用与工作树保持安全。",
        plainCause: "版本库在处理提交或补丁时遇到问题。",
        primaryActionLabel: "刷新后重试",
        technicalDetail,
      };
    case "not_implemented":
      return {
        category,
        dataReassurance: "未改动任何仓库数据。",
        plainCause: "当前运行时尚未开启该能力。",
        primaryActionLabel: "刷新状态",
        technicalDetail,
      };
    case "cancelled":
      return {
        category,
        dataReassurance: "活跃分支未受影响；已保存的分片可以继续传输或清理。",
        plainCause: "传输在完成前已被取消。",
        primaryActionLabel: "恢复传输",
        technicalDetail,
      };
    case "unknown":
    default:
      return {
        category: "unknown",
        dataReassurance: "你的当前分支未被覆盖，请先确认状态后再试。",
        plainCause: "操作因未预期的情况中止。",
        primaryActionLabel: "重试",
        technicalDetail,
      };
  }
}

export interface SingleFilePatch {
  readonly path: string;
  readonly patch: string;
}

/**
 * Splits a multi-file unified diff into strictly single-file slices so BB's
 * `experimental_Diff` never receives a combined multi-file patch.
 */
export function splitUnifiedDiffByFile(patch: string | null | undefined): SingleFilePatch[] {
  if (!patch || !patch.trim()) return [];
  const normalized = patch.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const sections: SingleFilePatch[] = [];

  let currentLines: string[] = [];
  let currentPath: string | null = null;

  const flush = () => {
    if (currentLines.length === 0) return;
    const text = currentLines.join("\n").trim();
    if (!text) return;
    const fallbackPath =
      currentPath ??
      extractPatchPath(currentLines) ??
      `file-${sections.length + 1}`;
    sections.push({ path: fallbackPath, patch: text });
    currentLines = [];
    currentPath = null;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      currentPath = match ? match[2]!.replace(/^"|"$/g, "") : null;
      currentLines.push(line);
    } else if (currentLines.length > 0 || line.trim().length > 0) {
      currentLines.push(line);
    }
  }
  flush();
  return sections;
}

function extractPatchPath(lines: readonly string[]): string | null {
  for (const line of lines) {
    if (line.startsWith("+++ b/")) return line.slice(6).trim();
    if (line.startsWith("--- a/") && line.trim() !== "--- a/dev/null") {
      return line.slice(6).trim();
    }
  }
  return null;
}

export interface ParsedCommitEntry {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly date: string | null;
  readonly files: readonly SingleFilePatch[];
}

/**
 * Parses `git log -p` or commit summary blocks returned by `diffGet("commits")`.
 * Gracefully degrades to a single overview entry if patch headers are absent.
 */
export function parseCommitSummariesFromPatch(
  patch: string | null | undefined,
): ParsedCommitEntry[] {
  if (!patch || !patch.trim()) return [];
  const normalized = patch.replace(/\r\n/g, "\n");
  const commitMatches = Array.from(
    normalized.matchAll(/^commit ([0-9a-f]{7,40})(?: .*)?$/gim),
  );

  if (commitMatches.length === 0) {
    // Handle concise one-line log format `<sha> <subject>`.
    const oneLineEntries: ParsedCommitEntry[] = [];
    for (const rawLine of normalized.split("\n")) {
      const line = rawLine.trim();
      const m = /^([0-9a-f]{7,40})\s+(.+)$/i.exec(line);
      if (m) {
        const sha = m[1]!;
        oneLineEntries.push({
          sha,
          shortSha: sha.slice(0, 7),
          subject: m[2]!.trim(),
          date: null,
          files: [],
        });
      }
    }
    return oneLineEntries;
  }

  const entries: ParsedCommitEntry[] = [];
  for (let i = 0; i < commitMatches.length; i += 1) {
    const match = commitMatches[i]!;
    const sha = match[1]!;
    const start = match.index ?? 0;
    const end =
      i + 1 < commitMatches.length
        ? (commitMatches[i + 1]!.index ?? normalized.length)
        : normalized.length;
    const block = normalized.slice(start, end);
    const diffIdx = block.indexOf("\ndiff --git ");
    const headerPart = diffIdx >= 0 ? block.slice(0, diffIdx) : block;
    const patchPart = diffIdx >= 0 ? block.slice(diffIdx + 1) : "";
    const headerLines = headerPart.split("\n").slice(1).map((l) => l.trim());
    const dateLine = headerLines.find((l) => l.startsWith("Date:"));
    const subjectLine = headerLines.find(
      (l) =>
        l.length > 0 &&
        !l.startsWith("Author:") &&
        !l.startsWith("Date:") &&
        !l.startsWith("Merge:"),
    );
    entries.push({
      sha,
      shortSha: sha.slice(0, 7),
      subject: subjectLine ?? "提交变更",
      date: dateLine ? dateLine.slice("Date:".length).trim() : null,
      files: splitUnifiedDiffByFile(patchPart),
    });
  }
  return entries;
}

export function estimateSelectionBytes(
  files: readonly WorkingFileEntry[],
  selectedPaths: ReadonlySet<string>,
  doubleHop: boolean = false,
): {
  readonly fileCount: number;
  readonly rawBytes: number;
  readonly estimatedWireBytes: number;
} {
  let fileCount = 0;
  let rawBytes = 0;
  for (const file of files) {
    if (!selectedPaths.has(file.relativePathNfc)) continue;
    fileCount += 1;
    rawBytes += Math.max(0, file.sizeBytes);
  }
  const estimated = estimateWireBytes(rawBytes, {
    encoded: false,
    doubleHop,
    overheadMultiplier: BASE64_WIRE_OVERHEAD,
  });
  return { fileCount, rawBytes, estimatedWireBytes: estimated };
}

export function isActiveJobPhase(phase: TransferJobPhase): boolean {
  return (
    phase === "queued" ||
    phase === "probing" ||
    phase === "packing" ||
    phase === "transferring" ||
    phase === "applying"
  );
}

export function isResumableJobPhase(phase: TransferJobPhase): boolean {
  return phase === "paused";
}

export function isResumableErrorCategory(
  category: ErrorCategory | null | undefined,
): boolean {
  return category === "offline" || category === "timeout" || category === "disk_full";
}

export function formatJobModeLabel(mode: "commits" | "files" | "both"): string {
  switch (mode) {
    case "commits":
      return "提交";
    case "files":
      return "文件";
    case "both":
      return "提交与文件";
  }
}

export function formatJobPhaseLabel(phase: TransferJobPhase): string {
  switch (phase) {
    case "queued":
      return "排队中";
    case "probing":
      return "探测链路";
    case "packing":
      return "打包中";
    case "transferring":
      return "传输中";
    case "applying":
      return "应用中";
    case "paused":
      return "已暂停";
    case "completed":
      return "已完成";
    case "failed":
      return "已中止";
    case "cancelled":
      return "已取消";
  }
}

export function formatMachineRoleLabel(role: MachineRole): string {
  switch (role) {
    case "primary":
      return "主力机";
    case "worker":
      return "算力节点";
    case "archive":
      return "归档节点";
    case "mobile-edge":
      return "移动边缘";
    case "peer":
      return "对等设备";
  }
}

export function formatMatchStatusLabel(status: PeerMatchStatus): string {
  switch (status) {
    case "matched":
      return "已配对";
    case "ambiguous":
      return "需确认配对";
    case "unmatched":
      return "仅单机";
  }
}

export function formatMigrationStrategyLabel(
  strategy: MigrationStrategy,
): string {
  switch (strategy) {
    case "full":
      return "完整历史";
    case "shallow":
      return "浅克隆（推荐）";
    case "code_only":
      return "仅代码快照";
  }
}

export function formatApprovalActionLabel(
  action: ApprovalSummary["action"],
): string {
  switch (action) {
    case "transfer":
      return "跨机同步确认";
    case "migrate":
      return "仓库迁移确认";
    case "offload_verify":
      return "远端验证卸载确认";
    case "direct_apply":
      return "直接覆盖工作区确认";
  }
}

export function formatDestinationLabel(
  destination: ApprovalSummary["destination"],
): string {
  switch (destination) {
    case "isolated_ref":
      return "安全隔离引用";
    case "isolated_worktree":
      return "隔离工作树";
    case "staging_patch":
      return "暂存补丁文件";
    case "direct_worktree":
      return "直接覆盖当前工作区";
  }
}

export function normalizeComparePath(raw: string): string {
  return raw.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

export function extractRepoDisplayName(repoPath: string | null | undefined): string {
  if (!repoPath) return "未知仓库";
  const normalized = normalizeComparePath(repoPath);
  if (normalized === "/") return "/";
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? normalized;
}

export function getDefaultWireGuardSummary(metered: boolean): string {
  return metered
    ? `${METERED_WIRE_GUARD_MB} MiB`
    : `${DEFAULT_WIRE_GUARD_MB} MiB`;
}
