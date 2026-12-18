import { gateKindLabel } from "../../hooks/catalog-logic.ts";
import type {
  AgentCommitReducer,
  FanoutJoinPolicy,
  WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";

/**
 * One vocabulary of tones, frame states, and honest labels for every surface.
 *
 * Grayscale first, color last: a node's kind gets one soft translucent plate and
 * real color is reserved for live status. A policy word appears only when the
 * node really declares that policy: silence beats a red pill on every card. The
 * workspace words say what the engine guarantees — a read-only tree is not an OS
 * sandbox, and a `prefer` cascade may end up single-vendor ("可退化单厂").
 */

export interface Tone {
  /** Soft translucent tint for the 28px icon plate. */
  readonly tile: string; readonly chip: string; readonly dot: string; readonly text: string;
  /** MiniMap fill as a literal color, so SVG attributes never parse `var()`. */
  readonly minimap: string;
}

/** Every class is spelled out: Tailwind only ships strings it can scan. */
const SKY: Tone = { tile: "bg-sky-500/10 text-sky-600 dark:text-sky-400", chip: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300", dot: "bg-sky-500", text: "text-sky-700 dark:text-sky-300", minimap: "#0ea5e9" };
const VIOLET: Tone = { tile: "bg-violet-500/10 text-violet-600 dark:text-violet-400", chip: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300", dot: "bg-violet-500", text: "text-violet-700 dark:text-violet-300", minimap: "#8b5cf6" };
const EMERALD: Tone = { tile: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400", chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-300", minimap: "#10b981" };
const AMBER: Tone = { tile: "bg-amber-500/10 text-amber-600 dark:text-amber-400", chip: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", minimap: "#f59e0b" };
const SLATE: Tone = { tile: "bg-slate-500/10 text-slate-600 dark:text-slate-400", chip: "border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300", dot: "bg-slate-500", text: "text-slate-700 dark:text-slate-300", minimap: "#94a3b8" };
const MUTED: Tone = { tile: "bg-muted text-muted-foreground", chip: "border-border bg-muted/40 text-muted-foreground", dot: "bg-muted-foreground/60", text: "text-muted-foreground", minimap: "#94a3b8" };
const PRIMARY: Tone = { tile: "bg-primary/10 text-primary", chip: "border-primary/40 bg-primary/10 text-foreground", dot: "animate-pulse bg-primary", text: "text-foreground", minimap: "#3b82f6" };
const DANGER: Tone = { tile: "bg-destructive/10 text-destructive", chip: "border-destructive/40 bg-destructive/10 text-destructive", dot: "bg-destructive", text: "text-destructive", minimap: "#ef4444" };

const KIND_TONES = {
  agent: SKY, fanout: VIOLET, host_exec: EMERALD, human_gate: AMBER, router: SLATE,
} as const satisfies Record<WorkflowNodeSpec["kind"], Tone>;

export const NODE_KIND_LABELS: Record<WorkflowNodeSpec["kind"], string> = {
  agent: "模型节点", fanout: "并行扇出", host_exec: "宿主执行",
  human_gate: "人类门禁", router: "路由器",
};

export function kindTone(kind: WorkflowNodeSpec["kind"]): Tone {
  return KIND_TONES[kind];
}

export type StatusMark = "check" | "dot" | null;

export interface StatusMeta {
  readonly label: string;
  readonly tone: Tone;
  /** Card frame while the status is live; absent keeps the idle chrome calm. */
  readonly frame?: string;
  /** Top-right micro-indicator; `null` keeps a draft card serene and quiet. */
  readonly mark: StatusMark;
}

const STATUS_META: Record<string, StatusMeta> = {
  pending: { label: "等待", tone: MUTED, mark: null },
  ready: { label: "就绪", tone: SKY, mark: "dot", frame: "border-sky-500/35" },
  running: { label: "运行中", tone: PRIMARY, mark: "dot", frame: "border-primary/80 ring-4 ring-primary/15" },
  passed: { label: "通过", tone: EMERALD, mark: "check", frame: "border-emerald-500/35" },
  failed: { label: "失败", tone: DANGER, mark: "dot", frame: "border-destructive/80 ring-4 ring-destructive/15" },
  skipped: { label: "已跳过", tone: MUTED, mark: "dot", frame: "border-dashed opacity-45" },
  awaiting_human: { label: "待确认", tone: AMBER, mark: "dot", frame: "border-amber-500/75 ring-4 ring-amber-500/15" },
  stale: { label: "陈旧", tone: MUTED, mark: null },
  cancelled: { label: "已取消", tone: MUTED, mark: null },
};

export function statusMeta(status: string | null | undefined): StatusMeta {
  return (status !== null && status !== undefined ? STATUS_META[status] : undefined)
    ?? { label: "未派发", tone: MUTED, mark: null };
}

const JOIN_POLICY_LABELS: Record<FanoutJoinPolicy, string> = {
  all: "全部通过", quorum: "达到法定席数", keep_worktrees: "保留各分支",
  merge_worktrees: "合并分支", collect: "汇总结果" };

const COMMIT_REDUCER_LABELS: Record<AgentCommitReducer, string> = {
  review_verdict: "评审归约", expand_wave_plan: "展开波次计划",
  replan_slice: "重规划切片", record_decisions: "记录决策" };

const HOST_EXEC_LABELS: Record<string, string> = {
  read_only_probes: "只读探针", git_checkpoint: "git 检查点", git_local_commit: "本地提交",
  merge_selected_worktree: "合入选中的 worktree", cleanup_worktrees: "清理 worktree",
  anti_goodhart_guard: "Anti-Goodhart 守卫" };

function hostExecLabel(node: Extract<WorkflowNodeSpec, { kind: "host_exec" }>): string {
  const operation = node.operation;
  if (operation.kind === "project_gates") return `门禁 ${operation.tier}`;
  if (operation.kind === "openspec_op") return `OpenSpec ${operation.op}`;
  return HOST_EXEC_LABELS[operation.kind] ?? "宿主操作";
}

/** The primitive's own operation as one short, human phrase — no raw enums. */
export function nodeOperationLabel(node: WorkflowNodeSpec): string {
  switch (node.kind) {
    case "agent":
      return node.commitReducer ? COMMIT_REDUCER_LABELS[node.commitReducer] : "模型执行";
    case "fanout":
      return `${node.items.kind === "static" ? `${node.items.entries.length} 席` : "上游席位"} · ${JOIN_POLICY_LABELS[node.joinPolicy]}`;
    case "host_exec":
      return hostExecLabel(node);
    case "human_gate":
      return `${gateKindLabel(node.gateKind)} · ${node.policy === "ui_only" ? "界面确认" : node.policy === "auto_if" ? "条件自动" : "会话/界面"}`;
    case "router":
      return `${node.routes.length} 条分支 · 最多 ${node.maxVisits} 轮`;
    default:
      return "节点";
  }
}

export function nodeProfileOf(node: WorkflowNodeSpec): string | null {
  return node.kind === "agent" ? node.profile : node.kind === "fanout" ? node.child.profile : null;
}

export interface HeterogeneityBadge {
  readonly label: string; readonly degraded: boolean; readonly mode: "prefer" | "require";
}

/** The word, or `null` when the node declares no policy: a silent card is honest. */
export function heterogeneityOf(node: WorkflowNodeSpec): HeterogeneityBadge | null {
  const policy =
    node.kind === "agent"
      ? node.heterogeneity
      : node.kind === "fanout"
        ? node.child.heterogeneity
        : undefined;
  if (!policy) return null;
  const degraded = policy.mode === "prefer" || policy.onExhausted === "degrade_and_record";
  return { label: degraded ? "可退化单厂" : "异构必需", degraded, mode: policy.mode };
}

/** Full honest guarantee plus its card-sized short form, one row per mode. */
const WORKSPACE_LABELS = {
  repo_tree_readonly: ["仓库树只读 · 非 OS 沙箱", "只读"],
  worktree: ["独立 worktree", "Worktree"],
  scoped_inplace: ["就地写入 · 声明范围", "限定写入"],
  shared_checkout: ["共享 checkout · 串行", "串行主区"],
} as const;

/** Column 0 is the full honest guarantee, column 1 the card-sized short form. */
function workspaceRow(mode: string | null, column: 0 | 1): string | null {
  if (mode === null || !(mode in WORKSPACE_LABELS)) return null;
  return WORKSPACE_LABELS[mode as keyof typeof WORKSPACE_LABELS][column];
}

export function workspaceLabel(mode: string | null): string | null {
  return workspaceRow(mode, 0);
}

export function workspaceShortLabel(mode: string | null): string | null {
  return workspaceRow(mode, 1);
}

/** Static fan-out seats rendered as short names, for the card's seat count. */
export function fanoutSeats(node: WorkflowNodeSpec): readonly string[] {
  if (node.kind !== "fanout" || node.items.kind !== "static") return [];
  return node.items.entries.map((entry, index) => {
    const seat = entry["seat"] ?? entry["label"] ?? entry["id"];
    return typeof seat === "string" && seat.trim() ? seat : `席位 ${index + 1}`;
  });
}
