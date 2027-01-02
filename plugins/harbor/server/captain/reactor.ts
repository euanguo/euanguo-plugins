/**
 * Event & hook reactor for Harbor Captain:
 * - Two-phase `user_said` capture: `message.dispatch` hook stages inline human
 *   text in bounded memory (O(1) fast-path, `try/catch` ALWAYS returning
 *   `{ action: "proceed" }`); `message.queued` discards staged inline text when
 *   core queues it; `thread.active` commits staged inline text with a monotonic
 *   sequence key; `message.dispatched` commits queued human text by `entry.id`.
 * - Exhaustive 5-branch `experimental_thread.settled` handling with dynamic
 *   settled-captain / `isSettling` cascade suppression (no permanent blacklist).
 * - `turn.failed` increments `retry_count` & evaluates breaker without double-
 *   recording inbox `failed`.
 * - `interaction.pending` deduplicates `pendingCounts` by `interactionId` Set
 *   and wakes settled captains when `createdAt > settledAt`.
 * - `reconcileOnStartup` queries active crew & captains in 200-item chunks with
 *   `includeHidden: true`, releasing ONLY omitted IDs from succeeded chunks.
 */

import type {
  BbPluginApi,
  PluginThreadEventPayloads,
} from "@get-bb/plugin-sdk";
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

type PendingInteraction = PluginThreadEventPayloads["interaction.pending"]["interaction"];
type ThreadQueuedMessage = PluginThreadEventPayloads["message.dispatched"]["entry"];

interface StagedInlineMessage {
  readonly seq: number;
  readonly text: string;
  readonly title: string | null;
  readonly occurredAt: number;
}

const MAX_STAGED_PER_CREW = 20;
const MAX_STAGED_CREWS = 500;
const STAGED_TTL_MS = 60_000;

export interface CaptainReactorLifecyclePort {
  readOne(threadId: string): StoredLifecycleRow | undefined;
  isSettling?(threadId: string): boolean;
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
    return subject.kind === "command"
      ? `approval:command ${subject.command}${reason}`
      : `approval:${subject.kind}${reason}`;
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
  const pendingByCaptainCrew = new Map<string, Map<string, Set<string>>>();
  const stagedInlineByCrew = new Map<string, StagedInlineMessage[]>();
  let inlineSeq = 0;
  let registered = false;

  const syncActiveCrewSet = (): void => {
    activeCrewSet.clear();
    const liveIds = new Set(store.listActiveCrewIds());
    for (const id of liveIds) activeCrewSet.add(id);

    for (const [captainId, crewMap] of pendingByCaptainCrew) {
      for (const crewId of crewMap.keys()) {
        if (!liveIds.has(crewId)) crewMap.delete(crewId);
      }
      if (crewMap.size === 0) pendingByCaptainCrew.delete(captainId);
    }
    for (const crewId of stagedInlineByCrew.keys()) {
      if (!liveIds.has(crewId)) stagedInlineByCrew.delete(crewId);
    }
  };

  const replaceCrewPendingIds = (
    captainThreadId: string,
    crewThreadId: string,
    ids: Iterable<string>,
  ): boolean => {
    const next = new Set(ids);
    const crewMap = pendingByCaptainCrew.get(captainThreadId);
    const prev = crewMap?.get(crewThreadId);
    const unchanged =
      (prev === undefined && next.size === 0) ||
      (prev !== undefined && prev.size === next.size && [...next].every((id) => prev.has(id)));
    if (unchanged) return false;

    if (next.size === 0) {
      crewMap?.delete(crewThreadId);
      if (crewMap !== undefined && crewMap.size === 0) pendingByCaptainCrew.delete(captainThreadId);
    } else {
      const target = crewMap ?? new Map<string, Set<string>>();
      if (crewMap === undefined) pendingByCaptainCrew.set(captainThreadId, target);
      target.set(crewThreadId, next);
    }
    return true;
  };

  const addCrewPendingId = (
    captainThreadId: string,
    crewThreadId: string,
    interactionId: string,
  ): boolean => {
    let crewMap = pendingByCaptainCrew.get(captainThreadId);
    if (crewMap === undefined) {
      crewMap = new Map<string, Set<string>>();
      pendingByCaptainCrew.set(captainThreadId, crewMap);
    }
    let set = crewMap.get(crewThreadId);
    if (set === undefined) {
      set = new Set<string>();
      crewMap.set(crewThreadId, set);
    }
    const before = set.size;
    set.add(interactionId);
    return set.size !== before;
  };

  const getPendingCounts = (): Record<string, number> => {
    const totals: Record<string, number> = {};
    for (const [captainId, crewMap] of pendingByCaptainCrew) {
      let sum = 0;
      for (const ids of crewMap.values()) sum += ids.size;
      if (sum > 0) totals[captainId] = sum;
    }
    return totals;
  };

  const stageInlineUserMessage = (
    crewThreadId: string,
    text: string,
    title: string | null,
  ): void => {
    if (!stagedInlineByCrew.has(crewThreadId) && stagedInlineByCrew.size >= MAX_STAGED_CREWS) {
      const oldestKey = stagedInlineByCrew.keys().next().value;
      if (oldestKey !== undefined) stagedInlineByCrew.delete(oldestKey);
    }
    let queue = stagedInlineByCrew.get(crewThreadId);
    if (queue === undefined) {
      queue = [];
      stagedInlineByCrew.set(crewThreadId, queue);
    }
    inlineSeq += 1;
    queue.push({ seq: inlineSeq, text: sanitizeCaptainText(text), title, occurredAt: now() });
    if (queue.length > MAX_STAGED_PER_CREW) queue.shift();
  };

  const discardStagedInlineMessage = (crewThreadId: string, text: string): void => {
    const queue = stagedInlineByCrew.get(crewThreadId);
    if (queue === undefined || queue.length === 0) return;
    const sanitized = sanitizeCaptainText(text);
    const matchIndex = queue.findIndex((entry) => entry.text === sanitized);
    if (matchIndex >= 0) queue.splice(matchIndex, 1);
    else queue.shift();
    if (queue.length === 0) stagedInlineByCrew.delete(crewThreadId);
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
    const result = store.enqueueInbox({
      captainThreadId: params.captainThreadId,
      crewThreadId: params.crewThreadId,
      crewEpoch: params.crewEpoch,
      kind: params.kind,
      dedupeKey: captainDedupeKey(
        params.captainThreadId,
        params.crewThreadId,
        params.crewEpoch,
        params.suffix,
      ),
      payloadJson: JSON.stringify(params.payload),
      occurredAt: params.occurredAt,
    });
    if (result.inserted && params.wake !== false) {
      coalescer.schedule(params.captainThreadId, [params.kind]);
    }
    return result.inserted;
  };

  const flushStagedInlineMessages = (crewThreadId: string): void => {
    const queue = stagedInlineByCrew.get(crewThreadId);
    if (queue === undefined || queue.length === 0) return;
    stagedInlineByCrew.delete(crewThreadId);
    const member = store.getMember(crewThreadId);
    if (member === undefined || member.state !== "active") return;
    const cutoff = now() - STAGED_TTL_MS;
    let changed = false;
    for (const entry of queue) {
      if (entry.occurredAt < cutoff) continue;
      if (
        enqueueAndWake({
          captainThreadId: member.captainThreadId,
          crewThreadId: member.crewThreadId,
          crewEpoch: member.epoch,
          kind: "user_said",
          suffix: `user_said:inline:${entry.seq}`,
          payload: { source: "inline", title: entry.title, text: entry.text },
          occurredAt: entry.occurredAt,
        })
      ) {
        changed = true;
      }
    }
    if (changed) onCaptainChanged();
  };

  const isCascadeArchiveFromSettledCaptain = (
    captainThreadId: string,
    crewThreadId: string,
  ): boolean => {
    if (lifecycle.isSettling?.(captainThreadId) === true) return true;
    const captainLifecycle = lifecycle.readOne(captainThreadId);
    if (captainLifecycle?.settledAt == null) return false;
    return captainLifecycle.archivedThreadIds.includes(crewThreadId);
  };

  const refreshPendingIfTracked = (captainThreadId: string, crewThreadId: string): void => {
    if (!pendingByCaptainCrew.get(captainThreadId)?.has(crewThreadId)) return;
    void refreshPendingCountForCrew(captainThreadId, crewThreadId);
  };

  const handleSettled = (event: PluginThreadEventPayloads["experimental_thread.settled"]): void => {
    if (!settingsStore.current().enabled) return;
    const threadId = event.thread.id;
    const timestamp = now();

    switch (event.outcome) {
      case "completed": {
        if (!activeCrewSet.has(threadId)) return;
        stagedInlineByCrew.delete(threadId);
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        refreshPendingIfTracked(member.captainThreadId, threadId);
        const preview = event.lastAssistantText ? sanitizeCaptainText(event.lastAssistantText) : null;
        if (
          enqueueAndWake({
            captainThreadId: member.captainThreadId,
            crewThreadId: threadId,
            crewEpoch: member.epoch,
            kind: "settled",
            suffix: `settled:${event.thread.updatedAt}:${shortCaptainHash(preview ?? "")}`,
            payload: { outcome: "completed", title: event.thread.title ?? null, output: preview },
            occurredAt: timestamp,
          })
        ) {
          onCaptainChanged();
        }
        return;
      }
      case "failed": {
        if (!activeCrewSet.has(threadId)) return;
        stagedInlineByCrew.delete(threadId);
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        refreshPendingIfTracked(member.captainThreadId, threadId);
        const safeError = event.error ? sanitizeCaptainText(event.error) : null;
        if (
          enqueueAndWake({
            captainThreadId: member.captainThreadId,
            crewThreadId: threadId,
            crewEpoch: member.epoch,
            kind: "failed",
            suffix: `failed:${event.thread.updatedAt}:${shortCaptainHash(safeError ?? "")}`,
            payload: { outcome: "failed", title: event.thread.title ?? null, error: safeError },
            occurredAt: timestamp,
          })
        ) {
          onCaptainChanged();
        }
        return;
      }
      case "cancelled": {
        if (!activeCrewSet.has(threadId)) return;
        stagedInlineByCrew.delete(threadId);
        const member = store.getMember(threadId);
        if (member === undefined || member.state !== "active") return;
        refreshPendingIfTracked(member.captainThreadId, threadId);
        return;
      }
      case "archived": {
        const asCaptain = store.getCaptain(threadId);
        if (asCaptain !== undefined && asCaptain.state !== "demoted") {
          if (
            lifecycle.isSettling?.(threadId) === true ||
            lifecycle.readOne(threadId)?.settledAt != null
          ) {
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
        replaceCrewPendingIds(member.captainThreadId, threadId, []);
        stagedInlineByCrew.delete(threadId);
        syncActiveCrewSet();
        enqueueAndWake({
          captainThreadId: member.captainThreadId,
          crewThreadId: threadId,
          crewEpoch: member.epoch,
          kind: "given_back",
          suffix: `archived:${timestamp}`,
          payload: { reason: "archived", title: event.thread.title ?? null },
          occurredAt: timestamp,
        });
        onCaptainChanged();
        return;
      }
      case "deleted": {
        stagedInlineByCrew.delete(threadId);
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
      const pendingIds = interactions
        .filter((item) => item.status === "pending")
        .map((item) => item.id);
      if (replaceCrewPendingIds(captainThreadId, crewThreadId, pendingIds)) {
        onCaptainChanged();
      }
      return pendingIds.length;
    } catch {
      return 0;
    }
  };

  const register = (): void => {
    if (registered) return;
    registered = true;
    syncActiveCrewSet();

    // Track 1 (stage): inline human messages on active crew via message.dispatch.
    // Always O(1) for non-crew and always returns `{ action: "proceed" }`.
    bb.experimental_hooks?.on?.("message.dispatch", (context) => {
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
        stageInlineUserMessage(context.thread.id, text, context.thread.title ?? null);
      } catch (error) {
        bb.log?.warn?.(`captain message.dispatch observer failed: ${String(error)}`);
      }
      return { action: "proceed" };
    });

    // Core queued the human message: discard staged inline entry so only
    // `message.dispatched` records it once waits clear.
    bb.events.on("message.queued", ({ entry }) => {
      if (!settingsStore.current().enabled || !activeCrewSet.has(entry.threadId)) return;
      if (entry.initiator !== "user" || entry.senderThreadId !== null) return;
      const text = extractQueuedText(entry);
      if (text.length > 0) discardStagedInlineMessage(entry.threadId, text);
    });

    // Track 2 (commit): queued / Send-now human messages after waits clear.
    bb.events.on("message.dispatched", ({ entry }) => {
      if (!settingsStore.current().enabled || !activeCrewSet.has(entry.threadId)) return;
      if (entry.initiator !== "user" || entry.senderThreadId !== null) return;
      const text = extractQueuedText(entry);
      if (text.length === 0) return;
      discardStagedInlineMessage(entry.threadId, text);
      const member = store.getMember(entry.threadId);
      if (member === undefined || member.state !== "active") return;
      enqueueAndWake({
        captainThreadId: member.captainThreadId,
        crewThreadId: member.crewThreadId,
        crewEpoch: member.epoch,
        kind: "user_said",
        suffix: `user_said:${entry.id}`,
        payload: { source: "queued", queuedMessageId: entry.id, text: sanitizeCaptainText(text) },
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

      addCrewPendingId(member.captainThreadId, thread.id, interaction.id);
      const settledAt = lifecycle.readOne(member.captainThreadId)?.settledAt ?? null;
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
      flushStagedInlineMessages(thread.id);
      const member = store.getMember(thread.id);
      if (member === undefined || member.state !== "active") return;
      void refreshPendingCountForCrew(member.captainThreadId, thread.id);
    });
  };

  const reconcileOnStartup = async (signal?: AbortSignal): Promise<void> => {
    if (!settingsStore.current().enabled) return;
    syncActiveCrewSet();
    const activeMembers = store.listMembers(undefined, ["active"]);
    const liveCaptains = store.listCaptains(["active", "paused"]);
    if (activeMembers.length === 0 && liveCaptains.length === 0) return;

    const listFn = bb.sdk.threads?.list;
    if (typeof listFn !== "function") return;

    const allIds = [
      ...new Set([
        ...activeMembers.map((member) => member.crewThreadId),
        ...liveCaptains.map((captain) => captain.threadId),
      ]),
    ];
    const checkedIds = new Set<string>();
    const seen = new Map<
      string,
      { archivedAt: number | null; deletedAt: number | null; hasPendingInteraction?: boolean }
    >();

    for (let start = 0; start < allIds.length; start += 200) {
      if (signal?.aborted) return;
      const chunk = allIds.slice(start, start + 200);
      try {
        // Omitting `archived` returns both active and archived rows; deleted/unknown IDs are omitted by SDK.
        const rows = await retryIdempotentSdkRead(
          () => listFn({ threadIds: chunk, includeHidden: true, limit: 200, signal }),
          { disposeSignal: signal },
        );
        for (const id of chunk) checkedIds.add(id);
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

    for (const captain of liveCaptains) {
      if (!checkedIds.has(captain.threadId)) continue;
      const live = seen.get(captain.threadId);
      if (live === undefined || live.deletedAt !== null) {
        onThreadDeleted(captain.threadId);
        changed = true;
      }
    }

    for (const member of store.listMembers(undefined, ["active"])) {
      if (!checkedIds.has(member.crewThreadId)) continue;
      const live = seen.get(member.crewThreadId);
      if (live === undefined || live.deletedAt !== null) {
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
