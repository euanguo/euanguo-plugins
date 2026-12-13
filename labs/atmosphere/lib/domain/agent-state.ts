import type { AgentReactiveState } from "./pack-schema.ts";

export interface SidebarThreadLike {
  readonly id: string;
  readonly isArchived?: boolean;
  readonly hasPendingInteraction?: boolean;
  readonly indicator?: string;
  readonly activity?: {
    readonly workflows?: number;
    readonly backgroundAgents?: number;
    readonly backgroundCommands?: number;
    readonly planMode?: number;
    readonly goals?: number;
  };
}

export interface AgentActivitySnapshot {
  readonly state: AgentReactiveState;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly errorCount: number;
}

const WORKING_INDICATORS = new Set([
  "runtime",
  "workflow",
  "background-agent",
  "background-command",
  "plan-mode",
  "goal",
]);

/**
 * Pure reducer mapping BB `experimental_useSidebarThreads()` rows into a
 * normalized Atmosphere reactive state (`error` > `waiting` > `streaming` > `idle`).
 */
export function deriveAgentActivitySnapshot(
  threads: readonly SidebarThreadLike[],
): AgentActivitySnapshot {
  let workingCount = 0;
  let waitingCount = 0;
  let errorCount = 0;

  for (const thread of threads) {
    if (thread.isArchived) continue;
    const indicator = thread.indicator ?? "";
    const activity = thread.activity;
    const activeTasks =
      (activity?.workflows ?? 0) +
      (activity?.backgroundAgents ?? 0) +
      (activity?.backgroundCommands ?? 0) +
      (activity?.goals ?? 0);

    if (indicator === "unread-error") {
      errorCount += 1;
    }
    if (thread.hasPendingInteraction || indicator === "waiting-for-input") {
      waitingCount += 1;
    } else if (WORKING_INDICATORS.has(indicator) || activeTasks > 0) {
      workingCount += 1;
    }
  }

  let state: AgentReactiveState = "idle";
  if (errorCount > 0) state = "error";
  else if (waitingCount > 0) state = "waiting";
  else if (workingCount > 0) state = "streaming";

  return {
    state,
    workingCount,
    waitingCount,
    errorCount,
  };
}
