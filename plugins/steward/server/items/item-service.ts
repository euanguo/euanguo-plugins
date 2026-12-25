import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import {
  formatDecisionSummary,
  hasUnresolvedDecisions,
  isItemClosed,
  normalizeDecisions,
  parseAskSubmission,
  validateAndApplyDecisionAnswers,
} from "../../lib/domain/items.ts";
import {
  parseStrictHttpUrl,
  STEWARD_ASK_TIMEOUT_MS,
  STEWARD_REALTIME_CHANNEL,
  type StewardItemAnswerInput,
  type StewardItemAskPayload,
  type StewardItemDecisionInput,
  type StewardItemEventRecord,
  type StewardItemLink,
  type StewardItemRecord,
  type StewardItemState,
  type StewardRecord,
  type StewardScheduleKind,
  type StewardScheduleRecord,
} from "../../lib/domain/types.ts";
import {
  stewardHomeTag,
  stewardItemsTag,
  stewardSchedulesTag,
  stewardTag,
} from "../contract.ts";
import type { StewardStore } from "../db.ts";
import { computeNextCronRunAt } from "../schedules/cron.ts";
import { stewardConflict, stewardInvalid, stewardNotFound } from "../rpc-errors.ts";
import type { StewardHomeService } from "../steward-home/steward-home.ts";

export interface StewardItemWakeTarget {
  readonly ensureHomeChat: (steward: StewardRecord) => { readonly id: string };
  readonly sendChatMessage: (args: {
    readonly stewardId: string;
    readonly chatId: string;
    readonly text: string;
    readonly askedBy?: string | null;
  }) => Promise<unknown>;
}

export interface StewardItemServiceDeps {
  readonly store: StewardStore;
  readonly homeService: Pick<StewardHomeService, "appendClosedItemJournal">;
  readonly ui?: Pick<BbPluginApi["ui"], "requestInput">;
  readonly sessionService?: StewardItemWakeTarget;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly warn?: (message: string) => void;
  readonly disposeSignal?: AbortSignal;
  readonly now?: () => number;
}

const MAX_REQUEST_INPUT_TITLE_CHARS = 160;
const MAX_PRESENTATION_LABEL_CHARS = 80;

function truncateLabel(value: string, maxChars: number): string {
  const cleaned = value.replace(/[\r\n]+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 3))}...`;
}

interface PendingAskHandle {
  readonly stewardId: string;
  readonly threadId: string;
  readonly abortController: AbortController;
  settledByRpc?: {
    readonly item: StewardItemRecord;
    readonly summary: string;
  };
  settledByReassign?: {
    readonly targetStewardSlug: string;
  };
  settledByOwnerUpdate?: {
    readonly nextState: StewardItemState;
  };
  settledByLifecycle?: "deleted" | "runtime-switch" | "archived";
}

export interface AskOwnerResult {
  readonly item: StewardItemRecord;
  readonly outcome: "answered" | "reassigned" | "cancelled" | "interrupted" | "disposed";
  readonly source: "composer" | "rpc" | "reassign" | "owner-update" | "cancel" | "system" | "dispose";
  readonly summary: string;
}

export type ReassignTarget =
  | { readonly kind: "owner" }
  | { readonly kind: "steward"; readonly targetStewardId: string };

export function createStewardItemService(deps: StewardItemServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const pendingAsks = new Map<string, PendingAskHandle>();

  const onDispose = () => {
    for (const handle of pendingAsks.values()) {
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(new Error("plugin-disposed"));
      }
    }
  };
  deps.disposeSignal?.addEventListener("abort", onDispose, { once: true });

  const notifyItemsChanged = (
    stewardId: string,
    includeHome = false,
    channelIds?: readonly (string | null | undefined)[],
  ) => {
    const tags = new Set<string>([
      "stewards:list",
      "steward:inbox",
      "console:overview",
      stewardTag(stewardId),
      stewardItemsTag(stewardId),
    ]);
    if (includeHome) tags.add(stewardHomeTag(stewardId));
    const uniqueChannelIds = [
      ...new Set(
        (channelIds ?? []).filter(
          (channelId): channelId is string =>
            typeof channelId === "string" && channelId.length > 0,
        ),
      ),
    ];
    for (const channelId of uniqueChannelIds) {
      tags.add(`channel:${channelId}`);
    }
    deps.invalidate?.([...tags]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, {
      stewardId,
      scopes: includeHome ? ["stewards", "items", "home"] : ["stewards", "items"],
    });
    for (const channelId of uniqueChannelIds) {
      deps.publish?.(`channel:${channelId}`, { channelId, scope: "items" });
    }
  };

  const notifySchedulesChanged = (stewardId: string) => {
    deps.invalidate?.([
      stewardTag(stewardId),
      stewardSchedulesTag(stewardId),
      "steward:schedules:all",
      "console:overview",
    ]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, {
      stewardId,
      scopes: ["schedules"],
    });
  };

  const requireSteward = (stewardId: string): StewardRecord => {
    const steward = deps.store.getSteward(stewardId);
    if (!steward) throw stewardNotFound(`Steward "${stewardId}" not found.`);
    return steward;
  };

  const requireItem = (uid: string): StewardItemRecord => {
    const item = deps.store.getItem(uid);
    if (!item) throw stewardNotFound(`Work item "${uid}" not found.`);
    return item;
  };

  const throwCasFailure: (
    uid: string,
    expectedVersion: number | undefined,
    status: "not_found" | "conflict",
    currentVersion?: number,
  ) => never = (uid, expectedVersion, status, currentVersion) => {
    if (status === "not_found") {
      throw stewardNotFound(`Work item "${uid}" not found.`);
    }
    throw stewardConflict(
      `Work item "${uid}" version conflict (expected ${expectedVersion}, current ${currentVersion ?? "unknown"}). Reload and retry.`,
    );
  };

  const maybeAppendClosedJournal = async (
    steward: StewardRecord,
    item: StewardItemRecord,
  ): Promise<boolean> => {
    try {
      await deps.homeService.appendClosedItemJournal({ steward, item });
      return true;
    } catch (error) {
      deps.warn?.(
        `[steward] Failed to append closed-item journal for ${item.uid}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  };

  const wakeStewardChatBestEffort = async (
    steward: StewardRecord,
    preferredChatId: string | null,
    text: string,
    askedBy: string,
    label: string,
  ): Promise<boolean> => {
    if (!deps.sessionService || steward.paused) return false;
    const preferred = preferredChatId ? deps.store.getChat(preferredChatId) : null;
    const targetChat =
      preferred &&
      preferred.stewardId === steward.id &&
      preferred.status !== "archived" &&
      (preferred.kind !== "worker" || Boolean(preferred.threadId))
        ? preferred
        : deps.sessionService.ensureHomeChat(steward);
    try {
      await deps.sessionService.sendChatMessage({
        stewardId: steward.id,
        chatId: targetChat.id,
        text,
        askedBy,
      });
      return true;
    } catch (error) {
      deps.warn?.(
        `[steward] ${label} failed to wake steward ${steward.slug}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  };

  const listItems = (
    stewardId: string,
    options?: {
      readonly state?: StewardItemState;
      readonly query?: string;
      readonly channelId?: string;
      readonly limit?: number;
    },
  ): StewardItemRecord[] => {
    requireSteward(stewardId);
    return deps.store.listItems(stewardId, options);
  };

  const getItem = (
    uid: string,
  ): { readonly item: StewardItemRecord; readonly events: StewardItemEventRecord[] } => {
    const item = requireItem(uid);
    return { item, events: deps.store.listItemEvents(uid) };
  };

  const createItem = async (args: {
    readonly stewardId: string;
    readonly title: string;
    readonly description?: string;
    readonly state?: StewardItemState;
    readonly statusNote?: string;
    readonly waitReason?: string | null;
    readonly waitTarget?: Record<string, unknown> | null;
    readonly decisions?: readonly StewardItemDecisionInput[];
    readonly assigneeKind?: "owner" | "steward";
    readonly originChatId?: string | null;
    readonly channelId?: string | null;
    readonly links?: readonly StewardItemLink[];
    readonly askedBy?: string | null;
    readonly actor?: string;
  }): Promise<StewardItemRecord> => {
    const steward = requireSteward(args.stewardId);
    const state = args.state ?? "planned";
    const closedAt = isItemClosed(state) ? now() : null;
    const decisions = args.decisions ? normalizeDecisions(args.decisions) : [];
    const item = deps.store.insertItem({
      stewardId: steward.id,
      title: args.title.trim(),
      description: args.description ?? "",
      state,
      statusNote: args.statusNote ?? "",
      waitReason: args.waitReason ?? null,
      waitTarget: args.waitTarget ?? null,
      decisions,
      assigneeKind: args.assigneeKind ?? (state === "needs_you" ? "owner" : "steward"),
      assigneeStewardId:
        (args.assigneeKind ?? (state === "needs_you" ? "owner" : "steward")) === "steward"
          ? steward.id
          : null,
      originChatId: args.originChatId ?? null,
      channelId: args.channelId ?? null,
      links: args.links ?? [],
      askedBy: args.askedBy ?? null,
      closedAt,
    });
    deps.store.appendItemEvent({
      itemUid: item.uid,
      stewardId: steward.id,
      kind: "created",
      actor: args.actor ?? "owner",
      body: item.title,
      meta: { state: item.state },
    });

    let journaled = false;
    if (isItemClosed(state)) {
      journaled = await maybeAppendClosedJournal(steward, item);
    }
    notifyItemsChanged(steward.id, journaled, [item.channelId]);
    return item;
  };

  const updateItem = async (args: {
    readonly uid: string;
    readonly expectedVersion?: number;
    readonly title?: string;
    readonly description?: string;
    readonly state?: StewardItemState;
    readonly statusNote?: string;
    readonly waitReason?: string | null;
    readonly waitTarget?: Record<string, unknown> | null;
    readonly assigneeKind?: "owner" | "steward";
    readonly assigneeStewardId?: string | null;
    readonly channelId?: string | null;
    readonly appendLinks?: readonly StewardItemLink[];
    readonly links?: readonly StewardItemLink[];
    readonly actor?: string;
  }): Promise<StewardItemRecord> => {
    const current = requireItem(args.uid);
    const steward = requireSteward(current.stewardId);
    const nextState = args.state ?? current.state;
    const stateChanged = nextState !== current.state;
    const wasClosed = isItemClosed(current.state);
    const willBeClosed = isItemClosed(nextState);
    const nextClosedAt = willBeClosed ? current.closedAt ?? now() : null;
    const nextSnoozedUntil =
      stateChanged && nextState === "needs_you" ? null : current.snoozedUntil;

    let mergedLinks = args.links ?? current.links;
    if (args.appendLinks && args.appendLinks.length > 0) {
      const seen = new Set(mergedLinks.map((link) => `${link.kind}:${link.target}`));
      const combined = [...mergedLinks];
      for (const link of args.appendLinks) {
        const key = `${link.kind}:${link.target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push(link);
      }
      mergedLinks = combined;
    }

    const wasNeedsYou = current.state === "needs_you";
    const exitingNeedsYou = wasNeedsYou && (nextState !== "needs_you" || willBeClosed);
    const liveAsk = exitingNeedsYou ? pendingAsks.get(args.uid) : undefined;

    const updatedResult = deps.store.updateItemCas(args.uid, args.expectedVersion, {
      ...(args.title !== undefined ? { title: args.title.trim() } : {}),
      ...(args.description !== undefined ? { description: args.description } : {}),
      state: nextState,
      ...(args.statusNote !== undefined ? { statusNote: args.statusNote } : {}),
      ...(args.waitReason !== undefined ? { waitReason: args.waitReason } : {}),
      ...(args.waitTarget !== undefined ? { waitTarget: args.waitTarget } : {}),
      ...(args.assigneeKind !== undefined ? { assigneeKind: args.assigneeKind } : {}),
      ...(args.assigneeStewardId !== undefined
        ? { assigneeStewardId: args.assigneeStewardId }
        : {}),
      ...(exitingNeedsYou ? { pendingInteractionId: null } : {}),
      ...(args.channelId !== undefined ? { channelId: args.channelId } : {}),
      links: mergedLinks,
      snoozedUntil: nextSnoozedUntil,
      closedAt: nextClosedAt,
    });
    if (updatedResult.status !== "updated") {
      throwCasFailure(
        args.uid,
        args.expectedVersion,
        updatedResult.status,
        updatedResult.status === "conflict" ? updatedResult.current.version : undefined,
      );
    }
    if (liveAsk) {
      liveAsk.settledByOwnerUpdate = { nextState };
      if (!liveAsk.abortController.signal.aborted) {
        liveAsk.abortController.abort(new Error("owner_updated_item"));
      }
    }
    const updated = updatedResult.item;
    const actor = args.actor ?? "owner";

    if (stateChanged) {
      deps.store.appendItemEvent({
        itemUid: updated.uid,
        stewardId: steward.id,
        kind: "state_changed",
        actor,
        body: `${current.state} -> ${nextState}${args.statusNote ? `: ${args.statusNote}` : ""}`,
        meta: { from: current.state, to: nextState },
      });
    } else if (args.appendLinks && args.appendLinks.length > 0) {
      deps.store.appendItemEvent({
        itemUid: updated.uid,
        stewardId: steward.id,
        kind: "linked",
        actor,
        body: args.appendLinks.map((link) => `${link.kind}:${link.label || link.target}`).join(", "),
      });
    } else if (args.statusNote !== undefined && args.statusNote !== current.statusNote) {
      deps.store.appendItemEvent({
        itemUid: updated.uid,
        stewardId: steward.id,
        kind: "comment",
        actor,
        body: args.statusNote,
      });
    }

    let journaled = false;
    if (!wasClosed && willBeClosed) {
      journaled = await maybeAppendClosedJournal(steward, updated);
    }
    notifyItemsChanged(steward.id, journaled, [current.channelId, updated.channelId]);
    return updated;
  };

  const commentOnItem = (args: {
    readonly uid: string;
    readonly body: string;
    readonly actor?: string;
  }): { readonly item: StewardItemRecord; readonly event: StewardItemEventRecord } => {
    const current = requireItem(args.uid);
    const body = args.body.trim();
    if (!body) throw stewardInvalid("Comment body cannot be empty.");
    const event = deps.store.appendItemEvent({
      itemUid: current.uid,
      stewardId: current.stewardId,
      kind: "comment",
      actor: args.actor ?? "owner",
      body,
    });
    const touched = deps.store.updateItemCas(current.uid, undefined, {});
    const item = touched.status === "updated" ? touched.item : current;
    notifyItemsChanged(item.stewardId, false, [item.channelId]);
    return { item, event };
  };

  const snoozeItem = (args: {
    readonly uid: string;
    readonly expectedVersion?: number;
    readonly snoozedUntil: number | null;
    readonly actor?: string;
  }): StewardItemRecord => {
    const current = requireItem(args.uid);
    if (isItemClosed(current.state)) {
      throw stewardInvalid(`Cannot snooze closed item "${current.uid}" (${current.state}).`);
    }
    const result = deps.store.updateItemCas(args.uid, args.expectedVersion, {
      snoozedUntil: args.snoozedUntil,
    });
    if (result.status !== "updated") {
      throwCasFailure(
        args.uid,
        args.expectedVersion,
        result.status,
        result.status === "conflict" ? result.current.version : undefined,
      );
    }
    const updated = result.item;
    deps.store.appendItemEvent({
      itemUid: updated.uid,
      stewardId: updated.stewardId,
      kind: "snoozed",
      actor: args.actor ?? "owner",
      body:
        args.snoozedUntil === null
          ? "unsnoozed"
          : `snoozed until ${new Date(args.snoozedUntil).toISOString()}`,
      meta: { snoozedUntil: args.snoozedUntil },
    });
    notifyItemsChanged(updated.stewardId, false, [updated.channelId]);
    return updated;
  };

  const commitAnswersInternal = (args: {
    readonly uid: string;
    readonly expectedVersion?: number;
    readonly answers: readonly StewardItemAnswerInput[];
    readonly comment?: string;
    readonly actor: string;
  }): {
    readonly item: StewardItemRecord;
    readonly summary: string;
    readonly alreadyResolved: boolean;
  } => {
    const current = requireItem(args.uid);
    if (args.expectedVersion === undefined && current.state !== "needs_you" && !hasUnresolvedDecisions(current.decisions)) {
      return {
        item: current,
        summary: formatDecisionSummary(current.decisions, args.comment),
        alreadyResolved: true,
      };
    }

    const applied = validateAndApplyDecisionAnswers({
      decisions: current.decisions,
      answers: args.answers,
      actor: args.actor,
      nowMs: now(),
      comment: args.comment,
    });
    if (!applied.ok) {
      throw stewardInvalid(applied.message);
    }

    const nextState: StewardItemState =
      current.state === "needs_you" || current.state === "waiting" || current.state === "planned"
        ? "working"
        : current.state;

    const result = deps.store.updateItemCas(args.uid, args.expectedVersion, {
      decisions: applied.decisions,
      state: nextState,
      ...(nextState === "working"
        ? { assigneeKind: "steward" as const, assigneeStewardId: current.stewardId }
        : {}),
      pendingInteractionId: null,
      snoozedUntil: null,
    });
    if (result.status !== "updated") {
      throwCasFailure(
        args.uid,
        args.expectedVersion,
        result.status,
        result.status === "conflict" ? result.current.version : undefined,
      );
    }

    const updated = result.item;
    deps.store.appendItemEvent({
      itemUid: updated.uid,
      stewardId: updated.stewardId,
      kind: "answered",
      actor: args.actor,
      body: applied.formattedSummary,
      meta: { state: updated.state },
    });
    notifyItemsChanged(updated.stewardId, false, [updated.channelId]);
    return { item: updated, summary: applied.formattedSummary, alreadyResolved: false };
  };

  const answerItem = async (args: {
    readonly uid: string;
    readonly expectedVersion?: number;
    readonly answers: readonly StewardItemAnswerInput[];
    readonly comment?: string;
    readonly actor?: string;
    readonly wakeTarget?: boolean;
  }): Promise<{ readonly item: StewardItemRecord; readonly wokeSteward: boolean }> => {
    const before = requireItem(args.uid);
    const steward = requireSteward(before.stewardId);
    const committed = commitAnswersInternal({
      uid: args.uid,
      expectedVersion: args.expectedVersion,
      answers: args.answers,
      comment: args.comment,
      actor: args.actor ?? "owner",
    });

    const handle = pendingAsks.get(args.uid);
    if (handle) {
      handle.settledByRpc = { item: committed.item, summary: committed.summary };
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(new Error("answered_via_rpc"));
      }
      return { item: committed.item, wokeSteward: false };
    }

    const wokeSteward =
      args.wakeTarget === false
        ? false
        : await wakeStewardChatBestEffort(
            steward,
            committed.item.originChatId,
            `[Item answered: ${committed.item.title}]\n${committed.summary}`,
            args.actor ?? "owner",
            `answerItem(${committed.item.uid})`,
          );
    return { item: committed.item, wokeSteward };
  };

  const reassignItem = async (args: {
    readonly uid: string;
    readonly expectedVersion?: number;
    readonly target: ReassignTarget;
    readonly actor?: string;
    readonly wakeTarget?: boolean;
  }): Promise<{ readonly item: StewardItemRecord; readonly wokeTarget: boolean }> => {
    const current = requireItem(args.uid);
    const sourceSteward = requireSteward(current.stewardId);
    const actor = args.actor ?? "owner";

    if (args.target.kind === "owner") {
      const nextState: StewardItemState =
        current.state === "working" || current.state === "planned"
          ? "needs_you"
          : current.state;
      const result = deps.store.updateItemCas(args.uid, args.expectedVersion, {
        assigneeKind: "owner",
        assigneeStewardId: null,
        state: nextState,
        ...(nextState === "needs_you" ? { snoozedUntil: null } : {}),
      });
      if (result.status !== "updated") {
        throwCasFailure(
          args.uid,
          args.expectedVersion,
          result.status,
          result.status === "conflict" ? result.current.version : undefined,
        );
      }
      const updated = result.item;
      deps.store.appendItemEvent({
        itemUid: updated.uid,
        stewardId: updated.stewardId,
        kind: "reassigned",
        actor,
        body: `assigned to owner (${current.state} -> ${updated.state})`,
        meta: { toKind: "owner" },
      });
      notifyItemsChanged(updated.stewardId, false, [updated.channelId]);
      return { item: updated, wokeTarget: false };
    }

    const targetSteward = requireSteward(args.target.targetStewardId);
    const crossSteward = targetSteward.id !== sourceSteward.id;
    const wasNeedsYou = current.state === "needs_you";
    const wasOwnerAssigned = current.assigneeKind === "owner";
    const priorPrompts = wasNeedsYou ? current.decisions.map((d) => d.prompt) : [];
    const shouldClearNeedsYou = wasNeedsYou;
    const nextState: StewardItemState = shouldClearNeedsYou ? "working" : current.state;

    const result = deps.store.updateItemCas(args.uid, args.expectedVersion, {
      stewardId: targetSteward.id,
      assigneeKind: "steward",
      assigneeStewardId: targetSteward.id,
      state: nextState,
      pendingInteractionId: null,
      ...(shouldClearNeedsYou ? { decisions: [], snoozedUntil: null } : {}),
      ...(crossSteward ? { originChatId: null } : {}),
    });
    if (result.status !== "updated") {
      throwCasFailure(
        args.uid,
        args.expectedVersion,
        result.status,
        result.status === "conflict" ? result.current.version : undefined,
      );
    }

    const updated = result.item;
    // Abort any live composer ask on both cross-steward and same-steward owner->steward reassignments.
    const handle = pendingAsks.get(updated.uid);
    if (handle) {
      handle.settledByReassign = { targetStewardSlug: targetSteward.slug };
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(new Error("reassigned_to_steward"));
      }
    }
    if (crossSteward) {
      deps.store.reassignItemEventsSteward(updated.uid, targetSteward.id);
      deps.store.clearScheduleItemUid(updated.uid, sourceSteward.id);
    }

    deps.store.appendItemEvent({
      itemUid: updated.uid,
      stewardId: targetSteward.id,
      kind: "reassigned",
      actor,
      body: crossSteward
        ? `reassigned from ${sourceSteward.slug} to ${targetSteward.slug}${wasNeedsYou ? " (needs_you -> working)" : ""}`
        : `assigned to ${targetSteward.slug}${wasNeedsYou ? " (needs_you -> working)" : ""}`,
      meta: {
        fromStewardId: sourceSteward.id,
        fromStewardSlug: sourceSteward.slug,
        toStewardId: targetSteward.id,
        toStewardSlug: targetSteward.slug,
        ...(priorPrompts.length > 0 ? { clearedDecisionPrompts: priorPrompts } : {}),
      },
    });

    notifyItemsChanged(sourceSteward.id, false, [updated.channelId]);
    if (crossSteward) {
      notifyItemsChanged(targetSteward.id, false, [updated.channelId]);
    }

    let wokeTarget = false;
    const shouldWake = (crossSteward || wasOwnerAssigned) && args.wakeTarget !== false;
    if (shouldWake) {
      const handoff = [
        crossSteward
          ? `[Work item reassigned to you from ${sourceSteward.name}: ${updated.title}]`
          : `[Work item assigned to you from owner: ${updated.title}]`,
        `item_uid: ${updated.uid} | state: ${updated.state}`,
        ...(updated.description ? [`description: ${updated.description}`] : []),
        ...(priorPrompts.length > 0
          ? [`prior_open_prompts: ${priorPrompts.join(" | ")}`]
          : []),
        "Review this item with `steward_items` and continue or ask the owner if blocked.",
      ].join("\n");
      wokeTarget = await wakeStewardChatBestEffort(
        targetSteward,
        crossSteward ? null : updated.originChatId,
        handoff,
        crossSteward ? sourceSteward.slug : actor,
        `reassignItem(${updated.uid})`,
      );
    }

    return { item: updated, wokeTarget };
  };

  const markItemsSeen = (stewardId: string, itemUids?: readonly string[]): number => {
    requireSteward(stewardId);
    const channelIds = deps.store
      .listItems(stewardId)
      .map((item) => item.channelId)
      .filter((channelId): channelId is string => Boolean(channelId));
    const count = deps.store.markItemsSeen(stewardId, itemUids);
    if (count > 0) notifyItemsChanged(stewardId, false, channelIds);
    return count;
  };

  const askOwner = async (args: {
    readonly steward: StewardRecord;
    readonly threadId: string;
    readonly callId: string;
    readonly originChatId?: string | null;
    readonly uid?: string;
    readonly title?: string;
    readonly description?: string;
    readonly decisions: readonly StewardItemDecisionInput[];
    readonly channelId?: string | null;
    readonly signal?: AbortSignal;
  }): Promise<AskOwnerResult> => {
    if (args.decisions.length === 0) {
      throw stewardInvalid("askOwner requires at least one decision question.");
    }
    const normalized = normalizeDecisions(args.decisions);
    const interactionTag = `steward-ask:${args.callId}`;

    let item: StewardItemRecord;
    if (args.uid) {
      const existing = requireItem(args.uid);
      if (existing.stewardId !== args.steward.id) {
        throw stewardInvalid(`Item "${args.uid}" belongs to a different Steward.`);
      }
      if (
        pendingAsks.has(existing.uid) ||
        (existing.state === "needs_you" && hasUnresolvedDecisions(existing.decisions))
      ) {
        throw stewardConflict(
          `Item "${existing.uid}" already has a pending owner question; wait for the owner's answer.`,
        );
      }
      const res = deps.store.updateItemCas(existing.uid, undefined, {
        title: args.title?.trim() || existing.title,
        ...(args.description !== undefined ? { description: args.description } : {}),
        state: "needs_you",
        assigneeKind: "owner",
        assigneeStewardId: null,
        snoozedUntil: null,
        decisions: normalized,
        pendingInteractionId: interactionTag,
        originChatId: args.originChatId ?? existing.originChatId,
        ...(args.channelId ? { channelId: args.channelId } : {}),
        closedAt: null,
      });
      if (res.status !== "updated") {
        throwCasFailure(args.uid, undefined, res.status);
      }
      item = res.item;
    } else {
      const trimmedTitle = args.title?.trim() ?? "";
      if (!trimmedTitle) {
        throw stewardInvalid("askOwner requires title when creating a new item.");
      }
      item = deps.store.insertItem({
        stewardId: args.steward.id,
        title: trimmedTitle,
        description: args.description ?? "",
        state: "needs_you",
        assigneeKind: "owner",
        assigneeStewardId: null,
        snoozedUntil: null,
        decisions: normalized,
        pendingInteractionId: interactionTag,
        originChatId: args.originChatId ?? null,
        channelId: args.channelId ?? null,
        askedBy: args.steward.slug,
      });
    }

    deps.store.appendItemEvent({
      itemUid: item.uid,
      stewardId: args.steward.id,
      kind: "asked",
      actor: args.steward.slug,
      body: item.title,
      meta: { decisionCount: normalized.length, interactionTag },
    });
    notifyItemsChanged(args.steward.id, false, [item.channelId]);

    if (!deps.ui?.requestInput) {
      return {
        item,
        outcome: "cancelled",
        source: "cancel",
        summary: `item_uid: ${item.uid} | state: needs_you (waiting for owner reply via panel or CLI)`,
      };
    }

    const abortController = new AbortController();
    const handle: PendingAskHandle = {
      stewardId: args.steward.id,
      threadId: args.threadId,
      abortController,
    };
    pendingAsks.set(item.uid, handle);

    const signals: AbortSignal[] = [abortController.signal];
    if (args.signal) signals.push(args.signal);
    if (deps.disposeSignal) signals.push(deps.disposeSignal);
    const mergedSignal = AbortSignal.any(signals);

    const payload: StewardItemAskPayload = {
      itemUid: item.uid,
      stewardId: args.steward.id,
      version: item.version,
      title: item.title,
      description: item.description,
      decisions: item.decisions,
    };

    const clearPendingInteractionBestEffort = (uid: string) => {
      if (deps.disposeSignal?.aborted) return;
      const latest = deps.store.getItem(uid);
      if (!latest || latest.pendingInteractionId === null) return;
      deps.store.updateItemCas(uid, undefined, { pendingInteractionId: null });
      notifyItemsChanged(latest.stewardId, false, [latest.channelId]);
    };

    const resolveSettledHandle = (currentHandle: PendingAskHandle): AskOwnerResult | null => {
      if (currentHandle.settledByRpc) {
        return {
          item: currentHandle.settledByRpc.item,
          outcome: "answered",
          source: "rpc",
          summary: currentHandle.settledByRpc.summary,
        };
      }
      if (currentHandle.settledByReassign) {
        return {
          item: deps.store.getItem(item.uid) ?? item,
          outcome: "reassigned",
          source: "reassign",
          summary: `Item "${item.uid}" was reassigned to Steward "${currentHandle.settledByReassign.targetStewardSlug}".`,
        };
      }
      if (currentHandle.settledByOwnerUpdate) {
        return {
          item: deps.store.getItem(item.uid) ?? item,
          outcome: "interrupted",
          source: "owner-update",
          summary: `Owner moved item "${item.uid}" to "${currentHandle.settledByOwnerUpdate.nextState}".`,
        };
      }
      if (currentHandle.settledByLifecycle === "deleted") {
        return {
          item,
          outcome: "interrupted",
          source: "system",
          summary: `Thread or Steward was deleted while waiting on item "${item.uid}".`,
        };
      }
      if (currentHandle.settledByLifecycle === "archived") {
        return {
          item: deps.store.getItem(item.uid) ?? item,
          outcome: "interrupted",
          source: "system",
          summary: `Thread was archived while waiting on item "${item.uid}".`,
        };
      }
      if (currentHandle.settledByLifecycle === "runtime-switch") {
        return {
          item: deps.store.getItem(item.uid) ?? item,
          outcome: "interrupted",
          source: "system",
          summary: `Steward runtime switched; item "${item.uid}" remains in needs_you.`,
        };
      }
      return null;
    };

    const requestTitle = truncateLabel(item.title, MAX_REQUEST_INPUT_TITLE_CHARS);
    const pendingLabel = truncateLabel(`Waiting for ${item.title}`, MAX_PRESENTATION_LABEL_CHARS);
    const completedLabel = truncateLabel(`Answered ${item.title}`, MAX_PRESENTATION_LABEL_CHARS);

    try {
      const result = await deps.ui.requestInput(
        {
          threadId: args.threadId,
          rendererId: "steward-ask",
          title: requestTitle,
          payload: payload as unknown as JsonValue,
          timeoutMs: STEWARD_ASK_TIMEOUT_MS,
          presentation: {
            label: {
              pending: pendingLabel,
              completed: completedLabel,
            },
            icon: { glyph: "MessageSquareQuestion" },
          },
          describeSubmission: (value) => {
            const parsed = parseAskSubmission(value);
            if (!parsed) return { title: completedLabel };
            const preview = validateAndApplyDecisionAnswers({
              decisions: item.decisions,
              answers: parsed.answers,
              actor: "owner",
              nowMs: now(),
              comment: parsed.comment,
            });
            return {
              title: completedLabel,
              detail: preview.ok ? preview.formattedSummary : undefined,
            };
          },
        },
        { signal: mergedSignal },
      );

      const settled = resolveSettledHandle(handle);
      if (settled) return settled;

      if (result.outcome === "submitted") {
        const parsed = parseAskSubmission(result.value);
        if (!parsed) {
          clearPendingInteractionBestEffort(item.uid);
          throw stewardInvalid("Submitted composer answer payload was malformed.");
        }
        const committed = commitAnswersInternal({
          uid: item.uid,
          answers: parsed.answers,
          comment: parsed.comment,
          actor: "owner",
        });
        return {
          item: committed.item,
          outcome: "answered",
          source: "composer",
          summary: committed.summary,
        };
      }

      const reason = String(result.reason);
      if (deps.disposeSignal?.aborted || reason === "plugin-disposed" || reason === "server-restarted") {
        // Leave SQLite untouched so state = "needs_you" survives plugin reload/restart.
        return {
          item,
          outcome: "disposed",
          source: "dispose",
          summary: `Waiting interrupted by ${reason}; item ${item.uid} remains in needs_you.`,
        };
      }

      if (reason === "user") {
        clearPendingInteractionBestEffort(item.uid);
        return {
          item: deps.store.getItem(item.uid) ?? item,
          outcome: "cancelled",
          source: "cancel",
          summary: `Owner dismissed the composer prompt; item ${item.uid} remains in needs_you.`,
        };
      }

      // System/thread-stop/timeout cancellation: do NOT report as "Owner dismissed".
      if (reason !== "thread-deleted") {
        clearPendingInteractionBestEffort(item.uid);
      }
      return {
        item: deps.store.getItem(item.uid) ?? item,
        outcome: "interrupted",
        source: "system",
        summary: `Wait interrupted by system event (${reason}); item ${item.uid} remains in needs_you.`,
      };
    } catch (error) {
      const settled = resolveSettledHandle(handle);
      if (settled) return settled;
      if (deps.disposeSignal?.aborted) {
        // Preserve state = "needs_you" cleanly across disposal.
        return {
          item,
          outcome: "disposed",
          source: "dispose",
          summary: `Waiting interrupted by plugin disposal; item ${item.uid} remains in needs_you.`,
        };
      }
      clearPendingInteractionBestEffort(item.uid);
      throw error;
    } finally {
      if (pendingAsks.get(item.uid) === handle) {
        pendingAsks.delete(item.uid);
      }
    }
  };

  const listSchedules = (
    stewardId: string,
    kind?: StewardScheduleKind,
  ): StewardScheduleRecord[] => {
    requireSteward(stewardId);
    return deps.store.listSchedules(stewardId, kind);
  };

  const createSchedule = (args: {
    readonly stewardId: string;
    readonly kind: StewardScheduleKind;
    readonly name: string;
    readonly prompt?: string;
    readonly cronExpr?: string | null;
    readonly timezone?: string | null;
    readonly runAt?: number | null;
    readonly itemUid?: string | null;
    readonly eventSpec?: Record<string, unknown> | null;
    readonly enabled?: boolean;
    readonly quietWhenOk?: boolean;
  }): StewardScheduleRecord => {
    requireSteward(args.stewardId);
    const cronExpr = args.cronExpr?.trim() ?? null;
    const timezone = args.timezone?.trim() ?? null;
    let nextRunAt: number | null = null;
    if (args.kind === "cron") {
      if (!cronExpr) {
        throw stewardInvalid("A cron schedule requires cronExpr.");
      }
      nextRunAt = computeNextCronRunAt(cronExpr, timezone, now());
    } else if (args.kind === "once") {
      if (args.runAt === null || args.runAt === undefined || !Number.isFinite(args.runAt)) {
        throw stewardInvalid("A one-shot schedule requires a valid runAt timestamp.");
      }
      nextRunAt = args.runAt;
    } else if (args.kind === "event_wait") {
      if (!args.eventSpec) {
        throw stewardInvalid("An event_wait schedule requires eventSpec.");
      }
      nextRunAt = now();
    } else if (args.kind === "watch_pr") {
      if (args.quietWhenOk) {
        throw stewardInvalid("quietWhenOk is not supported for watch_pr schedules.");
      }
      const rawPrUrl = typeof args.eventSpec?.prUrl === "string" ? args.eventSpec.prUrl : "";
      const prUrl = parseStrictHttpUrl(rawPrUrl);
      if (!prUrl) {
        throw stewardInvalid(
          "A watch_pr schedule requires eventSpec.prUrl as a valid http(s) URL without whitespace.",
        );
      }
      nextRunAt = now();
    }
    if (args.itemUid) {
      const linked = deps.store.getItem(args.itemUid);
      if (!linked || linked.stewardId !== args.stewardId) {
        throw stewardNotFound(`Work item "${args.itemUid}" not found for steward.`);
      }
    }
    const schedule = deps.store.insertSchedule({
      stewardId: args.stewardId,
      kind: args.kind,
      name: args.name.trim(),
      prompt: args.prompt ?? "",
      cronExpr,
      timezone,
      runAt: args.runAt ?? null,
      itemUid: args.itemUid ?? null,
      eventSpec: args.eventSpec ?? null,
      enabled: args.enabled ?? true,
      quietWhenOk: args.quietWhenOk ?? false,
      nextRunAt: args.enabled === false ? null : nextRunAt,
    });
    notifySchedulesChanged(args.stewardId);
    return schedule;
  };

  const updateSchedule = (args: {
    readonly scheduleId: string;
    readonly name?: string;
    readonly prompt?: string;
    readonly cronExpr?: string | null;
    readonly timezone?: string | null;
    readonly runAt?: number | null;
    readonly enabled?: boolean;
    readonly quietWhenOk?: boolean;
    readonly eventSpec?: Record<string, unknown> | null;
  }): StewardScheduleRecord => {
    const existing = deps.store.getSchedule(args.scheduleId);
    if (!existing) throw stewardNotFound(`Schedule "${args.scheduleId}" not found.`);
    if (existing.kind === "watch_pr" && args.quietWhenOk === true) {
      throw stewardInvalid("quietWhenOk is not supported for watch_pr schedules.");
    }
    const nextEnabled = args.enabled !== undefined ? args.enabled : existing.enabled;
    const nextCronExpr = args.cronExpr !== undefined ? (args.cronExpr?.trim() ?? null) : existing.cronExpr;
    const nextTimezone = args.timezone !== undefined ? (args.timezone?.trim() ?? null) : existing.timezone;
    const nextRunAtPatch: { nextRunAt?: number | null } = {};

    if (existing.kind === "cron") {
      if (args.cronExpr !== undefined || args.timezone !== undefined) {
        if (!nextCronExpr) {
          throw stewardInvalid("A cron schedule requires cronExpr.");
        }
        nextRunAtPatch.nextRunAt = nextEnabled
          ? computeNextCronRunAt(nextCronExpr, nextTimezone, now())
          : null;
      } else if (args.enabled === true && !existing.enabled && nextCronExpr) {
        nextRunAtPatch.nextRunAt = computeNextCronRunAt(nextCronExpr, nextTimezone, now());
      } else if (args.enabled === false) {
        nextRunAtPatch.nextRunAt = null;
      }
    } else if (args.runAt !== undefined) {
      nextRunAtPatch.nextRunAt = nextEnabled ? args.runAt : null;
    } else if (args.enabled === true && !existing.enabled) {
      nextRunAtPatch.nextRunAt = existing.kind === "once" ? existing.runAt : now();
    } else if (args.enabled === false) {
      nextRunAtPatch.nextRunAt = null;
    }

    let nextStatePatch: { state?: Record<string, unknown> } = {};
    let normalizedEventSpec = args.eventSpec;
    if (existing.kind === "watch_pr" && args.eventSpec !== undefined && args.eventSpec !== null) {
      const rawPrUrl = typeof args.eventSpec.prUrl === "string" ? args.eventSpec.prUrl : "";
      const prUrl = parseStrictHttpUrl(rawPrUrl);
      if (!prUrl) {
        throw stewardInvalid(
          "A watch_pr schedule requires eventSpec.prUrl as a valid http(s) URL without whitespace.",
        );
      }
      normalizedEventSpec = { ...args.eventSpec, prUrl };
      nextStatePatch = { state: { ...existing.state, prUrl } };
    }

    const updated = deps.store.updateSchedule(args.scheduleId, {
      ...(args.name !== undefined ? { name: args.name.trim() } : {}),
      ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
      ...(args.cronExpr !== undefined ? { cronExpr: nextCronExpr } : {}),
      ...(args.timezone !== undefined ? { timezone: nextTimezone } : {}),
      ...(args.runAt !== undefined ? { runAt: args.runAt } : {}),
      ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
      ...(args.quietWhenOk !== undefined ? { quietWhenOk: args.quietWhenOk } : {}),
      ...(normalizedEventSpec !== undefined ? { eventSpec: normalizedEventSpec } : {}),
      ...nextStatePatch,
      ...nextRunAtPatch,
    });
    if (!updated) throw stewardNotFound(`Schedule "${args.scheduleId}" not found.`);
    notifySchedulesChanged(updated.stewardId);
    return updated;
  };

  const deleteSchedule = (scheduleId: string): boolean => {
    const existing = deps.store.getSchedule(scheduleId);
    if (!existing) throw stewardNotFound(`Schedule "${scheduleId}" not found.`);
    const deleted = deps.store.deleteSchedule(scheduleId);
    if (deleted) notifySchedulesChanged(existing.stewardId);
    return deleted;
  };

  return {
    listItems,
    getItem,
    createItem,
    updateItem,
    commentOnItem,
    snoozeItem,
    answerItem,
    reassignItem,
    markItemsSeen,
    askOwner,
    hasPendingAsk: (uid: string) => pendingAsks.has(uid),
    hasPendingAskForThread: (threadId: string) => {
      for (const handle of pendingAsks.values()) {
        if (handle.threadId === threadId) return true;
      }
      return false;
    },
    hasPendingAskForSteward: (stewardId: string) => {
      for (const handle of pendingAsks.values()) {
        if (handle.stewardId === stewardId) return true;
      }
      return false;
    },
    cancelPendingAsksForThread: (
      threadId: string,
      reason: "deleted" | "archived",
    ): number => {
      let cancelled = 0;
      const touchedStewards = new Map<string, Array<string | null | undefined>>();
      for (const [uid, handle] of pendingAsks.entries()) {
        if (handle.threadId !== threadId) continue;
        handle.settledByLifecycle = reason;
        const latest = deps.store.getItem(uid);
        if (latest && latest.pendingInteractionId !== null) {
          deps.store.updateItemCas(uid, undefined, { pendingInteractionId: null });
          const channels = touchedStewards.get(latest.stewardId) ?? [];
          channels.push(latest.channelId);
          touchedStewards.set(latest.stewardId, channels);
        }
        if (!handle.abortController.signal.aborted) {
          handle.abortController.abort(new Error(`thread_${reason}`));
        }
        cancelled += 1;
      }
      for (const [stewardId, channelIds] of touchedStewards) {
        notifyItemsChanged(stewardId, false, channelIds);
      }
      return cancelled;
    },
    cancelPendingAsksForSteward: (
      stewardId: string,
      reason: "deleted" | "runtime-switch",
    ): number => {
      let cancelled = 0;
      const channelIds: Array<string | null | undefined> = [];
      for (const [uid, handle] of pendingAsks.entries()) {
        if (handle.stewardId !== stewardId) continue;
        handle.settledByLifecycle = reason;
        if (reason === "runtime-switch") {
          const latest = deps.store.getItem(uid);
          if (latest && latest.pendingInteractionId !== null) {
            deps.store.updateItemCas(uid, undefined, { pendingInteractionId: null });
            channelIds.push(latest.channelId);
          }
        }
        if (!handle.abortController.signal.aborted) {
          handle.abortController.abort(new Error(`steward_${reason}`));
        }
        cancelled += 1;
      }
      if (cancelled > 0 && reason === "runtime-switch") {
        notifyItemsChanged(stewardId, false, channelIds);
      }
      return cancelled;
    },
    listSchedules,
    createSchedule,
    updateSchedule,
    deleteSchedule,
  };
}

export type StewardItemService = ReturnType<typeof createStewardItemService>;
