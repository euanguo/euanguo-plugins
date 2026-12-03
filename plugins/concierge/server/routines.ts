import { CronExpressionParser } from "cron-parser";
import { checkAutonomyAdmission } from "../lib/domain/autonomy-policy.ts";
import type { RoutineDto, RoutineScheduleKind } from "../lib/schemas/concierge.ts";
import type { ConciergeOrchestrator } from "./orchestrator.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";

export function computeNextCronRunAt(
  cron: string,
  timezone: string,
  fromMs = Date.now(),
): number {
  const expr = cron.trim();
  if (!expr) {
    throw new Error("Cron expression cannot be empty.");
  }
  try {
    const interval = CronExpressionParser.parse(expr, {
      currentDate: new Date(fromMs),
      tz: timezone || "UTC",
    });
    return interval.next().getTime();
  } catch (err) {
    throw new Error(
      `Invalid cron expression "${expr}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function computeNextRoutineRun(
  scheduleKind: RoutineScheduleKind,
  cron: string,
  runOnceAt: number | null | undefined,
  timezone: string,
  fromMs = Date.now(),
): number | null {
  if (scheduleKind === "once") {
    return runOnceAt && runOnceAt > fromMs ? runOnceAt : null;
  }
  return computeNextCronRunAt(cron, timezone, fromMs);
}

export function createRoutineService(args: {
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly orchestrator: ConciergeOrchestrator;
}) {
  const { store, service, orchestrator } = args;

  function saveRoutineWithSchedule(input: {
    id?: string;
    agentId: string;
    title: string;
    cron: string;
    timezone?: string;
    scheduleKind?: RoutineScheduleKind;
    runOnceAt?: number | null;
    quietWhenOk?: boolean;
    prompt: string;
    enabled?: boolean;
  }): RoutineDto {
    const tz = input.timezone ?? store.getGlobalSettings().timezone;
    const enabled = input.enabled !== false;
    const scheduleKind: RoutineScheduleKind =
      input.scheduleKind === "once" ? "once" : "cron";
    const nextRunAt = enabled
      ? computeNextRoutineRun(scheduleKind, input.cron, input.runOnceAt, tz)
      : null;
    const saved = store.saveRoutine({
      ...input,
      timezone: tz,
      scheduleKind,
      runOnceAt: scheduleKind === "once" ? (input.runOnceAt ?? null) : null,
      enabled,
      nextRunAt,
    });
    service.publishAll();
    return saved;
  }

  function toggleRoutineWithSchedule(
    routineId: string,
    enabled: boolean,
  ): RoutineDto {
    const existing = store.getRoutine(routineId);
    if (!existing) {
      throw new Error(`Routine not found: ${routineId}`);
    }
    const nextRunAt = enabled
      ? computeNextRoutineRun(
          existing.scheduleKind,
          existing.cron,
          existing.runOnceAt,
          existing.timezone,
        )
      : null;
    const updated = store.toggleRoutine(routineId, enabled, nextRunAt);
    service.publishAll();
    return updated;
  }

  async function runRoutineById(
    routineId: string,
    options?: { readonly manual?: boolean; readonly nowMs?: number },
  ): Promise<{
    executed: boolean;
    reason: string | null;
    routine: RoutineDto;
  }> {
    const nowMs = options?.nowMs ?? Date.now();
    const routine = store.getRoutine(routineId);
    if (!routine) {
      throw new Error(`Routine not found: ${routineId}`);
    }
    const agent = store.getAgentSummary(routine.agentId);
    if (!agent) {
      throw new Error(`Owning assistant not found for routine: ${routine.id}`);
    }
    const settings = store.getGlobalSettings();
    const policy = store.getAutonomyPolicy(agent.id);
    const nextRunAt =
      routine.scheduleKind === "once"
        ? null
        : computeNextCronRunAt(
            routine.cron,
            routine.timezone || settings.timezone,
            nowMs,
          );

    if (!options?.manual) {
      const admission = checkAutonomyAdmission({
        level: agent.autonomyLevel,
        requiredLevel: "L2",
        globalPaused: settings.globalPaused,
        agentPaused: agent.paused,
        nowMs,
        timezone: routine.timezone || settings.timezone,
        respectQuietHours: settings.respectQuietHours,
        quietStartMinute: settings.quietStartMinute,
        quietEndMinute: settings.quietEndMinute,
        runsToday: store.countTodayDecisions(agent.id),
        dailyBudget: policy.dailyBudgetOverride ?? settings.dailyAutonomyBudget,
      });

      if (!admission.allowed) {
        const retryAt =
          routine.scheduleKind === "once" ? nowMs + 15 * 60_000 : nextRunAt;
        const updated = store.updateRoutineRunState(routine.id, {
          lastStatus: admission.reason === "quiet_hours" ? "quiet" : "idle",
          nextRunAt: retryAt,
        });
        store.recordDecisionLog({
          agentId: agent.id,
          autonomyLevel: agent.autonomyLevel,
          outcome: "blocked",
          title: `Routine skipped: ${routine.title}`,
          reason: admission.reason,
        });
        service.publishAll();
        return { executed: false, reason: admission.reason, routine: updated };
      }
    }

    store.updateRoutineRunState(routine.id, {
      lastStatus: "running",
      lastRunAt: nowMs,
      nextRunAt,
    });

    try {
      await orchestrator.startWorkerTask({
        agentId: agent.id,
        title: `Routine · ${routine.title}`,
        prompt: `[Concierge Routine: ${routine.title}]\n${routine.prompt}`,
        kind: "routine",
      });
      store.recordDecisionLog({
        agentId: agent.id,
        autonomyLevel: agent.autonomyLevel,
        outcome: "allowed",
        title: `Routine run: ${routine.title}`,
        reason: options?.manual
          ? "Manual trigger"
          : routine.scheduleKind === "once"
            ? "Scheduled one-time run"
            : `Cron due (${routine.cron})`,
      });
      const okRoutine = store.updateRoutineRunState(routine.id, {
        lastStatus: routine.quietWhenOk ? "quiet" : "ok",
        lastRunAt: nowMs,
        nextRunAt: routine.scheduleKind === "once" ? null : nextRunAt,
        consecutiveFailures: 0,
        ...(routine.scheduleKind === "once" ? { enabled: false } : {}),
      });
      service.publishWorkspace();
      return { executed: true, reason: null, routine: okRoutine };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failures = routine.consecutiveFailures + 1;
      const shouldAutoPause = failures >= 3;
      const failedRoutine = store.updateRoutineRunState(routine.id, {
        lastStatus: "failed",
        lastRunAt: nowMs,
        nextRunAt: shouldAutoPause ? null : nextRunAt,
        consecutiveFailures: failures,
        enabled: shouldAutoPause ? false : routine.enabled,
      });
      if (shouldAutoPause) {
        store.createHumanTask({
          agentId: agent.id,
          kind: "review",
          blocking: false,
          title: `Routine auto-paused after 3 failures: ${routine.title}`,
          stepsMarkdown: `Last error:\n${msg}`,
        });
      }
      service.publishAll();
      return { executed: false, reason: msg, routine: failedRoutine };
    }
  }

  async function tickDueRoutines(nowMs = Date.now()): Promise<number> {
    const due = store.listDueRoutines(nowMs);
    let ran = 0;
    for (const routine of due) {
      const res = await runRoutineById(routine.id, { manual: false, nowMs });
      if (res.executed) ran += 1;
    }
    return ran;
  }

  return {
    computeNextCronRunAt,
    saveRoutineWithSchedule,
    toggleRoutineWithSchedule,
    runRoutineById,
    tickDueRoutines,
  };
}

export type ConciergeRoutineService = ReturnType<typeof createRoutineService>;
