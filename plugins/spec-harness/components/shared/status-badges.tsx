import { Pill } from "@bb-ui/pill";
import type {
  FindingSeverity,
  ModelStage,
  ReviewLens,
  RunStage,
  RunStatus,
  Track,
  WaveExecutionMode,
  WaveMergeStatus,
} from "../../lib/schemas.ts";

export const TRACK_LABELS: Record<Track, string> = {
  lite: "Lite 轻量轨",
  standard: "Standard 标准轨",
  strict: "Strict 严苛轨",
};

export const RUN_STAGE_LABELS: Record<RunStage, string> = {
  spec_review: "规格审查",
  preflight: "预检探路",
  plan: "Plan 拆波",
  waves: "波次实现",
  fast_gate: "快速门禁",
  diff_guard: "Diff 守卫",
  holdout_gate: "外置 Holdout",
  review: "异构盲审",
  remediation: "定向修复",
  simplify: "收敛精简",
  milestone_gate: "里程碑验收",
  archive_commit: "归档与本地提交",
  completed: "已完成",
};

export const WAVE_EXECUTION_MODE_LABELS: Record<WaveExecutionMode, string> = {
  serial: "串行基座",
  parallel_slices: "可并行切片",
  exclusive_singleton: "独占单通道",
};

export const WAVE_MERGE_STATUS_META: Record<
  WaveMergeStatus,
  { readonly label: string; readonly className: string }
> = {
  none: { label: "未合并", className: "" },
  merging: { label: "合并验证中", className: "sh-badge-info" },
  merged: { label: "已合并通过", className: "sh-badge-success" },
  conflict: { label: "合并冲突", className: "sh-badge-warning" },
  rolled_back: { label: "门禁失败已回退", className: "sh-badge-danger" },
};

export function WaveMergeStatusBadge({
  status,
}: {
  readonly status: WaveMergeStatus;
}) {
  if (status === "none") return null;
  const meta = WAVE_MERGE_STATUS_META[status];
  return (
    <Pill
      variant="secondary"
      size="sm"
      className={`${meta.className} shrink-0 font-medium`}
    >
      {meta.label}
    </Pill>
  );
}

export const REVIEW_LENS_LABELS: Record<ReviewLens, string> = {
  general: "综合盲审",
  "spec-and-edge": "规格覆盖 & 边界",
  "security-and-regressions": "安全 & 回归",
  convergence: "跨波收敛",
};

export const MODEL_STAGE_LABELS: Record<ModelStage, string> = {
  plan: "规划 / 拆波",
  spec_review: "规格审查",
  preflight: "预检探路",
  worker: "主实现 Worker",
  diff_review: "异构代码审查",
  simplify: "收敛精简",
  remediation: "定向修复",
};

export const RUN_STATUS_META: Record<
  RunStatus,
  { readonly label: string; readonly className: string }
> = {
  running: { label: "推进中", className: "sh-badge-info" },
  waiting_agent: { label: "等待 Agent", className: "sh-badge-info" },
  waiting_approval: { label: "待人工审批", className: "sh-badge-warning" },
  paused: { label: "已暂停", className: "" },
  blocked: { label: "已熔断 / 阻塞", className: "sh-badge-danger" },
  completed: { label: "已交付", className: "sh-badge-success" },
  failed: { label: "失败", className: "sh-badge-danger" },
};

export function RunStatusBadge({ status }: { readonly status: RunStatus }) {
  const meta = RUN_STATUS_META[status];
  return (
    <Pill
      variant="secondary"
      size="sm"
      className={`${meta.className} shrink-0 font-medium`}
    >
      {meta.label}
    </Pill>
  );
}

export function TrackBadge({ track }: { readonly track: Track }) {
  const tone =
    track === "strict"
      ? "sh-badge-warning"
      : track === "lite"
        ? "sh-badge-success"
        : "sh-badge-info";
  return (
    <Pill
      variant="secondary"
      size="sm"
      className={`${tone} shrink-0 font-medium uppercase`}
    >
      {track}
    </Pill>
  );
}

export function SeverityBadge({ severity }: { readonly severity: FindingSeverity }) {
  const tone =
    severity === "P0"
      ? "sh-badge-danger"
      : severity === "P1"
        ? "sh-badge-warning"
        : "sh-badge-info";
  return (
    <Pill
      variant="secondary"
      size="sm"
      className={`${tone} sh-tabular shrink-0 font-semibold`}
    >
      {severity}
    </Pill>
  );
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s 前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m 前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h 前`;
  return `${Math.floor(diffHr / 24)}d 前`;
}

export function formatDurationMs(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function formatCooldownRemaining(cooldownUntil: number | null): string | null {
  if (!cooldownUntil) return null;
  const remainMs = cooldownUntil - Date.now();
  if (remainMs <= 0) return null;
  const sec = Math.ceil(remainMs / 1000);
  if (sec < 60) return `冷却中 ${sec}s`;
  const min = Math.ceil(sec / 60);
  return `冷却中 ${min}m`;
}
