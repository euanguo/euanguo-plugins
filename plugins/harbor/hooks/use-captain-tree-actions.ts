/**
 * Adapts Harbor Captain store state and RPC mutations into the pure
 * `CaptainTreeActions` contract injected into `TreeActionsContext`.
 *
 * Keeps `thread-menu-items.tsx` free of `use-harbor-store` / `use-captain`
 * runtime imports while keeping `enabled: false` reference-stable.
 */
import { useCallback, useMemo } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import type {
  CaptainMemberLinkInfo,
  CaptainMenuTarget,
  CaptainTreeActions,
} from "@/components/inbox/tree-row-types";
import { useCaptainMutations, useCaptainState } from "@/hooks/use-captain";
import type { CaptainScopeKind } from "@/lib/domain/captain";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";

const EMPTY_TITLE_MAP: ReadonlyMap<string, string> = new Map();
const EMPTY_CAPTAIN_TARGETS_LIST: readonly CaptainMenuTarget[] = [];
const EMPTY_CAPTAIN_TARGET_MAP: ReadonlyMap<string, CaptainMenuTarget> = new Map();
const EMPTY_MEMBER_LINK_MAP: ReadonlyMap<string, CaptainMemberLinkInfo> = new Map();

const DISABLED_CAPTAIN_TREE_ACTIONS: CaptainTreeActions = {
  enabled: false,
  activeCaptains: EMPTY_CAPTAIN_TARGETS_LIST,
  captainOfThread: () => undefined,
  memberOfThread: () => undefined,
  onPromoteCaptain: () => Promise.resolve(false),
  onDemoteCaptain: () => {},
  onAdoptToCaptain: () => {},
  onReleaseFromCaptain: () => {},
};

export function useCaptainTreeActions({
  threads,
}: {
  readonly threads: readonly PluginSidebarThread[];
}): CaptainTreeActions {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const enabled = captainState.settings.enabled;

  const titleById = useMemo(() => {
    if (!enabled) return EMPTY_TITLE_MAP;
    const map = new Map<string, string>();
    for (const thread of threads) {
      map.set(thread.id, threadDisplayTitle(thread));
    }
    return map;
  }, [enabled, threads]);

  const activeCaptains = useMemo<readonly CaptainMenuTarget[]>(() => {
    if (!enabled) return EMPTY_CAPTAIN_TARGETS_LIST;
    return captainState.activeCaptains.map((captain) => ({
      threadId: captain.threadId,
      title: titleById.get(captain.threadId) ?? "Captain",
      scopeKind: captain.scopeKind,
      featureId: captain.featureId,
      state: captain.state,
      memberCount: captainState.crewOfCaptain(captain.threadId).length,
      pendingCount: captainState.pendingCountOf(captain.threadId),
      statusText: captain.statusText,
    }));
  }, [captainState, enabled, titleById]);

  const captainTargetById = useMemo(() => {
    if (!enabled) return EMPTY_CAPTAIN_TARGET_MAP;
    return new Map(activeCaptains.map((target) => [target.threadId, target]));
  }, [activeCaptains, enabled]);

  const memberLinkByCrewId = useMemo(() => {
    if (!enabled) return EMPTY_MEMBER_LINK_MAP;
    const map = new Map<string, CaptainMemberLinkInfo>();
    for (const member of captainState.members) {
      if (member.state !== "active") continue;
      map.set(member.crewThreadId, {
        captainThreadId: member.captainThreadId,
        captainTitle:
          captainTargetById.get(member.captainThreadId)?.title ??
          titleById.get(member.captainThreadId) ??
          "Captain",
        origin: member.origin,
      });
    }
    return map;
  }, [captainState.members, captainTargetById, enabled, titleById]);

  const captainOfThread = useCallback(
    (threadId: string) => captainTargetById.get(threadId),
    [captainTargetById],
  );

  const memberOfThread = useCallback(
    (threadId: string) => memberLinkByCrewId.get(threadId),
    [memberLinkByCrewId],
  );

  const onPromoteCaptain = useCallback(
    (input: {
      readonly threadId: string;
      readonly scopeKind: CaptainScopeKind;
      readonly featureId?: string | null;
    }): Promise<boolean> =>
      mutations
        .promote({
          threadId: input.threadId,
          scopeKind: input.scopeKind,
          featureId: input.scopeKind === "feature" ? (input.featureId ?? null) : null,
        })
        .then(() => {
          toast.success(
            input.scopeKind === "feature"
              ? "Promoted thread to Feature Captain."
              : "Promoted thread to Captain.",
          );
          return true;
        })
        .catch((caught: unknown) => {
          toast.error(errorMessage(caught, "Could not promote thread to Captain."));
          return false;
        }),
    [mutations],
  );

  const onDemoteCaptain = useCallback(
    (threadId: string) => {
      void mutations
        .demote(threadId)
        .then((ok) => {
          if (ok) toast.success("Demoted Captain back to a regular thread.");
          else toast.error("Could not demote Captain.");
        })
        .catch((caught: unknown) => {
          toast.error(errorMessage(caught, "Could not demote Captain."));
        });
    },
    [mutations],
  );

  const onAdoptToCaptain = useCallback(
    (captainThreadId: string, crewThreadIds: readonly string[]) => {
      if (crewThreadIds.length === 0) return;
      const captainTitle =
        captainTargetById.get(captainThreadId)?.title ??
        titleById.get(captainThreadId) ??
        "Captain";
      void mutations
        .adopt({ captainThreadId, crewThreadIds })
        .then((result) => {
          if (result.adopted.length === 0) {
            toast.error(
              result.skipped[0]?.reason ?? "Could not hand off threads to Captain.",
            );
            return;
          }
          const adoptedIds = [...result.adopted];
          const skippedSuffix =
            result.skipped.length > 0 ? ` (${result.skipped.length} skipped)` : "";
          toast.success(
            `Handed off ${adoptedIds.length} thread${adoptedIds.length === 1 ? "" : "s"} to ${captainTitle}${skippedSuffix}.`,
            {
              action: {
                label: "Undo",
                onClick: () => {
                  void Promise.allSettled(
                    adoptedIds.map((crewThreadId) =>
                      mutations.release({ captainThreadId, crewThreadId }),
                    ),
                  ).then((outcomes) => {
                    const failed = outcomes.filter(
                      (o) =>
                        o.status === "rejected" ||
                        (o.status === "fulfilled" && o.value === false),
                    ).length;
                    if (failed > 0) {
                      toast.error(
                        `Could not release ${failed} crew thread${failed === 1 ? "" : "s"}.`,
                      );
                    } else {
                      toast.success("Released adopted crew threads.");
                    }
                  });
                },
              },
            },
          );
        })
        .catch((caught: unknown) => {
          toast.error(errorMessage(caught, "Could not hand off threads to Captain."));
        });
    },
    [captainTargetById, mutations, titleById],
  );

  const onReleaseFromCaptain = useCallback(
    (captainThreadId: string, crewThreadId: string) => {
      void mutations
        .release({ captainThreadId, crewThreadId })
        .then((ok) => {
          if (ok) toast.success("Released thread from Captain.");
          else toast.error("Could not release thread from Captain.");
        })
        .catch((caught: unknown) => {
          toast.error(errorMessage(caught, "Could not release thread from Captain."));
        });
    },
    [mutations],
  );

  return useMemo(() => {
    if (!enabled) return DISABLED_CAPTAIN_TREE_ACTIONS;
    return {
      enabled: true,
      activeCaptains,
      captainOfThread,
      memberOfThread,
      onPromoteCaptain,
      onDemoteCaptain,
      onAdoptToCaptain,
      onReleaseFromCaptain,
    };
  }, [
    activeCaptains,
    captainOfThread,
    enabled,
    memberOfThread,
    onAdoptToCaptain,
    onDemoteCaptain,
    onPromoteCaptain,
    onReleaseFromCaptain,
  ]);
}
