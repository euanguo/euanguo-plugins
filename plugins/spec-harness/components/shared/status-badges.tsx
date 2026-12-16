import { Pill } from "@bb-ui/pill";
import type {
  DifficultyTier,
  EfficiencyPresetId,
  EphemeralRatchetTrigger,
  FindingDisputeCategory,
  FindingDisputeStatus,
  FindingSeverity,
  FindingStatus,
  ModelStage,
  P0WaiverPolicy,
  ReviewArbitrationMode,
  ReviewLens,
  RunStage,
  RunStatus,
  Track,
  WaveExecutionMode,
  WaveMergeStatus,
  WaveStatus,
  WaveWorkerTier,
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
  pending_scope_review: { label: "越界架构快审中", className: "sh-badge-warning" },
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

export const WAVE_STATUS_META: Record<
  WaveStatus,
  { readonly label: string; readonly className: string }
> = {
  pending: { label: "待执行", className: "" },
  running: { label: "执行中", className: "sh-badge-info" },
  passed: { label: "已通过", className: "sh-badge-success" },
  failed: { label: "已失败", className: "sh-badge-danger" },
  rolled_back: { label: "已回滚", className: "sh-badge-warning" },
};

export function WaveStatusBadge({ status }: { readonly status: WaveStatus }) {
  const meta = WAVE_STATUS_META[status];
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

export const FINDING_STATUS_META: Record<
  FindingStatus,
  { readonly label: string; readonly className: string }
> = {
  open: { label: "未闭环", className: "sh-badge-warning" },
  fixed: { label: "已修复", className: "sh-badge-success" },
  waived: { label: "已豁免", className: "sh-badge-info" },
};

export function FindingStatusBadge({ status }: { readonly status: FindingStatus }) {
  const meta = FINDING_STATUS_META[status];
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

export const FINDING_DISPUTE_STATUS_META: Record<
  Exclude<FindingDisputeStatus, "none">,
  { readonly label: string; readonly className: string }
> = {
  disputed: { label: "待单轮仲裁", className: "sh-badge-warning" },
  upheld: { label: "仲裁维持原判", className: "sh-badge-info" },
  pending_p0_waiver: { label: "待人类确认 P0 豁免", className: "sh-badge-danger" },
};

export function FindingDisputeBadge({
  disputeStatus,
}: {
  readonly disputeStatus?: FindingDisputeStatus | null;
}) {
  if (!disputeStatus || disputeStatus === "none") return null;
  const meta = FINDING_DISPUTE_STATUS_META[disputeStatus];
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

export const FINDING_DISPUTE_CATEGORY_LABELS: Record<FindingDisputeCategory, string> = {
  false_positive: "代码/测试证明为误报",
  intentional_design: "既定产品或架构取舍",
  spec_conflict: "与 OpenSpec 规格冲突",
  panel_split: "异构双审意见分歧",
};

export const REVIEW_ARBITRATION_MODE_LABELS: Record<ReviewArbitrationMode, string> = {
  on_dispute: "仅申诉/僵局时单轮仲裁（推荐）",
  split_and_dispute: "双审分歧即先单轮仲裁",
  off: "关闭仲裁（全按审查意见修复）",
};

export const P0_WAIVER_POLICY_LABELS: Record<P0WaiverPolicy, string> = {
  human_ui_only: "仅限人类在工作台或侧栏二次确认（推荐，防绕过）",
  ui_or_explicit_chat: "支持工作台确认，或主对话口头授权后执行",
};

export const EFFICIENCY_PRESET_META: Record<
  EfficiencyPresetId,
  {
    readonly title: string;
    readonly subtitle: string;
    readonly highlights: readonly [string, string, string];
  }
> = {
  balanced: {
    title: "平衡提效",
    subtitle: "日常主力推荐：省掉重复冷启动，不降全员复验底线",
    highlights: ["原线程增量复验", "首败热修 1 次", "申诉触发单轮仲裁"],
  },
  fast: {
    title: "极速省 Token",
    subtitle: "大改动快迭代 / 控额度：尽量压缩复验面板与 Diff 体积",
    highlights: ["复验仅提错者+1", "始终按波次索引", "双审分歧直接仲裁"],
  },
  strict_audit: {
    title: "极致零妥协",
    subtitle: "核心安全 / 金融 / 过夜严审：每轮完全冷上下文独立重审",
    highlights: ["每轮全新冷盲审", "独立探路 + 必精简", "关闭自动仲裁"],
  },
};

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
  worker_strong: "强档 Worker",
  diff_review: "异构代码审查",
  simplify: "收敛精简",
  remediation: "定向修复",
};

export const DIFFICULTY_TIER_META: Record<
  DifficultyTier,
  { readonly label: string; readonly className: string }
> = {
  trivial_direct: { label: "极简直改", className: "sh-badge-success" },
  focused: { label: "单模块聚焦", className: "sh-badge-success" },
  multi_module: { label: "多模块并行", className: "sh-badge-info" },
  high_risk_arch: { label: "高危架构", className: "sh-badge-warning" },
};

export function DifficultyTierBadge({
  tier,
}: {
  readonly tier: DifficultyTier;
}) {
  const meta = DIFFICULTY_TIER_META[tier];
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

export function WaveWorkerTierBadge({
  tier,
}: {
  readonly tier?: WaveWorkerTier | null;
}) {
  if (tier !== "strong") return null;
  return (
    <Pill
      variant="secondary"
      size="sm"
      className="sh-badge-warning shrink-0 font-medium"
    >
      强档 Worker
    </Pill>
  );
}

export const RATCHET_TRIGGER_LABELS: Record<EphemeralRatchetTrigger, string> = {
  diff_size_exceeded: "改动规模超预期",
  tier2_out_of_scope: "跨界架构改动",
  type_escape_detected: "类型逃逸信号",
  p0_finding_detected: "检出 P0 阻断缺陷",
  two_strike_breaker: "2-Strike 熔断",
  handoff_cliff_warning: "交接悬崖预警",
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
