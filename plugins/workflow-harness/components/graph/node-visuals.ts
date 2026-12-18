import { nodeSkills, type WorkflowGraph, type WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";

/**
 * One vocabulary of chips, tones, and honest labels for every surface.
 *
 * Node kinds are orthogonal, so each gets its own tone and its own badge word.
 * Workspace and heterogeneity labels say what the engine actually guarantees:
 * a read-only tree is not an OS sandbox, and a `prefer` cascade may end up
 * single-vendor, which is exactly what "非异构退化" admits.
 */

export interface Tone {
  readonly chip: string;
  readonly dot: string;
  readonly text: string;
}

function tone(chip: string, dot: string, text: string): Tone {
  return { chip, dot, text };
}

const SKY = tone("border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300", "bg-sky-500", "text-sky-700 dark:text-sky-300");
const VIOLET = tone("border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300", "bg-violet-500", "text-violet-700 dark:text-violet-300");
const EMERALD = tone("border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", "bg-emerald-500", "text-emerald-700 dark:text-emerald-300");
const AMBER = tone("border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300", "bg-amber-500", "text-amber-700 dark:text-amber-300");
const SLATE = tone("border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300", "bg-slate-500", "text-slate-700 dark:text-slate-300");
const MUTED = tone("border-border bg-muted/40 text-muted-foreground", "bg-muted-foreground/60", "text-muted-foreground");
const PRIMARY = tone("border-primary/40 bg-primary/10 text-foreground", "animate-pulse bg-primary", "text-foreground");
const DANGER = tone("border-destructive/40 bg-destructive/10 text-destructive", "bg-destructive", "text-destructive");

const KIND_TONES = {
  agent: SKY,
  fanout: VIOLET,
  host_exec: EMERALD,
  human_gate: AMBER,
  router: SLATE,
} as const satisfies Record<WorkflowNodeSpec["kind"], Tone>;

export const NODE_KIND_LABELS: Record<WorkflowNodeSpec["kind"], string> = {
  agent: "模型节点",
  fanout: "并行扇出",
  host_exec: "宿主执行",
  human_gate: "人类门禁",
  router: "路由器",
};

export function kindTone(kind: WorkflowNodeSpec["kind"]): Tone {
  return KIND_TONES[kind];
}

const STATUS_TONES: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "等待", tone: MUTED },
  ready: { label: "就绪", tone: SKY },
  running: { label: "运行中", tone: PRIMARY },
  passed: { label: "通过", tone: EMERALD },
  failed: { label: "失败", tone: DANGER },
  skipped: { label: "已跳过", tone: MUTED },
  awaiting_human: { label: "等待人工", tone: AMBER },
  stale: { label: "陈旧", tone: MUTED },
  cancelled: { label: "已取消", tone: MUTED },
};

export function statusMeta(status: string | null | undefined): {
  readonly label: string;
  readonly tone: Tone;
} {
  if (!status) return { label: "未派发", tone: MUTED };
  return STATUS_TONES[status] ?? { label: status, tone: MUTED };
}

/** The primitive's own operation, rendered as one short phrase. */
export function nodeOperationLabel(node: WorkflowNodeSpec): string {
  switch (node.kind) {
    case "agent":
      return node.commitReducer ? `归约 ${node.commitReducer}` : "结构化提交";
    case "fanout":
      return `${node.items.kind === "static" ? `${node.items.entries.length} 席` : "上游席位"} · ${node.joinPolicy}`;
    case "host_exec":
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
          return "合并选中 worktree";
        case "cleanup_worktrees":
          return "清理 worktree";
        case "anti_goodhart_guard":
          return "Anti-Goodhart";
        case "openspec_op":
          return `OpenSpec ${node.operation.op}`;
        default:
          return "宿主操作";
      }
    case "human_gate":
      return `${node.gateKind} · ${node.policy}`;
    case "router":
      return `${node.routes.length} 路由 · max ${node.maxVisits}`;
    default:
      return "节点";
  }
}

export function nodeProfileOf(node: WorkflowNodeSpec): string | null {
  if (node.kind === "agent") return node.profile;
  if (node.kind === "fanout") return node.child.profile;
  return null;
}

/** True when the cascade is allowed to collapse to a single vendor. */
export function heterogeneityOf(node: WorkflowNodeSpec): {
  readonly label: string;
  readonly degraded: boolean;
  readonly mode: "prefer" | "require" | null;
} {
  const policy = node.kind === "agent" ? node.heterogeneity : node.kind === "fanout" ? node.child.heterogeneity : undefined;
  if (!policy) return { label: "非异构退化", degraded: true, mode: null };
  if (policy.mode === "prefer" || policy.onExhausted === "degrade_and_record") {
    return { label: "非异构退化", degraded: true, mode: policy.mode };
  }
  return { label: "异构必需", degraded: false, mode: policy.mode };
}

export function workspaceLabel(mode: string | null): string | null {
  switch (mode) {
    case "repo_tree_readonly":
      return "仓库树只读 · 非 OS 沙箱";
    case "worktree":
      return "独立 worktree";
    case "scoped_inplace":
      return "就地写入 · 声明范围";
    case "shared_checkout":
      return "共享 checkout · 串行";
    default:
      return null;
  }
}

export function nodeSkillsOf(node: WorkflowNodeSpec): readonly string[] {
  return nodeSkills(node);
}

/** Static fan-out seats rendered as short names, for the card's child strip. */
export function fanoutSeats(node: WorkflowNodeSpec): readonly string[] {
  if (node.kind !== "fanout" || node.items.kind !== "static") return [];
  return node.items.entries.map((entry, index) => {
    const seat = entry["seat"] ?? entry["label"] ?? entry["id"];
    return typeof seat === "string" && seat.trim() ? seat : `席位 ${index + 1}`;
  });
}

/** Nodes with a live or blocking status, for the attention badge and banner. */
export function attentionNodeIds(
  graph: WorkflowGraph,
  statuses: ReadonlyMap<NodeId, string>,
): readonly NodeId[] {
  return graph.nodes
    .filter((node) => {
      const status = statuses.get(node.id);
      return status === "awaiting_human" || status === "failed";
    })
    .map((node) => node.id);
}
