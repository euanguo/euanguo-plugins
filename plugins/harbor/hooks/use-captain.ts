/**
 * React state selectors, mutation hooks, pure presentation helpers, and a
 * lightweight focus bus for Harbor Captain.
 *
 * Uses type-only imports from `@/server/contract` and `@/lib/schemas/captain`
 * so runtime `zod` never enters browser bundles.
 */
import { useCallback, useMemo } from "react";
import { useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { useHarborStore } from "@/hooks/use-harbor-store";
import type {
  CaptainMemberRecord,
  CaptainPendingInteractionSummary,
  CaptainRecord,
  CaptainScopeKind,
  CaptainSettings,
  CaptainSnapshot,
  CaptainWakeLogRecord,
} from "@/lib/domain/captain";
import { errorMessage } from "@/lib/domain/rpc-error";
import type { CaptainResolutionPayload } from "@/lib/schemas/captain";
import { getHarborStore } from "@/lib/ui/harbor-store";
import type { harborRpcContract } from "@/server/contract";

export interface CaptainRequestFocusTarget {
  readonly captainThreadId: string;
  readonly crewThreadId: string;
  readonly interactionId?: string;
}

type FocusListener = (target: CaptainRequestFocusTarget) => void;

const FOCUS_INTENT_TTL_MS = 10_000;

interface QueuedFocusIntent {
  readonly target: CaptainRequestFocusTarget;
  readonly expiresAt: number;
}

const focusListeners = new Map<string, Set<FocusListener>>();
const pendingFocusTargets = new Map<string, QueuedFocusIntent>();

function pruneExpiredFocusTargets(now: number): void {
  for (const [captainId, entry] of pendingFocusTargets) {
    if (entry.expiresAt <= now) pendingFocusTargets.delete(captainId);
  }
}

/**
 * Lightweight in-memory focus bus connecting `CrewBoardView` ("Needs you" row
 * clicks) to `CaptainRequestsBanner` (paging, unfolding, and focusing the card).
 */
export const captainRequestFocusBus = {
  subscribe(
    captainThreadId: string,
    listener: FocusListener,
    now: () => number = Date.now,
  ): () => void {
    let listeners = focusListeners.get(captainThreadId);
    if (listeners === undefined) {
      listeners = new Set();
      focusListeners.set(captainThreadId, listeners);
    }
    listeners.add(listener);

    const ts = now();
    pruneExpiredFocusTargets(ts);
    const queued = pendingFocusTargets.get(captainThreadId);
    if (queued !== undefined) {
      pendingFocusTargets.delete(captainThreadId);
      if (queued.expiresAt > ts) listener(queued.target);
    }

    return () => {
      const current = focusListeners.get(captainThreadId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) focusListeners.delete(captainThreadId);
    };
  },
  focus(target: CaptainRequestFocusTarget, now: () => number = Date.now): void {
    const ts = now();
    pruneExpiredFocusTargets(ts);
    const listeners = focusListeners.get(target.captainThreadId);
    if (listeners === undefined || listeners.size === 0) {
      pendingFocusTargets.set(target.captainThreadId, {
        target,
        expiresAt: ts + FOCUS_INTENT_TTL_MS,
      });
      return;
    }
    for (const listener of listeners) listener(target);
  },
  resetForTests(): void {
    focusListeners.clear();
    pendingFocusTargets.clear();
  },
};

export function truncateCaptainStatus(
  statusText: string | null | undefined,
  maxChars = 35,
): string | null {
  const trimmed = statusText?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function formatCaptainPausedReason(
  reason: string | null | undefined,
): string {
  const normalized = reason?.trim().toLowerCase() ?? "";
  if (normalized === "" || normalized === "paused") {
    return "Captain updates are paused until you resume.";
  }
  if (normalized === "user_stopped") {
    return "Stopped by you so crew activity won't wake this Captain.";
  }
  if (normalized === "archived") {
    return "This Captain thread was archived, so wake updates are paused.";
  }
  if (normalized.includes("breaker")) {
    return "Paused automatically after rapid wake triggers to prevent a feedback loop.";
  }
  return reason?.trim() ?? "Captain updates are paused until you resume.";
}

export interface CaptainStateApi {
  readonly settings: CaptainSettings;
  readonly captains: readonly CaptainRecord[];
  readonly members: readonly CaptainMemberRecord[];
  readonly pendingCounts: Readonly<Record<string, number>>;
  readonly recentWakeLogs: readonly CaptainWakeLogRecord[];
  readonly ready: boolean;
  readonly activeCaptains: readonly CaptainRecord[];
  captainOfThread: (threadId: string | null | undefined) => CaptainRecord | undefined;
  memberOfThread: (threadId: string | null | undefined) => CaptainMemberRecord | undefined;
  crewOfCaptain: (captainThreadId: string | null | undefined) => readonly CaptainMemberRecord[];
  captainForFeature: (featureId: string | null | undefined) => CaptainRecord | undefined;
  pendingCountOf: (captainThreadId: string | null | undefined) => number;
}

export function useCaptainState(): CaptainStateApi {
  const slice = useHarborStore((s) => s.captain);

  const activeCaptains = useMemo(
    () => slice.captains.filter((c) => c.state === "active" || c.state === "paused"),
    [slice.captains],
  );

  const captainByThreadId = useMemo(
    () => new Map(activeCaptains.map((c) => [c.threadId, c])),
    [activeCaptains],
  );

  const activeMemberByCrewId = useMemo(() => {
    const map = new Map<string, CaptainMemberRecord>();
    for (const member of slice.members) {
      if (member.state === "active") map.set(member.crewThreadId, member);
    }
    return map;
  }, [slice.members]);

  const activeCrewByCaptainId = useMemo(() => {
    const map = new Map<string, CaptainMemberRecord[]>();
    for (const member of slice.members) {
      if (member.state !== "active") continue;
      let list = map.get(member.captainThreadId);
      if (list === undefined) {
        list = [];
        map.set(member.captainThreadId, list);
      }
      list.push(member);
    }
    return map;
  }, [slice.members]);

  const captainByFeatureId = useMemo(() => {
    const map = new Map<string, CaptainRecord>();
    for (const captain of activeCaptains) {
      if (captain.scopeKind === "feature" && captain.featureId !== null) {
        map.set(captain.featureId, captain);
      }
    }
    return map;
  }, [activeCaptains]);

  const captainOfThread = useCallback(
    (threadId: string | null | undefined): CaptainRecord | undefined =>
      threadId ? captainByThreadId.get(threadId) : undefined,
    [captainByThreadId],
  );

  const memberOfThread = useCallback(
    (threadId: string | null | undefined): CaptainMemberRecord | undefined =>
      threadId ? activeMemberByCrewId.get(threadId) : undefined,
    [activeMemberByCrewId],
  );

  const crewOfCaptain = useCallback(
    (captainThreadId: string | null | undefined): readonly CaptainMemberRecord[] =>
      captainThreadId ? (activeCrewByCaptainId.get(captainThreadId) ?? []) : [],
    [activeCrewByCaptainId],
  );

  const captainForFeature = useCallback(
    (featureId: string | null | undefined): CaptainRecord | undefined =>
      featureId ? captainByFeatureId.get(featureId) : undefined,
    [captainByFeatureId],
  );

  const pendingCountOf = useCallback(
    (captainThreadId: string | null | undefined): number =>
      captainThreadId ? (slice.pendingCounts[captainThreadId] ?? 0) : 0,
    [slice.pendingCounts],
  );

  return useMemo(
    () => ({
      ...slice,
      activeCaptains,
      captainOfThread,
      memberOfThread,
      crewOfCaptain,
      captainForFeature,
      pendingCountOf,
    }),
    [
      slice,
      activeCaptains,
      captainOfThread,
      memberOfThread,
      crewOfCaptain,
      captainForFeature,
      pendingCountOf,
    ],
  );
}

export interface CaptainAdoptResult {
  readonly adopted: readonly string[];
  readonly skipped: readonly { readonly threadId: string; readonly reason: string }[];
}

export interface CaptainDispatchInput {
  readonly captainThreadId: string;
  readonly mode: "spawn" | "send";
  readonly prompt: string;
  readonly title?: string;
  readonly crewThreadId?: string;
  readonly projectId?: string;
  readonly environmentId?: string;
  readonly directory?: string;
  readonly providerId?: string;
  readonly model?: string;
  readonly reasoningLevel?: string;
}

export interface CaptainDispatchResult {
  readonly threadId: string | null;
  readonly delivery: "spawned" | "sent" | "queued";
}

export interface CaptainStopAllResult {
  readonly stopped: readonly string[];
  readonly failed: readonly { readonly threadId: string; readonly message: string }[];
}

export interface CaptainHandoffResult {
  readonly newCaptain: CaptainRecord;
  readonly reparented: readonly string[];
  readonly downgradedToAdopted: readonly string[];
  readonly warnings: readonly string[];
}

export interface CaptainMutationsApi {
  setSettings: (patch: Partial<CaptainSettings>) => Promise<CaptainSettings>;
  promote: (input: {
    readonly threadId: string;
    readonly scopeKind: CaptainScopeKind;
    readonly featureId?: string | null;
    readonly maxConcurrency?: number;
  }) => Promise<CaptainRecord>;
  demote: (threadId: string) => Promise<boolean>;
  pause: (threadId: string, reason?: string | null) => Promise<boolean>;
  resume: (threadId: string) => Promise<boolean>;
  adopt: (input: {
    readonly captainThreadId: string;
    readonly crewThreadIds: readonly string[];
  }) => Promise<CaptainAdoptResult>;
  release: (input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
  }) => Promise<boolean>;
  dispatch: (input: CaptainDispatchInput) => Promise<CaptainDispatchResult>;
  stopAll: (captainThreadId: string) => Promise<CaptainStopAllResult>;
  handoff: (input: {
    readonly oldCaptainId: string;
    readonly newCaptainId: string;
    readonly newTitle?: string;
  }) => Promise<CaptainHandoffResult>;
  updateStatus: (captainThreadId: string, statusText: string) => Promise<CaptainRecord>;
  listPendingInteractions: (
    captainThreadId: string,
  ) => Promise<readonly CaptainPendingInteractionSummary[]>;
  resolveInteraction: (input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly interactionId: string;
    readonly resolution: CaptainResolutionPayload;
  }) => Promise<{ readonly ok: boolean; readonly interactionId: string }>;
  listWakeLog: (captainThreadId: string) => Promise<readonly CaptainWakeLogRecord[]>;
}

export function useCaptainMutations(): CaptainMutationsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const sdk = useSdk();
  const store = getHarborStore();

  const refreshCaptain = useCallback(async () => {
    await store.refreshBootstrap(rpc, ["captain"]).catch(() => {});
  }, [rpc, store]);

  const callCaptain = useCallback(
    async <T>(
      payload: Parameters<typeof rpc.call<"captain">>[1],
      fallback: string,
      options: { readonly refresh?: boolean } = {},
    ): Promise<T> => {
      try {
        const result = (await rpc.call("captain", payload)) as T;
        if (options.refresh !== false) await refreshCaptain();
        return result;
      } catch (caught: unknown) {
        throw new Error(errorMessage(caught, fallback));
      }
    },
    [refreshCaptain, rpc],
  );

  return useMemo<CaptainMutationsApi>(
    () => ({
      setSettings: async (patch) => {
        const res = await callCaptain<{ settings: CaptainSettings }>(
          { action: "setSettings", patch },
          "Could not update Captain settings.",
        );
        return res.settings;
      },
      promote: async (input) => {
        const res = await callCaptain<{ captain: CaptainRecord }>(
          { action: "promote", ...input },
          "Could not promote thread to Captain.",
        );
        return res.captain;
      },
      demote: async (threadId) => {
        const res = await callCaptain<{ ok: boolean }>(
          { action: "demote", threadId },
          "Could not demote Captain.",
        );
        return res.ok;
      },
      pause: async (threadId, reason) => {
        const res = await callCaptain<{ ok: boolean }>(
          { action: "pause", threadId, reason: reason ?? null },
          "Could not pause Captain.",
        );
        return res.ok;
      },
      resume: async (threadId) => {
        const res = await callCaptain<{ ok: boolean }>(
          { action: "resume", threadId },
          "Could not resume Captain.",
        );
        return res.ok;
      },
      adopt: (input) =>
        callCaptain<CaptainAdoptResult>(
          { action: "adopt", captainThreadId: input.captainThreadId, crewThreadIds: [...input.crewThreadIds] },
          "Could not adopt crew threads.",
        ),
      release: async (input) => {
        const res = await callCaptain<{ ok: boolean }>(
          { action: "release", ...input },
          "Could not release crew thread.",
        );
        return res.ok;
      },
      dispatch: (input) =>
        callCaptain<CaptainDispatchResult>(
          { action: "dispatch", ...input },
          "Could not dispatch to crew thread.",
        ),
      stopAll: (captainThreadId) =>
        callCaptain<CaptainStopAllResult>(
          { action: "stopAll", captainThreadId },
          "Could not stop crew threads.",
        ),
      handoff: async ({ oldCaptainId, newCaptainId, newTitle }) => {
        const res = await callCaptain<CaptainHandoffResult>(
          { action: "handoff", oldCaptainId, newCaptainId },
          "Could not hand off Captain role.",
        );
        const warnings = [...res.warnings];
        const trimmedTitle = newTitle?.trim();
        if (trimmedTitle) {
          try {
            await sdk.threads.update({ threadId: res.newCaptain.threadId, title: trimmedTitle });
          } catch (caught: unknown) {
            warnings.push(
              `Handoff succeeded, but renaming the new Captain failed: ${errorMessage(caught, "rename failed")}`,
            );
          }
        }
        return { ...res, warnings };
      },
      updateStatus: async (captainThreadId, statusText) => {
        const res = await callCaptain<{ captain: CaptainRecord }>(
          { action: "setStatus", captainThreadId, statusText },
          "Could not update Captain status.",
        );
        return res.captain;
      },
      listPendingInteractions: async (captainThreadId) => {
        const res = await callCaptain<{
          interactions: readonly CaptainPendingInteractionSummary[];
        }>(
          { action: "listPendingInteractions", captainThreadId },
          "Could not load pending crew requests.",
          { refresh: false },
        );
        return res.interactions;
      },
      resolveInteraction: (input) =>
        callCaptain<{ ok: boolean; interactionId: string }>(
          { action: "resolveInteraction", ...input },
          "Could not respond to crew request.",
        ),
      // Wave 1 serves wake logs on `snapshot` rather than a separate RPC action.
      listWakeLog: async (captainThreadId) => {
        const snap = await callCaptain<CaptainSnapshot>(
          { action: "snapshot" },
          "Could not load Captain wake history.",
          { refresh: false },
        );
        store.setState((prev) => ({
          ...prev,
          captain: {
            settings: snap.settings,
            captains: snap.captains,
            members: snap.members,
            pendingCounts: snap.pendingCounts,
            recentWakeLogs: snap.recentWakeLogs,
            ready: true,
          },
        }));
        return [...snap.recentWakeLogs]
          .filter((entry) => entry.captainThreadId === captainThreadId)
          .sort((a, b) => b.triggeredAt - a.triggeredAt || b.id - a.id);
      },
    }),
    [callCaptain, sdk.threads, store],
  );
}
