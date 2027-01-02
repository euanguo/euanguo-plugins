/**
 * Event & hook reactor for Harbor Captain:
 * - Dual-track `user_said` capture (`message.dispatch` hook O(1) fast-path
 *   ALWAYS returning `{ action: "proceed" }` + `message.dispatched` event).
 * - Exhaustive 5-branch `experimental_thread.settled` handling with settled-
 *   captain archive & cascade protection.
 * - `turn.failed` increments `retry_count` & evaluates breaker without double-
 *   recording inbox `failed`.
 * - `interaction.pending` wakes settled captains when `createdAt > settledAt`.
 * - `thread.active` refreshes `pendingCounts` so stale request banners clear.
 * - `reconcileOnStartup` queries active crew in 200-item chunks (`limit: 200`).
 */

import type {
  BbPluginApi,
  MessageDispatchHookDecision,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";

type PendingInteraction = PluginThreadEventPayloads["interaction.pending"]["interaction"];
type ThreadQueuedMessage = PluginThreadEventPayloads["message.dispatched"]["entry"];
import {
  captainDedupeKey,
  sanitizeCaptainText,
  shortCaptainHash,
  type CaptainInboxKind,
} from "../../lib/domain/captain.ts";
import type { CaptainSettingsStore } from "../../lib/stores/captain-settings-store.ts";
import type { CaptainStore } from "../../lib/stores/captain-store.ts";
import type { StoredLifecycleRow } from "../lifecycle-service.ts";
import { retryIdempotentSdkRead } from "../loopback-retry.ts";
import { evaluateCircuitBreaker } from "./guards.ts";
import type { CaptainWakeCoalescer } from "./wake-coalescer.ts";

export interface CaptainReactorLifecyclePort {
  readOne(threadId: string): StoredLifecycleRow | undefined;
}

export interface CaptainReactor {
  register(): void;
  syncActiveCrewSet(): void;
  getPendingCounts(): Record<string, number>;
  refreshPendingCountForCrew(captainThreadId: string, crewThreadId: string): Promise<number>;
  reconcileOnStartup(signal?: AbortSignal): Promise<void>;
}

function extractQueuedText(entry: ThreadQueuedMessage): string {
  const parts: string[] = [];
  for (const block of entry.content) {
    if (block.type === "text" && block.text.trim().length > 0) {
      parts.push(block.text.trim());
    }
  }
  return parts.join("\n");
}

function summarizeInteraction(interaction: PendingInteraction): string {
  const payload = interaction.payload;
  if (payload.kind === "approval") {
    const reason = payload.reason ? ` (${payload.reason})` : "";
    const subject = payload.subject;
    if (subject.kind === "command") {
      return `approval:command ${subject.command}${reason}`;
    }
    return `approval:${subject.kind}${reason}`;
  }
  if (payload.kind === "user_question") {
    const first = payload.questions[0]?.prompt ?? "question";
    return `user_question (${payload.questions.length}): ${first}`;
  }
  return `unsupported:${payload.kind}`;
}

export function createCaptainReactor(input: {
  readonly bb: BbPluginApi;
  readonly store: CaptainStore;
  readonly settingsStore: CaptainSettingsStore;
  readonly lifecycle: CaptainReactorLifecyclePort;
  readonly coalescer: CaptainWakeCoalescer;
  readonly onCaptainChanged: () => void;
  readonly onThreadDeleted: (threadId: string) => void;
  readonly now?: () => number;
}): CaptainReactor {
  const {
    bb,
    store,
    settingsStore,
    lifecycle,
    coalescer,
    onCaptainChanged,
    onThreadDeleted,
  } = input;
  const now = input.now ?? (() => Date.now());

  const activeCrewSet = new Set<string>();
  const ignoredCascadeIds = new Set<string>();
  const pendingByCaptainCrew = new Map<string, Map<string, number>>();
  let registered = false;

  const syncActiveCrewSet = (): void => {
    activeCrewSet.clear();
    const liveIds = new Set(store.listActiveCrewIds());
    for (const id of liveIds) activeCrewSet.add(id);

    // Drop stale pending counts for released crew threads.
    for (const [captainId, crewMap] of pendingByCaptainCrew) {
      for (const crewId of crewMap.keys()) {
        if (!liveIds.has(crewId)) crewMap.delete(crewId);
      }
      if (crewMap.size === 0) pendingByCaptainCrew.delete(captainId);
    }
  };

  const setCrewPendingCount = (
    captainThreadId: string,
    crewThreadId: string,
    count: number,
  ): boolean => {
    const normalized = Math.max(0, Math.round(count));
    let crewMap = pendingByCaptainCrew.get(captainThreadId);
    const previous = crewMap?.get(crewThreadId) ?? 0;
    if (previous === normalized) return false;
    if (normalized === 0) {
      crewMap?.delete(crewThreadId);
      if (crewMap !== undefined && crewMap.size === 0) {
        pendingByCaptainCrew.delete(captainThreadId);
      }
    } else {
      if (crewMap === undefined) {
        crewMap = new Map<string, number>();
        pendingByCaptainCrew.set(captainThreadId, crewMap);
      }
      crewMap.set(crewThreadId, normalized);
    }
    return true;
  };

  const getPendingCounts = (): Record<string, number> => {
    const totals: Record<string, number> = {};
    for (const [captainId, crewMap] of pendingByCaptainCrew) {
      let sum = 0;
      for (const count of crewMap.values()) sum += count;
      if (sum > 0) totals[captainId] = sum;
    }
    return totals;
  };

  const enqueueAndWake = (params: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly crewEpoch: number;
    readonly kind: CaptainInboxKind;
    readonly suffix: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly occurredAt: number;
    readonly wake?: boolean;
  }): boolean => {
    const dedupeKey = captainDedupeKey(
      params.captainThreadId,
      params.crewThreadId,
      params.crewEpoch,
      params.suffix,
    );
    const result = store.enqueueInbox({
      captainThreadId: params.captainThreadId,
      crewThreadId: params.crewThreadId,
      crewEpoch: params.crewEpoch,
      kind: params.kind,
      dedupeKey,
      payloadJson: JSON.stringify(params.payload),
      occurredAt: params.occurredAt,
    });
    if (result.inserted && params.wake !== false) {
      coalescer.schedule(params.captainThreadId, [params.kind]);
    }
    return result.inserted;
  };

  const isCascadeArchiveFromSettledCaptain = (
    captainThreadId: string,
    crewThreadId: string,
  ): boolean => {
    if (ignoredCascadeIds.has(crewThreadId)) return true;
    const captainLifecycle = lifecycle.readOne(captainThreadId);
    if (captainLifecycle?.settledAt == null) return false;
    if (captainLifecycle.archivedThreadIds.includes(crewThreadId)) {
      ignoredCascadeIds.add(crewThreadId);
      return true;
    }
    return false;
  };

  const handleSettled = (event: PluginThreadEventPayloads["experimental_thread.settled"]): void => {
    if (!settingsStore.current().enabled) return;
    const threadId = event.thread.id;
    const timestamp = now();

    switch (event.outcome) {
      case "completed": {
        if (!activeCrewSet.has(threadId)) return;
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        const preview = event.lastAssistantText
          ? sanitizeCaptainText(event.lastAssistantText)
          : null;
        const inserted = enqueueAndWake({
          captainThreadId: member.captainThreadId,
          crewThreadId: threadId,
          crewEpoch: member.epoch,
          kind: "settled",
          suffix: `settled:${event.thread.updatedAt}:${shortCaptainHash(preview ?? "")}`,
          payload: {
            outcome: "completed",
            title: event.thread.title ?? null,
            output: preview,
          },
          occurredAt: timestamp,
        });
        if (inserted) onCaptainChanged();
        return;
      }
      case "failed": {
        if (!activeCrewSet.has(threadId)) return;
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        const safeError = event.error ? sanitizeCaptainText(event.error) : null;
        const inserted = enqueueAndWake({
          captainThreadId: member.captainThreadId,
          crewThreadId: threadId,
          crewEpoch: member.epoch,
          kind: "failed",
          suffix: `failed:${event.thread.updatedAt}:${shortCaptainHash(safeError ?? "")}`,
          payload: {
            outcome: "failed",
            title: event.thread.title ?? null,
            error: safeError,
          },
          occurredAt: timestamp,
        });
        if (inserted) onCaptainChanged();
        return;
      }
      case "cancelled": {
        // Explicit exhaustive branch: cancelled queued messages do not archive
        // crew or record a failure; only debug logging is emitted if needed.
        return;
      }
      case "archived": {
        const asCaptain = store.getCaptain(threadId);
        if (asCaptain !== undefined && asCaptain.state !== "demoted") {
          const captainLifecycle = lifecycle.readOne(threadId);
          if (captainLifecycle?.settledAt != null) {
            for (const cascadedId of captainLifecycle.archivedThreadIds) {
              ignoredCascadeIds.add(cascadedId);
            }
            return;
          }
          coalescer.cancel(threadId);
          store.pause(threadId, "archived", { now: timestamp });
          for (const member of store.listMembers(threadId, ["active"])) {
            if (member.origin === "adopted") {
              store.setMemberState(member.crewThreadId, "released", timestamp);
            }
          }
          syncActiveCrewSet();
          onCaptainChanged();
          return;
        }
        if (!activeCrewSet.has(threadId)) return;
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        if (
          member.origin === "spawned" &&
          isCascadeArchiveFromSettledCaptain(member.captainThreadId, threadId)
        ) {
          return;
        }
        store.setMemberState(threadId, "archived", timestamp);
        setCrewPendingCount(member.captainThreadId, threadId, 0);
        syncActiveCrewSet();
        enqueueAndWake({
          captainThreadId: member.captainThreadId,
          crewThreadId: threadId,
          crewEpoch: member.epoch,
          kind: "given_back",
          suffix: `archived:${timestamp}`,
          payload: {
            reason: "archived",
            title: event.thread.title ?? null,
          },
          occurredAt: timestamp,
        });
        onCaptainChanged();
        return;
      }
      case "deleted": {
        onThreadDeleted(threadId);
        return;
      }
      default: {
        const _exhaustive: never = event;
        void _exhaustive;
      }
    }
  };

  const refreshPendingCountForCrew = async (
    captainThreadId: string,
    crewThreadId: string,
  ): Promise<number> => {
    const listFn = bb.sdk.threads?.interactions?.list;
    if (typeof listFn !== "function") return 0;
    try {
      const interactions = await retryIdempotentSdkRead(() => listFn({ threadId: crewThreadId }));
      const pending = interactions.filter((item) => item.status === "pending").length;
      if (setCrewPendingCount(captainThreadId, crewThreadId, pending)) {
        onCaptainChanged();
      }
      return pending;
    } catch {
      return 0;
    }
  };

  const register = (): void => {
    if (registered) return;
    registered = true;
    syncActiveCrewSet();

    // Track 1: inline human messages on idle/active crew via message.dispatch.
    // Must stay O(1) on non-crew threads and ALWAYS return { action: "proceed" }.
    const hookRegister = (
      bb as unknown as {
        experimental_hooks?: {
          on?: (
            hook: "message.dispatch",
            handler: (context: {
              thread: { id: string; title?: string | null };
              initiator: "user" | "agent" | "system" | "mixed";
              senderThreadId: string | "mixed" | null;
              queuedMessages: readonly unknown[];
              input: { text: string };
            }) => MessageDispatchHookDecision,
          ) => void;
        };
      }
    ).experimental_hooks?.on;

    if (typeof hookRegister === "function") {
      hookRegister("message.dispatch", (context) => {
        try {
          if (!settingsStore.current().enabled || !activeCrewSet.has(context.thread.id)) {
            return { action: "proceed" };
          }
          if (
            context.queuedMessages.length !== 0 ||
            context.initiator !== "user" ||
            context.senderThreadId !== null
          ) {
            return { action: "proceed" };
          }
          const text = context.input.text.trim();
          if (text.length === 0) return { action: "proceed" };
          const member = store.getMember(context.thread.id);
          if (member === undefined || member.state !== "active") {
            return { action: "proceed" };
          }
          const timestamp = now();
          const bucket = Math.floor(timestamp / 1_000);
          enqueueAndWake({
            captainThreadId: member.captainThreadId,
            crewThreadId: member.crewThreadId,
            crewEpoch: member.epoch,
            kind: "user_said",
            suffix: `user_said:inline:${bucket}:${shortCaptainHash(text)}`,
            payload: {
              source: "inline",
              title: context.thread.title ?? null,
              text: sanitizeCaptainText(text),
            },
            occurredAt: timestamp,
          });
        } catch (error) {
          bb.log?.warn?.(`captain message.dispatch observer failed: ${String(error)}`);
        }
        return { action: "proceed" };
      });
    }

    // Track 2: queued / Send-now human messages after their waits clear.
    bb.events.on("message.dispatched", ({ entry }) => {
      if (!settingsStore.current().enabled || !activeCrewSet.has(entry.threadId)) return;
      if (entry.initiator !== "user" || entry.senderThreadId !== null) return;
      const text = extractQueuedText(entry);
      if (text.length === 0) return;
      const member = store.getMember(entry.threadId);
      if (member === undefined || member.state !== "active") return;
      enqueueAndWake({
        captainThreadId: member.captainThreadId,
        crewThreadId: member.crewThreadId,
        crewEpoch: member.epoch,
        kind: "user_said",
        suffix: `user_said:${entry.id}`,
        payload: {
          source: "queued",
          queuedMessageId: entry.id,
          text: sanitizeCaptainText(text),
        },
        occurredAt: now(),
      });
    });

    bb.events.on("experimental_thread.settled", handleSettled);

    // `turn.failed` only increments retry_count and checks circuit breaker;
    // `experimental_thread.settled(failed)` owns the single inbox `failed` row.
    bb.events.on("turn.failed", (event) => {
      const settings = settingsStore.current();
      if (!settings.enabled || !activeCrewSet.has(event.threadId)) return;
      const member = store.getMember(event.threadId);
      if (member === undefined || member.state !== "active") return;
      const timestamp = now();
      store.incrementRetryCount(event.threadId, timestamp);
      const captain = store.getCaptain(member.captainThreadId);
      if (captain !== undefined && captain.state === "active") {
        const breaker = evaluateCircuitBreaker({ store, captain, settings, now: timestamp });
        if (!breaker.allowed) {
          coalescer.cancel(captain.threadId);
          store.appendWakeLog({
            captainThreadId: captain.threadId,
            batchSize: 0,
            triggeredAt: timestamp,
            outcome: "tripped_breaker",
            detail: `turn.failed breaker (${breaker.wakeCount}/${settings.breakerMaxWakes})`,
          });
          onCaptainChanged();
        }
      }
    });

    bb.events.on("interaction.pending", ({ thread, interaction }) => {
      if (!settingsStore.current().enabled || !activeCrewSet.has(thread.id)) return;
      const member = store.getMember(thread.id);
      if (member === undefined || member.state !== "active") return;

      const currentCount = pendingByCaptainCrew.get(member.captainThreadId)?.get(thread.id) ?? 0;
      setCrewPendingCount(member.captainThreadId, thread.id, currentCount + 1);

      const captainLifecycle = lifecycle.readOne(member.captainThreadId);
      const settledAt = captainLifecycle?.settledAt ?? null;
      const occurredAt = interaction.createdAt || now();
      const shouldWake = settledAt === null || occurredAt > settledAt;

      enqueueAndWake({
        captainThreadId: member.captainThreadId,
        crewThreadId: thread.id,
        crewEpoch: member.epoch,
        kind: "needs_you",
        suffix: `needs_you:${interaction.id}`,
        payload: {
          interactionId: interaction.id,
          title: thread.title ?? null,
          summary: sanitizeCaptainText(summarizeInteraction(interaction)),
        },
        occurredAt,
        wake: shouldWake,
      });
      onCaptainChanged();
    });

    bb.events.on("thread.active", ({ thread }) => {
      if (!settingsStore.current().enabled || !activeCrewSet.has(thread.id)) return;
      const member = store.getMember(thread.id);
      if (member === undefined || member.state !== "active") return;
      void refreshPendingCountForCrew(member.captainThreadId, thread.id);
    });
  };

  const reconcileOnStartup = async (signal?: AbortSignal): Promise<void> => {
    if (!settingsStore.current().enabled) return;
    syncActiveCrewSet();
    const activeMembers = store.listMembers(undefined, ["active"]);
    if (activeMembers.length === 0) return;

    const listFn = bb.sdk.threads?.list;
    if (typeof listFn !== "function") return;

    const crewIds = activeMembers.map((member) => member.crewThreadId);
    const seen = new Map<string, { archivedAt: number | null; deletedAt: number | null; hasPendingInteraction?: boolean }>();

    for (let start = 0; start < crewIds.length; start += 200) {
      if (signal?.aborted) return;
      const chunk = crewIds.slice(start, start + 200);
      try {
        const rows = await retryIdempotentSdkRead(
          () => listFn({ threadIds: chunk, limit: 200, signal }),
          { disposeSignal: signal },
        );
        for (const row of rows) {
          seen.set(row.id, {
            archivedAt: row.archivedAt ?? null,
            deletedAt: row.deletedAt ?? null,
            hasPendingInteraction: Boolean(row.hasPendingInteraction),
          });
        }
      } catch (error) {
        bb.log?.warn?.(`captain startup reconcile failed for chunk: ${String(error)}`);
      }
    }

    const timestamp = now();
    let changed = false;
    for (const member of activeMembers) {
      const live = seen.get(member.crewThreadId);
      if (live === undefined) continue;
      if (live.deletedAt !== null) {
        store.setMemberState(member.crewThreadId, "released", timestamp);
        store.dropUndeliveredForCrew(member.crewThreadId);
        changed = true;
        continue;
      }
      if (
        live.archivedAt !== null &&
        !(
          member.origin === "spawned" &&
          isCascadeArchiveFromSettledCaptain(member.captainThreadId, member.crewThreadId)
        )
      ) {
        store.setMemberState(member.crewThreadId, "archived", timestamp);
        changed = true;
        continue;
      }
      if (live.hasPendingInteraction) {
        await refreshPendingCountForCrew(member.captainThreadId, member.crewThreadId);
      }
    }
    if (changed) {
      syncActiveCrewSet();
      onCaptainChanged();
    }
  };

  return {
    register,
    syncActiveCrewSet,
    getPendingCounts,
    refreshPendingCountForCrew,
    reconcileOnStartup,
  };
}
