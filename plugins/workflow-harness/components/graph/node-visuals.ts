import { gateKindLabel } from "../../hooks/catalog-logic.ts";
import type {
  AgentCommitReducer,
  FanoutJoinPolicy,
  WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";

/**
 * One vocabulary of chips, tones, and honest labels for every surface.
 *
 * A policy chip only appears when the node really declares that policy: silence
 * beats a red pill on every card. The workspace and heterogeneity words say what
 * the engine guarantees — a read-only tree is not an OS sandbox, and a `prefer`
 * cascade may end up single-vendor, exactly what "可退化单厂" admits.
 */

export interface Tone {
  readonly chip: string;
  readonly dot: string;
  readonly text: string;
  /** 3px card stripe: the kind's color at full strength. */
  readonly accent: string;
  /** MiniMap fill as a literal color, so SVG attributes never parse `var()`. */
  readonly minimap: string;
}

/** Every class is spelled out: Tailwind only ships strings it can scan. */
const SKY: Tone = { chip: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300", dot: "bg-sky-500", text: "text-sky-700 dark:text-sky-300", accent: "border-l-sky-500", minimap: "#0ea5e9" };
const VIOLET: Tone = { chip: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300", dot: "bg-violet-500", text: "text-violet-700 dark:text-violet-300", accent: "border-l-violet-500", minimap: "#8b5cf6" };
const EMERALD: Tone = { chip: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-300", accent: "border-l-emerald-500", minimap: "#10b981" };
const AMBER: Tone = { chip: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300", dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", accent: "border-l-amber-500", minimap: "#f59e0b" };
const SLATE: Tone = { chip: "border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300", dot: "bg-slate-500", text: "text-slate-700 dark:text-slate-300", accent: "border-l-slate-400", minimap: "#94a3b8" };
const MUTED: Tone = { chip: "border-border bg-muted/40 text-muted-foreground", dot: "bg-muted-foreground/60", text: "text-muted-foreground", accent: "border-l-border", minimap: "#94a3b8" };
const PRIMARY: Tone = { chip: "border-primary/40 bg-primary/10 text-foreground", dot: "animate-pulse bg-primary", text: "text-foreground", accent: "border-l-primary", minimap: "#3b82f6" };
const DANGER: Tone = { chip: "border-destructive/40 bg-destructive/10 text-destructive", dot: "bg-destructive", text: "text-destructive", accent: "border-l-destructive", minimap: "#ef4444" };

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

const STATUS_TONES: Record<string, readonly [string, Tone]> = {
  pending: ["等待", MUTED],
  ready: ["就绪", SKY],
  running: ["运行中", PRIMARY],
  passed: ["通过", EMERALD],
  failed: ["失败", DANGER],
  skipped: ["已跳过", MUTED],
  awaiting_human: ["等待人工", AMBER],
  stale: ["陈旧", MUTED],
  cancelled: ["已取消", MUTED],
};

export function statusMeta(status: string | null | undefined): { readonly label: string; readonly tone: Tone } {
  const [label, tone] = (status && STATUS_TONES[status]) || ["未派发", MUTED];
  return { label, tone };
}

const JOIN_POLICY_LABELS: Record<FanoutJoinPolicy, string> = {
  all: "全部通过",
  quorum: "达到法定席数",
  keep_worktrees: "保留各分支",
  merge_worktrees: "合并分支",
  collect: "汇总结果",
};

const COMMIT_REDUCER_LABELS: Record<AgentCommitReducer, string> = {
  review_verdict: "评审归约",
  expand_wave_plan: "展开波次计划",
  replan_slice: "重规划切片",
  record_decisions: "记录决策",
};

function hostExecLabel(node: Extract<WorkflowNodeSpec, { kind: "host_exec" }>): string {
  switch (node.operation.kind) {
    case "project_gates":
      return `门禁 ${node.operation.tier}`;
    case "read_only_probes":
      return "只读探针";
    case "git_checkpoint":
      return "git 检查点";
    case "git_local_commit":
      return "本地提交";
    case "merge_selected_worktree":
      return "合入选中的 worktree";
    case "cleanup_worktrees":
      return "清理 worktree";
    case "anti_goodhart_guard":
      return "Anti-Goodhart 守卫";
    case "openspec_op":
      return `OpenSpec ${node.operation.op}`;
    default:
      return "宿主操作";
  }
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
  readonly label: string;
  readonly degraded: boolean;
  readonly mode: "prefer" | "require";
}

/** The chip, or `null` when the node declares no policy: a silent card is honest. */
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

function workspaceRow(mode: string | null, column: 0 | 1): string | null {
  if (mode === null || !(mode in WORKSPACE_LABELS)) return null;
  return WORKSPACE_LABELS[mode as keyof typeof WORKSPACE_LABELS][column];
}

/** The full honest guarantee, for tooltips and the node inspector. */
export function workspaceLabel(mode: string | null): string | null {
  return workspaceRow(mode, 0);
}

/** The same guarantee, shortened to fit a 248px card. */
export function workspaceShortLabel(mode: string | null): string | null {
  return workspaceRow(mode, 1);
}

/** Static fan-out seats rendered as short names, for the card's seat chip. */
export function fanoutSeats(node: WorkflowNodeSpec): readonly string[] {
  if (node.kind !== "fanout" || node.items.kind !== "static") return [];
  return node.items.entries.map((entry, index) => {
    const seat = entry["seat"] ?? entry["label"] ?? entry["id"];
    return typeof seat === "string" && seat.trim() ? seat : `席位 ${index + 1}`;
  });
}
