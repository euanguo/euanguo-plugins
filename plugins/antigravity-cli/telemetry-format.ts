import {
  extractPlanSummaryLine,
  parsePlanStepsInput,
  summarizePlanSteps,
  type MilestoneEntry,
  type PlanStep,
  type ThreadBadgeSummary,
  type ThreadPlanSnapshot,
  type ThreadTelemetrySnapshot,
} from "./telemetry-contract.ts";

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) {
    const k = value / 1_000;
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1)}k`;
  }
  return String(Math.round(value));
}

export function formatCacheRate(rate: number | null): string | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  const pct = Math.min(100, Math.max(0, rate * 100));
  return pct >= 99.95 ? "100%" : pct >= 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

export function formatShortModelName(model: string | null): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^gemini-\d+-/i, "").replace(/^antigravity-/i, "");
}

export function formatRelativeAge(isoOrMs: string | number | null): string | null {
  if (isoOrMs === null) return null;
  const ts = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m 前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h 前`;
  const days = Math.floor(hrs / 24);
  return `${days}d 前`;
}

export function formatPlanCardHeader(
  plan: ThreadPlanSnapshot,
  isThreadActive: boolean,
): { title: string; isActive: boolean; completedAll: boolean } {
  if (plan.total === 0) {
    return {
      title: plan.planSummary
        ? `执行方案 · ${plan.planSummary}`
        : plan.modeReason
          ? "Plan 模式 · 点击查看"
          : "执行计划",
      isActive: isThreadActive,
      completedAll: false,
    };
  }

  const finishedCount = plan.doneCount + plan.skippedCount;
  const hasRemaining = plan.inProgressCount > 0 || plan.pendingCount > 0;
  const completedAll = !hasRemaining && plan.failedCount === 0;

  if (plan.failedCount > 0) {
    const failedPrefix = `${finishedCount}/${plan.total}（${plan.failedCount} 项失败）`;
    return {
      title: plan.activeStepTitle ? `${failedPrefix} · ${plan.activeStepTitle}` : failedPrefix,
      isActive: isThreadActive && hasRemaining,
      completedAll: false,
    };
  }

  if (completedAll) {
    return {
      title:
        plan.skippedCount > 0
          ? `已完成 ${plan.total}/${plan.total} 步（含 ${plan.skippedCount} 跳过）`
          : `已完成全部 ${plan.total}/${plan.total} 步`,
      isActive: false,
      completedAll: true,
    };
  }

  const base = `${finishedCount}/${plan.total}`;
  return {
    title: plan.activeStepTitle ? `${base} · ${plan.activeStepTitle}` : `${base} · 等待下一步`,
    isActive: isThreadActive && hasRemaining,
    completedAll: false,
  };
}

export function hasPlanCardContent(plan: ThreadPlanSnapshot): boolean {
  return plan.total > 0 || Boolean(plan.planMarkdown) || Boolean(plan.modeReason);
}

export function countActiveBackgroundItems(snapshot: ThreadTelemetrySnapshot): {
  activeSubagents: number;
  activeTimers: number;
  activeChildren: number;
  totalActive: number;
} {
  const activeSubagents = snapshot.subagents.filter(
    (s) => !s.killed && (s.notFullyIdle || s.state === "SUBAGENT_STATE_ALIVE"),
  ).length;
  const activeTimers = snapshot.timers.filter((t) => t.status === "active").length;
  const activeChildren = snapshot.childThreads.filter(
    (c) =>
      c.status === "active" ||
      c.status === "running" ||
      c.status === "starting" ||
      c.status === "pending",
  ).length;
  return {
    activeSubagents,
    activeTimers,
    activeChildren,
    totalActive: activeSubagents + activeTimers + activeChildren,
  };
}

export type FormattedToolCard =
  | {
      kind: "planSteps";
      steps: PlanStep[];
      summaryLine: string;
    }
  | {
      kind: "planMode";
      reason: string;
    }
  | {
      kind: "planDocument";
      summary: string | null;
      markdown: string;
    }
  | {
      kind: "bbThread";
      actionLabel: string;
      targetThreadIds: string[];
      toolSummary: string | null;
      isWaitTimeout: boolean;
      detail: string | null;
    }
  | {
      kind: "schedule";
      scheduleKind: string;
      prompt: string | null;
      condition: string | null;
      taskId: string | null;
    }
  | {
      kind: "subagent";
      title: string;
      subtitle: string | null;
      body: string | null;
    }
  | {
      kind: "genui";
      language: string;
      passed: boolean;
      summary: string | null;
    }
  | {
      kind: "evolve";
      action: string;
      entryKind: string | null;
      title: string | null;
      detail: string | null;
    }
  | {
      kind: "envTool";
      category: string;
      title: string;
      detail: string | null;
    };

function asRecord(val: unknown): Record<string, unknown> | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null;
  return val as Record<string, unknown>;
}

function asString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const BB_THREAD_RE = /\bthr_[a-z0-9]{6,}\b/gi;

function extractThreadIds(args: Record<string, unknown>, output: string): string[] {
  const ids = new Set<string>();
  const direct = asString(args.threadId);
  if (direct) ids.add(direct);
  for (const text of [output, JSON.stringify(args)]) {
    const matches = text.match(BB_THREAD_RE);
    if (matches) {
      for (const m of matches) ids.add(m);
    }
  }
  return [...ids];
}

export function formatToolCallForTimeline(
  toolName: string | null,
  payload: unknown,
  status: string,
): FormattedToolCard | null {
  if (!toolName) return null;
  const payloadObj = asRecord(payload);
  const args = asRecord(payloadObj?.arguments) ?? {};
  const output = typeof payloadObj?.output === "string" ? payloadObj.output : "";

  switch (toolName) {
    case "update_steps": {
      const steps = parsePlanStepsInput(args.steps);
      if (steps.length === 0) return null;
      const stats = summarizePlanSteps(steps);
      const done = stats.doneCount + stats.skippedCount;
      const summaryLine = stats.activeStepTitle
        ? `${done}/${stats.total} · ${stats.activeStepTitle}`
        : `${done}/${stats.total} 已完成`;
      return { kind: "planSteps", steps, summaryLine };
    }

    case "enter_plan_mode": {
      const reason = asString(args.reason);
      if (!reason) return null;
      return { kind: "planMode", reason };
    }

    case "exit_plan_mode": {
      const plan = asString(args.plan);
      if (!plan) return null;
      return {
        kind: "planDocument",
        summary: extractPlanSummaryLine(plan),
        markdown: plan,
      };
    }

    case "bbtools_thread_spawn":
    case "bbtools_thread_wait":
    case "bbtools_thread_get":
    case "bbtools_thread_outline":
    case "bbtools_thread_send":
    case "bbtools_thread_stop":
    case "bbtools_thread_interactions_list": {
      const labels: Record<string, string> = {
        bbtools_thread_spawn: "派发 BB 子线程",
        bbtools_thread_wait: "等待子线程完成",
        bbtools_thread_get: "读取子线程状态",
        bbtools_thread_outline: "读取子线程大纲",
        bbtools_thread_send: "向子线程发送消息",
        bbtools_thread_stop: "停止子线程",
        bbtools_thread_interactions_list: "检查子线程待决审批",
      };
      const targetThreadIds = extractThreadIds(args, output);
      const isWaitTimeout =
        toolName === "bbtools_thread_wait" &&
        (status === "error" || /timeout|timed?\s*out/i.test(output));
      return {
        kind: "bbThread",
        actionLabel: labels[toolName] ?? toolName,
        targetThreadIds,
        toolSummary: asString(args.toolSummary),
        isWaitTimeout,
        detail: asString(args.text) ?? asString(args.prompt) ?? (output ? output.slice(0, 260) : null),
      };
    }

    case "schedule":
    case "manage_task": {
      const cron = asString(args.CronExpression);
      const dur =
        typeof args.DurationSeconds === "number" && Number.isFinite(args.DurationSeconds)
          ? `${args.DurationSeconds}s 定时器`
          : null;
      const action = asString(args.Action);
      const taskId = asString(args.TaskId);
      const scheduleKind =
        toolName === "schedule"
          ? cron
            ? `Cron ${cron}`
            : dur ?? "定时器"
          : `后台任务 · ${action ?? "管理"}`;
      return {
        kind: "schedule",
        scheduleKind,
        prompt: asString(args.Prompt) ?? asString(args.Input),
        condition: asString(args.TimerCondition),
        taskId,
      };
    }

    case "invoke_subagent":
    case "manage_subagents":
    case "send_message": {
      const title =
        asString(args.Role) ??
        asString(args.TypeName) ??
        asString(args.Action) ??
        asString(args.Recipient) ??
        toolName;
      const subtitle =
        toolName === "invoke_subagent"
          ? [asString(args.TypeName), asString(args.Workspace), asString(args.Model)]
              .filter(Boolean)
              .join(" · ") || null
          : asString(args.Recipient);
      const body = asString(args.Prompt) ?? asString(args.Message);
      return { kind: "subagent", title, subtitle, body };
    }

    case "check_ui":
    case "ui_examples": {
      const language = asString(args.language) ?? "ui";
      const passed = status !== "error" && !/\berror\b/i.test(output);
      return {
        kind: "genui",
        language: toolName === "ui_examples" ? "examples" : language,
        passed,
        summary: output ? output.slice(0, 240) : null,
      };
    }

    case "evolve_record":
    case "evolve_session":
    case "evolve_recall":
    case "evolve_closeout":
    case "evolve_wiki": {
      const labels: Record<string, string> = {
        evolve_record: "记录 Evolve 经验",
        evolve_session: "Evolve 主题会话",
        evolve_recall: "检索 Evolve 知识",
        evolve_closeout: "Evolve 收尾提炼",
        evolve_wiki: "Evolve Wiki",
      };
      return {
        kind: "evolve",
        action: labels[toolName] ?? toolName,
        entryKind: asString(args.kind) ?? asString(args.action),
        title: asString(args.title) ?? asString(args.objective) ?? asString(args.query),
        detail: asString(args.content) ?? asString(args.definitionOfDone),
      };
    }

    case "bbtools_terminal_create":
    case "bbtools_terminal_input":
    case "bbtools_terminal_output":
    case "bbtools_terminal_close":
    case "bbtools_browser_open":
    case "bbtools_browser_capture":
    case "cua_list_windows":
    case "cua_launch_app":
    case "cua_get_browser_state": {
      const category = toolName.includes("terminal")
        ? "BB 终端"
        : toolName.includes("browser")
          ? "BB 浏览器"
          : "桌面 CUA";
      const title =
        asString(args.title) ??
        asString(args.url) ??
        asString(args.command) ??
        asString(args.toolSummary) ??
        toolName;
      const detail =
        asString(args.terminalId) ??
        asString(args.path) ??
        asString(args.name) ??
        null;
      return { kind: "envTool", category, title, detail };
    }

    default:
      return null;
  }
}

export interface SidebarBadgePill {
  text: string;
  tone: "neutral" | "active" | "good" | "warn" | "error";
  tooltip: string;
}

export function buildSidebarBadgePills(
  badge: ThreadBadgeSummary,
): SidebarBadgePill[] {
  const pills: SidebarBadgePill[] = [];
  if (badge.activeRetryAttempt > 0) {
    pills.push({
      text: `Retry #${badge.activeRetryAttempt}`,
      tone: "warn",
      tooltip: `API 正在第 ${badge.activeRetryAttempt} 次重试`,
    });
  }
  if (badge.planTotal > 0) {
    const tone: SidebarBadgePill["tone"] =
      badge.planFailed > 0
        ? "error"
        : badge.planActive
          ? "active"
          : "good";
    pills.push({
      text: `${badge.planDone}/${badge.planTotal}`,
      tone,
      tooltip:
        badge.planFailed > 0
          ? `计划 ${badge.planDone}/${badge.planTotal}（${badge.planFailed} 项失败）`
          : `计划进度 ${badge.planDone}/${badge.planTotal}`,
    });
  }
  if (badge.pendingFeedback) {
    pills.push({
      text: "待确认",
      tone: "warn",
      tooltip: "存在等待确认的报告或计划文档",
    });
  }
  if (badge.activeBgCount > 0) {
    pills.push({
      text: `${badge.activeBgCount} bg`,
      tone: "active",
      tooltip: `${badge.activeBgCount} 个活跃子代理/定时器/子线程`,
    });
  }
  return pills.slice(0, 2);
}

export interface AlignedMilestone {
  milestone: MilestoneEntry;
  messageSeq: number;
}

export function alignMilestonesToOutline(
  milestones: readonly MilestoneEntry[],
  userItems: readonly { id: string; messageSeq: number }[],
  assistantItems: readonly { id: string; messageSeq: number }[],
): AlignedMilestone[] {
  if (milestones.length === 0) return [];
  const allSeqs = [...userItems, ...assistantItems]
    .map((item) => item.messageSeq)
    .filter((seq) => Number.isFinite(seq))
    .sort((a, b) => a - b);
  if (allSeqs.length === 0) return [];

  const aligned: AlignedMilestone[] = [];
  for (const milestone of milestones) {
    // Pick nearest messageSeq at or before milestone.seq, fallback to closest messageSeq after
    let chosen = allSeqs[0];
    for (const seq of allSeqs) {
      if (seq <= milestone.seq) {
        chosen = seq;
      } else {
        if (Math.abs(seq - milestone.seq) < Math.abs(milestone.seq - chosen)) {
          chosen = seq;
        }
        break;
      }
    }
    const prev = aligned.at(-1);
    if (
      prev &&
      prev.messageSeq === chosen &&
      prev.milestone.kind === milestone.kind &&
      prev.milestone.title === milestone.title &&
      prev.milestone.detail === milestone.detail
    ) {
      continue;
    }
    aligned.push({ milestone, messageSeq: chosen });
  }
  return aligned;
}
