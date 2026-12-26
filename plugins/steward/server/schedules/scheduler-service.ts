import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { isItemClosed } from "../../lib/domain/items.ts";
import { isQuietHoursNow } from "../../lib/domain/settings.ts";
import {
  parseStrictHttpUrl,
  STEWARD_REALTIME_CHANNEL,
  type StewardChatRecord,
  type StewardRecord,
  type StewardScheduleRecord,
} from "../../lib/domain/types.ts";
import { stewardChatsTag, stewardSchedulesTag, stewardTag } from "../contract.ts";
import type { StewardStore } from "../db.ts";
import type { StewardItemService } from "../items/item-service.ts";
import { stewardNotFound } from "../rpc-errors.ts";
import type { StewardHomeService } from "../steward-home/steward-home.ts";
import type { StewardWorkPort } from "../work/work-port.ts";
import { computeNextCronRunAt } from "./cron.ts";

const execFileAsync = promisify(execFile);

export const MAX_AUTO_FIX_ATTEMPTS = 2;
export const MAX_PR_INSPECT_FAILURES = 3;
export const QUIET_OK_PROTOCOL_HINT =
  "If nothing requires the owner's attention, reply solely with QUIET_OK";
export const SCHEDULE_LEASE_MS = 120_000;
export const DEFAULT_SWEEP_INTERVAL_MS = 30_000;
export const SCHEDULE_POLL_INTERVAL_MS = 60_000;

const FAILING_CONCLUSIONS = new Set([
  "FAILURE",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);
const FAILING_STATES = new Set(["FAILURE", "ERROR"]);
const PENDING_STATUSES = new Set([
  "IN_PROGRESS",
  "QUEUED",
  "PENDING",
  "WAITING",
  "REQUESTED",
]);
const PENDING_STATES = new Set(["PENDING", "EXPECTED"]);

export type PrInspectionSnapshot =
  | {
      readonly ok: true;
      readonly state: string;
      readonly mergeStateStatus: string | null;
      readonly reviewDecision: string | null;
      readonly failingChecks: readonly string[];
      readonly hasPendingChecks: boolean;
      readonly url: string;
      readonly headRefName: string | null;
      readonly headRefOid?: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface GhPrInspectorPort {
  inspectPr(
    prUrl: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<PrInspectionSnapshot>;
}

function parseStatusCheckRollup(raw: unknown): {
  readonly failingChecks: string[];
  readonly hasPendingChecks: boolean;
} {
  if (!Array.isArray(raw)) {
    return { failingChecks: [], hasPendingChecks: false };
  }
  const failing = new Set<string>();
  let hasPendingChecks = false;

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const name =
      (typeof item.name === "string" && item.name.trim()) ||
      (typeof item.context === "string" && item.context.trim()) ||
      "check";
    const conclusion =
      typeof item.conclusion === "string" ? item.conclusion.toUpperCase() : "";
    const status = typeof item.status === "string" ? item.status.toUpperCase() : "";
    const state = typeof item.state === "string" ? item.state.toUpperCase() : "";

    if (FAILING_CONCLUSIONS.has(conclusion) || FAILING_STATES.has(state)) {
      failing.add(name);
    } else if (PENDING_STATUSES.has(status) || PENDING_STATES.has(state)) {
      hasPendingChecks = true;
    }
  }
  return { failingChecks: [...failing].sort(), hasPendingChecks };
}

export function createGhPrInspector(): GhPrInspectorPort {
  return {
    async inspectPr(prUrl, options) {
      const trimmed = parseStrictHttpUrl(prUrl);
      if (!trimmed) {
        return { ok: false, error: `Invalid PR URL: "${prUrl.trim()}".` };
      }
      try {
        const { stdout } = await execFileAsync(
          "gh",
          [
            "pr",
            "view",
            trimmed,
            "--json",
            "state,mergeStateStatus,reviewDecision,statusCheckRollup,url,headRefName,headRefOid",
          ],
          {
            timeout: 15_000,
            maxBuffer: 1_048_576,
            signal: options?.signal,
          },
        );
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        const { failingChecks, hasPendingChecks } = parseStatusCheckRollup(
          parsed.statusCheckRollup,
        );
        return {
          ok: true,
          state: typeof parsed.state === "string" ? parsed.state.toUpperCase() : "OPEN",
          mergeStateStatus:
            typeof parsed.mergeStateStatus === "string"
              ? parsed.mergeStateStatus.toUpperCase()
              : null,
          reviewDecision:
            typeof parsed.reviewDecision === "string" && parsed.reviewDecision.trim()
              ? parsed.reviewDecision.toUpperCase()
              : null,
          failingChecks,
          hasPendingChecks,
          url: typeof parsed.url === "string" && parsed.url.trim() ? parsed.url.trim() : trimmed,
          headRefName:
            typeof parsed.headRefName === "string" && parsed.headRefName.trim()
              ? parsed.headRefName.trim()
              : null,
          headRefOid:
            typeof parsed.headRefOid === "string" && parsed.headRefOid.trim()
              ? parsed.headRefOid.trim()
              : null,
        };
      } catch (error) {
        if (options?.signal?.aborted) {
          throw error;
        }
        const message =
          error instanceof Error ? error.message.replace(/\s+/g, " ").trim() : String(error);
        return {
          ok: false,
          error: message.slice(0, 280) || "Failed to inspect PR with gh CLI.",
        };
      }
    },
  };
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function buildFailureSummary(snapshot: Extract<PrInspectionSnapshot, { ok: true }>): {
  readonly failureSig: string;
  readonly summary: string;
  readonly hasIssue: boolean;
} {
  const issues: string[] = [];
  if (snapshot.failingChecks.length > 0) {
    issues.push(`failing checks: ${snapshot.failingChecks.join(", ")}`);
  }
  if (snapshot.reviewDecision === "CHANGES_REQUESTED") {
    issues.push("review decision: CHANGES_REQUESTED");
  }
  if (snapshot.mergeStateStatus === "DIRTY") {
    issues.push("merge conflict (DIRTY)");
  }
  const hasIssue = issues.length > 0;
  const failureSig = JSON.stringify({
    headRefOid: snapshot.headRefOid ?? "",
    checks: [...snapshot.failingChecks].sort(),
    review: snapshot.reviewDecision ?? "",
    merge: snapshot.mergeStateStatus ?? "",
  });
  return { failureSig, summary: issues.join("; "), hasIssue };
}

function getSchedulePrUrl(schedule: StewardScheduleRecord): string | null {
  const fromState =
    typeof schedule.state.prUrl === "string" && schedule.state.prUrl.trim()
      ? schedule.state.prUrl.trim()
      : null;
  if (fromState) return fromState;
  const fromSpec =
    typeof schedule.eventSpec?.prUrl === "string" && schedule.eventSpec.prUrl.trim()
      ? schedule.eventSpec.prUrl.trim()
      : null;
  return fromSpec;
}

export interface StewardSchedulerSessionTarget {
  readonly ensureHomeChat: (steward: StewardRecord) => StewardChatRecord;
  readonly sendChatMessage: (args: {
    readonly stewardId: string;
    readonly chatId: string;
    readonly text: string;
    readonly askedBy?: string | null;
  }) => Promise<unknown>;
}

export interface StewardSchedulerServiceDeps {
  readonly store: StewardStore;
  readonly itemService: Pick<StewardItemService, "createItem" | "updateItem" | "commentOnItem">;
  readonly homeService: Pick<StewardHomeService, "readHomeFile">;
  readonly sessionService: StewardSchedulerSessionTarget;
  readonly workPort: Pick<StewardWorkPort, "steerWorker">;
  readonly prInspector?: GhPrInspectorPort;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly warn?: (message: string) => void;
  readonly disposeSignal?: AbortSignal;
  readonly now?: () => number;
  readonly sweepIntervalMs?: number;
  readonly leaseMs?: number;
  readonly pollIntervalMs?: number;
}

export interface TriggerScheduleResult {
  readonly schedule: StewardScheduleRecord;
  readonly triggered: boolean;
  readonly skippedReason: string | null;
}

export function createStewardSchedulerService(deps: StewardSchedulerServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const sweepIntervalMs = deps.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
  const leaseMs = deps.leaseMs ?? SCHEDULE_LEASE_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? SCHEDULE_POLL_INTERVAL_MS;
  const prInspector = deps.prInspector ?? createGhPrInspector();

  const notifySchedules = (stewardId: string) => {
    deps.invalidate?.([
      stewardTag(stewardId),
      stewardSchedulesTag(stewardId),
      "steward:schedules:all",
      "console:overview",
    ]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, { stewardId, scopes: ["schedules"] });
  };

  const buildSchedulePrompt = (
    prefix: string,
    schedule: StewardScheduleRecord,
  ): string => {
    const base = `${prefix}\n${schedule.prompt || schedule.name}`;
    return schedule.quietWhenOk ? `${base}\n\n${QUIET_OK_PROTOCOL_HINT}` : base;
  };

  const notifyChats = (stewardId: string) => {
    deps.invalidate?.([stewardTag(stewardId), stewardChatsTag(stewardId)]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, { stewardId, scopes: ["chats"] });
  };

  const ensureScheduleChat = (
    steward: StewardRecord,
    schedule: StewardScheduleRecord,
  ): StewardChatRecord => {
    if (schedule.runningChatId) {
      const existing = deps.store.getChat(schedule.runningChatId);
      if (
        existing &&
        existing.stewardId === steward.id &&
        existing.kind === "schedule" &&
        existing.status !== "archived"
      ) {
        return existing;
      }
    }
    const homeChat = deps.sessionService.ensureHomeChat(steward);
    const created = deps.store.insertChat({
      stewardId: steward.id,
      kind: "schedule",
      title: `Schedule: ${schedule.name}`,
      parentChatId: homeChat.id,
      projectId: steward.projectId,
      scheduleId: schedule.id,
      status: "idle",
      isOwnerOnly: false,
      lastActiveAt: now(),
    });
    deps.store.updateSchedule(schedule.id, { runningChatId: created.id });
    notifyChats(steward.id);
    return created;
  };

  const resolveWatchPrTargetChat = (
    steward: StewardRecord,
    schedule: StewardScheduleRecord,
    prUrl: string,
  ): StewardChatRecord => {
    const preferredWorkerId =
      typeof schedule.state.workerChatId === "string" && schedule.state.workerChatId.trim()
        ? schedule.state.workerChatId.trim()
        : schedule.runningChatId;
    if (preferredWorkerId) {
      const candidate = deps.store.getChat(preferredWorkerId);
      if (
        candidate &&
        candidate.stewardId === steward.id &&
        candidate.kind === "worker" &&
        candidate.threadId &&
        candidate.status !== "archived" &&
        candidate.status !== "error"
      ) {
        return candidate;
      }
    }
    const matchingWorker = deps.store
      .listChats(steward.id, "worker")
      .find(
        (chat) =>
          Boolean(chat.threadId) &&
          chat.status !== "archived" &&
          chat.status !== "error" &&
          chat.prUrl === prUrl,
      );
    if (matchingWorker) return matchingWorker;
    return deps.sessionService.ensureHomeChat(steward);
  };

  const escalatePrToNeedsYou = async (args: {
    readonly steward: StewardRecord;
    readonly schedule: StewardScheduleRecord;
    readonly prUrl: string;
    readonly note: string;
  }): Promise<void> => {
    const prLink = { kind: "pr" as const, label: "PR", target: args.prUrl };
    const existing = args.schedule.itemUid
      ? deps.store.getItem(args.schedule.itemUid)
      : null;

    if (existing && existing.stewardId === args.steward.id) {
      if (isItemClosed(existing.state)) {
        return;
      }
      await deps.itemService.updateItem({
        uid: existing.uid,
        state: "needs_you",
        assigneeKind: "owner",
        assigneeStewardId: null,
        statusNote: args.note,
        appendLinks: [prLink],
        actor: "scheduler",
      });
      if (existing.state === "needs_you") {
        deps.itemService.commentOnItem({
          uid: existing.uid,
          body: args.note,
          actor: "scheduler",
        });
      }
      return;
    }

    const created = await deps.itemService.createItem({
      stewardId: args.steward.id,
      title: `PR needs attention: ${args.schedule.name}`,
      description: args.note,
      state: "needs_you",
      statusNote: args.note,
      assigneeKind: "owner",
      links: [prLink],
      askedBy: "scheduler",
      actor: "scheduler",
    });
    deps.store.updateSchedule(args.schedule.id, { itemUid: created.uid });
  };

  const executeWatchPr = async (
    steward: StewardRecord,
    schedule: StewardScheduleRecord,
    ts: number,
    signal?: AbortSignal,
  ): Promise<StewardScheduleRecord> => {
    const prUrl = getSchedulePrUrl(schedule);
    if (!prUrl) {
      return (
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt: ts,
          lastStatus: "escalated_needs_you",
          lastError: "Missing PR URL on watch_pr schedule.",
        }) ?? schedule
      );
    }

    const snapshot = await prInspector.inspectPr(prUrl, { signal });
    if (!snapshot.ok) {
      if (signal?.aborted) {
        return schedule;
      }
      const prevFailures = Number(schedule.state.inspectFailures ?? 0);
      const nextFailures = prevFailures + 1;
      if (nextFailures < MAX_PR_INSPECT_FAILURES) {
        return (
          deps.store.updateSchedule(schedule.id, {
            lastRunAt: ts,
            nextRunAt: ts + pollIntervalMs,
            lastStatus: "inspect_error",
            lastError: snapshot.error,
            state: { ...schedule.state, prUrl, inspectFailures: nextFailures },
          }) ?? schedule
        );
      }
      const note = `PR watch failed ${nextFailures} consecutive times for ${prUrl}: ${snapshot.error}`;
      await escalatePrToNeedsYou({ steward, schedule, prUrl, note });
      return (
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt: ts,
          lastStatus: "escalated_needs_you",
          lastError: snapshot.error,
          state: {
            ...schedule.state,
            prUrl,
            phase: "escalated",
            inspectFailures: nextFailures,
          },
        }) ?? schedule
      );
    }

    const baseOkState = {
      ...schedule.state,
      prUrl: snapshot.url,
      inspectFailures: 0,
    };

    if (snapshot.state === "MERGED") {
      if (schedule.itemUid) {
        const linked = deps.store.getItem(schedule.itemUid);
        if (linked && linked.stewardId === steward.id && !isItemClosed(linked.state)) {
          await deps.itemService.updateItem({
            uid: linked.uid,
            state: "done",
            statusNote: "PR merged",
            appendLinks: [{ kind: "pr", label: "PR", target: snapshot.url }],
            actor: "scheduler",
          });
        }
      }
      return (
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt: ts,
          lastStatus: "merged",
          lastError: null,
          state: { ...baseOkState, phase: "merged", unchangedFailureCount: 0 },
        }) ?? schedule
      );
    }

    if (snapshot.state === "CLOSED") {
      if (schedule.itemUid) {
        const linked = deps.store.getItem(schedule.itemUid);
        if (linked && linked.stewardId === steward.id && !isItemClosed(linked.state)) {
          await deps.itemService.updateItem({
            uid: linked.uid,
            statusNote: "PR closed without merge",
            appendLinks: [{ kind: "pr", label: "PR", target: snapshot.url }],
            actor: "scheduler",
          });
          deps.itemService.commentOnItem({
            uid: linked.uid,
            body: "PR closed without merge",
            actor: "scheduler",
          });
        }
      }
      return (
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt: ts,
          lastStatus: "closed",
          lastError: null,
          state: { ...baseOkState, phase: "closed", unchangedFailureCount: 0 },
        }) ?? schedule
      );
    }

    const { failureSig, summary, hasIssue } = buildFailureSummary(snapshot);
    if (!hasIssue) {
      const nextState =
        !snapshot.hasPendingChecks &&
        (schedule.state.lastHandledFailureSig !== null ||
          Number(schedule.state.unchangedFailureCount ?? 0) > 0)
          ? {
              ...baseOkState,
              phase: "watching",
              lastHandledFailureSig: null,
              unchangedFailureCount: 0,
            }
          : { ...baseOkState, phase: "watching" };
      return (
        deps.store.updateSchedule(schedule.id, {
          lastRunAt: ts,
          nextRunAt: ts + pollIntervalMs,
          lastStatus: snapshot.hasPendingChecks ? "checks_pending" : "checks_passing",
          lastError: null,
          state: nextState,
        }) ?? schedule
      );
    }

    const fixAttempts = Number(schedule.state.fixAttempts ?? 0);
    const unchangedFailureCount = Number(schedule.state.unchangedFailureCount ?? 0);
    const lastHandledFailureSig =
      typeof schedule.state.lastHandledFailureSig === "string"
        ? schedule.state.lastHandledFailureSig
        : null;
    const targetChat = resolveWatchPrTargetChat(steward, schedule, snapshot.url);

    if (targetChat.status === "active") {
      return (
        deps.store.updateSchedule(schedule.id, {
          lastRunAt: ts,
          nextRunAt: ts + pollIntervalMs,
          lastStatus: "waiting_worker",
          lastError: null,
          state: baseOkState,
        }) ?? schedule
      );
    }
    if (snapshot.hasPendingChecks && fixAttempts > 0 && failureSig === lastHandledFailureSig) {
      return (
        deps.store.updateSchedule(schedule.id, {
          lastRunAt: ts,
          nextRunAt: ts + pollIntervalMs,
          lastStatus: "checks_pending",
          lastError: null,
          state: baseOkState,
        }) ?? schedule
      );
    }

    if (fixAttempts >= MAX_AUTO_FIX_ATTEMPTS) {
      const escalationNote = `PR still failing after ${MAX_AUTO_FIX_ATTEMPTS} auto-fix attempts: ${summary}`;
      await escalatePrToNeedsYou({
        steward,
        schedule,
        prUrl: snapshot.url,
        note: escalationNote,
      });
      return (
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastRunAt: ts,
          lastStatus: "escalated_needs_you",
          lastError: summary,
          state: {
            ...baseOkState,
            phase: "escalated",
            fixAttempts,
            unchangedFailureCount,
            lastHandledFailureSig: failureSig,
          },
        }) ?? schedule
      );
    }

    if (failureSig === lastHandledFailureSig) {
      const nextUnchanged = unchangedFailureCount + 1;
      if (nextUnchanged >= MAX_AUTO_FIX_ATTEMPTS) {
        const escalationNote = `PR still failing with no new commit after auto-fix attempt ${fixAttempts}/${MAX_AUTO_FIX_ATTEMPTS}: ${summary}`;
        await escalatePrToNeedsYou({
          steward,
          schedule,
          prUrl: snapshot.url,
          note: escalationNote,
        });
        return (
          deps.store.updateSchedule(schedule.id, {
            enabled: false,
            nextRunAt: null,
            lastRunAt: ts,
            lastStatus: "escalated_needs_you",
            lastError: summary,
            state: {
              ...baseOkState,
              phase: "escalated",
              fixAttempts,
              unchangedFailureCount: nextUnchanged,
              lastHandledFailureSig: failureSig,
            },
          }) ?? schedule
        );
      }
      return (
        deps.store.updateSchedule(schedule.id, {
          lastRunAt: ts,
          nextRunAt: ts + pollIntervalMs,
          lastStatus: "auto_fix_pending",
          lastError: null,
          state: {
            ...baseOkState,
            unchangedFailureCount: nextUnchanged,
          },
        }) ?? schedule
      );
    }

    const nextAttempt = fixAttempts + 1;
    if (schedule.itemUid) {
      const linked = deps.store.getItem(schedule.itemUid);
      if (
        linked &&
        linked.stewardId === steward.id &&
        !isItemClosed(linked.state) &&
        linked.state !== "needs_you"
      ) {
        await deps.itemService.updateItem({
          uid: linked.uid,
          state: "working",
          statusNote: `Auto-fixing PR (${nextAttempt}/${MAX_AUTO_FIX_ATTEMPTS}): ${summary}`,
          appendLinks: [{ kind: "pr", label: "PR", target: snapshot.url }],
          actor: "scheduler",
        });
      }
    }

    const brief = [
      `[PR auto-fix attempt ${nextAttempt}/${MAX_AUTO_FIX_ATTEMPTS}]`,
      `PR: ${snapshot.url}`,
      ...(snapshot.headRefName ? [`Branch: ${snapshot.headRefName}`] : []),
      `Issues: ${summary}`,
      "Fix the root cause, push an update to the branch, and keep changes minimal.",
    ].join("\n");

    if (targetChat.kind === "worker") {
      await deps.workPort.steerWorker({
        stewardId: steward.id,
        workerChatId: targetChat.id,
        prompt: brief,
      });
    } else {
      await deps.sessionService.sendChatMessage({
        stewardId: steward.id,
        chatId: targetChat.id,
        text: brief,
        askedBy: "scheduler",
      });
    }

    return (
      deps.store.updateSchedule(schedule.id, {
        lastRunAt: ts,
        nextRunAt: ts + pollIntervalMs,
        lastStatus: `auto_fixing (${nextAttempt}/${MAX_AUTO_FIX_ATTEMPTS})`,
        lastError: null,
        state: {
          ...baseOkState,
          phase: "auto_fixing",
          fixAttempts: nextAttempt,
          unchangedFailureCount: 0,
          lastHandledFailureSig: failureSig,
          workerChatId:
            targetChat.kind === "worker"
              ? targetChat.id
              : (schedule.state.workerChatId ?? null),
        },
      }) ?? schedule
    );
  };

  const evaluateEventWait = async (
    steward: StewardRecord,
    schedule: StewardScheduleRecord,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    const spec = schedule.eventSpec ?? {};
    const eventType =
      typeof spec.event === "string"
        ? spec.event.trim()
        : typeof spec.type === "string"
          ? spec.type.trim()
          : "";

    if (eventType === "pr_merged") {
      const prUrl = typeof spec.prUrl === "string" ? spec.prUrl.trim() : "";
      if (!prUrl) return false;
      const snap = await prInspector.inspectPr(prUrl, { signal });
      return snap.ok && snap.state === "MERGED";
    }
    if (eventType === "item_done") {
      const itemUid =
        typeof spec.itemUid === "string" && spec.itemUid.trim()
          ? spec.itemUid.trim()
          : schedule.itemUid;
      if (!itemUid) return false;
      const item = deps.store.getItem(itemUid);
      return Boolean(item && item.stewardId === steward.id && item.state === "done");
    }
    if (eventType === "home_file_exists") {
      const relPath = typeof spec.path === "string" ? spec.path.trim() : "";
      if (!relPath) return false;
      try {
        await deps.homeService.readHomeFile({
          steward,
          relativePath: relPath,
          signal,
        });
        return true;
      } catch (error) {
        if (
          error instanceof experimental_PluginRpcRefusal &&
          error.code === "not_found"
        ) {
          return false;
        }
        throw error;
      }
    }
    return false;
  };

  const executeScheduleWithLease = async (
    scheduleId: string,
    options?: { readonly signal?: AbortSignal; readonly force?: boolean },
  ): Promise<TriggerScheduleResult> => {
    const existing = deps.store.getSchedule(scheduleId);
    if (!existing) {
      throw stewardNotFound(`Schedule "${scheduleId}" not found.`);
    }
    const steward = deps.store.getSteward(existing.stewardId);
    if (!steward) {
      throw stewardNotFound(`Steward "${existing.stewardId}" not found.`);
    }
    if (steward.paused) {
      return {
        schedule: existing,
        triggered: false,
        skippedReason: "steward_paused",
      };
    }
    if (!options?.force) {
      const settings = deps.store.getSettings();
      if (settings.globalPaused) {
        return {
          schedule: existing,
          triggered: false,
          skippedReason: "global_paused",
        };
      }
      if (isQuietHoursNow(settings, now())) {
        return {
          schedule: existing,
          triggered: false,
          skippedReason: "quiet_hours",
        };
      }
    }

    const ts = now();
    const expectedLeaseUntil = ts + Math.max(1_000, leaseMs);
    const acquired = deps.store.acquireScheduleLease(existing.id, ts, leaseMs);
    if (!acquired) {
      return {
        schedule: existing,
        triggered: false,
        skippedReason: "already_running",
      };
    }

    const signalList: AbortSignal[] = [];
    if (options?.signal) signalList.push(options.signal);
    if (deps.disposeSignal) signalList.push(deps.disposeSignal);
    const mergedSignal =
      signalList.length === 0
        ? undefined
        : signalList.length === 1
          ? signalList[0]
          : AbortSignal.any(signalList);

    try {
      const fresh = deps.store.getSchedule(existing.id);
      if (!fresh) {
        throw stewardNotFound(`Schedule "${scheduleId}" not found.`);
      }
      if (!options?.force && !fresh.enabled) {
        return { schedule: fresh, triggered: false, skippedReason: "disabled" };
      }

      let updated: StewardScheduleRecord;
      const markDispatchStarted = () => {
        deps.store.updateSchedule(fresh.id, {
          lastRunAt: ts,
          lastStatus: "running",
          lastError: null,
          state: {
            ...fresh.state,
            lastOutcome: null,
            lastOutcomeRunAt: null,
          },
        });
      };
      const finishDispatch = (args: {
        readonly chatId: string;
        readonly defaultStatus: string;
        readonly nextRunAt: number | null;
        readonly enabled?: boolean;
      }): StewardScheduleRecord => {
        const latest = deps.store.getSchedule(fresh.id) ?? fresh;
        const quietOutcome =
          latest.lastStatus === "quiet_ok" &&
          latest.state.lastOutcome === "quiet_ok" &&
          latest.state.lastOutcomeRunAt === ts;
        return (
          deps.store.updateSchedule(fresh.id, {
            runningChatId: args.chatId,
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
            lastRunAt: ts,
            nextRunAt: args.nextRunAt,
            lastStatus: quietOutcome ? "quiet_ok" : args.defaultStatus,
            lastError: null,
            state: quietOutcome
              ? latest.state
              : {
                  ...latest.state,
                  lastOutcome: null,
                  lastOutcomeRunAt: null,
                },
          }) ?? fresh
        );
      };
      if (fresh.kind === "cron") {
        const chat = ensureScheduleChat(steward, fresh);
        markDispatchStarted();
        await deps.sessionService.sendChatMessage({
          stewardId: steward.id,
          chatId: chat.id,
          text: buildSchedulePrompt(`[Scheduled: ${fresh.name}]`, fresh),
          askedBy: "scheduler",
        });
        const nextRunAt = fresh.cronExpr
          ? computeNextCronRunAt(fresh.cronExpr, fresh.timezone, ts + 1_000)
          : null;
        updated = finishDispatch({
          chatId: chat.id,
          defaultStatus: "ok",
          nextRunAt,
        });
      } else if (fresh.kind === "once") {
        const chat = ensureScheduleChat(steward, fresh);
        markDispatchStarted();
        await deps.sessionService.sendChatMessage({
          stewardId: steward.id,
          chatId: chat.id,
          text: buildSchedulePrompt(`[Scheduled: ${fresh.name}]`, fresh),
          askedBy: "scheduler",
        });
        updated = finishDispatch({
          chatId: chat.id,
          defaultStatus: "ok",
          nextRunAt: null,
          enabled: false,
        });
      } else if (fresh.kind === "watch_pr") {
        updated = await executeWatchPr(steward, fresh, ts, mergedSignal);
      } else {
        const matched = options?.force
          ? true
          : await evaluateEventWait(steward, fresh, mergedSignal);
        if (matched) {
          const chat = ensureScheduleChat(steward, fresh);
          markDispatchStarted();
          await deps.sessionService.sendChatMessage({
            stewardId: steward.id,
            chatId: chat.id,
            text: buildSchedulePrompt(`[Event triggered: ${fresh.name}]`, fresh),
            askedBy: "scheduler",
          });
          updated = finishDispatch({
            chatId: chat.id,
            defaultStatus: "triggered",
            nextRunAt: null,
            enabled: false,
          });
        } else {
          updated =
            deps.store.updateSchedule(fresh.id, {
              lastRunAt: ts,
              nextRunAt: ts + pollIntervalMs,
              lastStatus: "waiting",
              lastError: null,
            }) ?? fresh;
        }
      }

      notifySchedules(steward.id);
      return { schedule: updated, triggered: true, skippedReason: null };
    } catch (error) {
      if (mergedSignal?.aborted) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      deps.warn?.(
        `[steward] Schedule "${existing.id}" (${existing.name}) failed: ${message}`,
      );
      const nextRetry =
        existing.kind === "cron" || existing.kind === "watch_pr" || existing.kind === "event_wait"
          ? ts + pollIntervalMs
          : null;
      const errored =
        deps.store.updateSchedule(existing.id, {
          lastRunAt: ts,
          lastStatus: "error",
          lastError: message.slice(0, 400),
          ...(nextRetry !== null ? { nextRunAt: nextRetry } : {}),
        }) ?? existing;
      notifySchedules(steward.id);
      return { schedule: errored, triggered: false, skippedReason: "error" };
    } finally {
      deps.store.releaseScheduleLease(existing.id, expectedLeaseUntil);
    }
  };

  const sweepOnce = async (signal?: AbortSignal): Promise<number> => {
    const settings = deps.store.getSettings();
    if (settings.globalPaused) return 0;
    if (isQuietHoursNow(settings, now())) return 0;
    const due = deps.store.listDueSchedules(now());
    let ran = 0;
    for (const schedule of due) {
      if (signal?.aborted) break;
      const res = await executeScheduleWithLease(schedule.id, { signal });
      if (res.triggered) ran += 1;
    }
    return ran;
  };

  const triggerScheduleNow = (scheduleId: string, signal?: AbortSignal) =>
    executeScheduleWithLease(scheduleId, { signal, force: true });

  const start = async (signal: AbortSignal): Promise<void> => {
    while (!signal.aborted) {
      try {
        await sweepOnce(signal);
      } catch (error) {
        deps.warn?.(
          `[steward] Scheduler sweep failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (signal.aborted) break;
      await waitAbortable(sweepIntervalMs, signal);
    }
  };

  return {
    sweepOnce,
    triggerScheduleNow,
    start,
  };
}

export type StewardSchedulerService = ReturnType<typeof createStewardSchedulerService>;
