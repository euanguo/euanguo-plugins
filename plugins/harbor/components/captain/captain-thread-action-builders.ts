/**
 * Pure builders for Harbor Captain's universal `experimental_threadAction`
 * registrations (`captain-role` and `captain-crew`).
 *
 * Kept free of React, SDK runtime hooks, and `@/` path aliases so Node tests
 * import it directly with `--experimental-strip-types`.
 */
import type {
  CaptainMemberOrigin,
  CaptainScopeKind,
  CaptainState,
} from "../../lib/domain/captain.ts";
import type {
  Feature,
  FeatureAssignment,
  FeatureMember,
} from "../../lib/domain/features.ts";
import { resolveThreadFeature } from "../feature-hub/hub-tab-ref.ts";

export interface CaptainActionMenuTarget {
  readonly threadId: string;
  readonly title: string;
  readonly scopeKind: CaptainScopeKind;
  readonly featureId: string | null;
  readonly state: CaptainState;
}

export interface CaptainActionMemberLink {
  readonly captainThreadId: string;
  readonly captainTitle: string;
  readonly origin: CaptainMemberOrigin;
}

export interface CaptainThreadActionTarget {
  readonly id: string;
  readonly parentThreadId: string | null;
  readonly archivedAt: number | null;
  readonly environment: {
    readonly id: string;
    readonly path: string | null;
  } | null;
}

export interface CaptainThreadActionData {
  readonly enabled: boolean;
  readonly activeCaptains: readonly CaptainActionMenuTarget[];
  readonly captainOfThread: (threadId: string) => CaptainActionMenuTarget | undefined;
  readonly memberOfThread: (threadId: string) => CaptainActionMemberLink | undefined;
  readonly onPromoteCaptain: (input: {
    readonly threadId: string;
    readonly scopeKind: CaptainScopeKind;
    readonly featureId?: string | null;
  }) => Promise<boolean>;
  readonly onDemoteCaptain: (threadId: string) => void;
  readonly onAdoptToCaptain: (
    captainThreadId: string,
    crewThreadIds: readonly string[],
  ) => void;
  readonly onReleaseFromCaptain: (
    captainThreadId: string,
    crewThreadId: string,
  ) => void;
  readonly features: readonly Feature[];
  readonly members: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
}

export interface CaptainEvaluatedThreadAction {
  readonly label: string;
  readonly icon: string;
  readonly variant?: "default" | "destructive";
  readonly choices?: {
    readonly heading?: string;
    readonly items: readonly {
      readonly id: string;
      readonly label: string;
      readonly icon?: string;
    }[];
  };
  readonly run: (input: {
    readonly value?: string;
    readonly requestRename: (threadId: string) => void;
  }) => void | Promise<void>;
}

function isLiveCaptain(target: Pick<CaptainActionMenuTarget, "state">): boolean {
  return target.state === "active" || target.state === "paused";
}

function tryOpenCaptainTab(openCaptainTab: (() => void) | undefined): void {
  if (openCaptainTab === undefined) return;
  try {
    openCaptainTab();
  } catch {
    // Panel opening is best-effort outside thread panel contexts.
  }
}

export function buildCaptainRoleThreadAction({
  thread,
  data,
  openCaptainTab,
}: {
  readonly thread: CaptainThreadActionTarget;
  readonly data: CaptainThreadActionData;
  readonly openCaptainTab?: () => void;
}): CaptainEvaluatedThreadAction | null {
  if (!data.enabled || thread.archivedAt !== null) return null;

  if (data.captainOfThread(thread.id) !== undefined) {
    return {
      label: "Demote Captain",
      icon: "Compass",
      variant: "destructive",
      run: () => data.onDemoteCaptain(thread.id),
    };
  }

  if (thread.parentThreadId !== null || data.memberOfThread(thread.id) !== undefined) {
    return null;
  }

  const feature = resolveThreadFeature({
    threadId: thread.id,
    environmentId: thread.environment?.id ?? null,
    environmentPath: thread.environment?.path ?? null,
    features: data.features,
    members: data.members,
    adoptions: data.adoptions,
    threadLinks: data.threadLinks,
  });

  // Intentionally checks active | paused (stricter than the active-only SQLite
  // partial unique index) to prevent promote-then-resume conflicts.
  const featureHasCaptain =
    feature !== null &&
    data.activeCaptains.some(
      (target) =>
        isLiveCaptain(target) &&
        target.scopeKind === "feature" &&
        target.featureId === feature.id,
    );

  const promoteAndMaybeOpen = async (
    scopeKind: CaptainScopeKind,
    featureId: string | null,
  ) => {
    const ok = await data.onPromoteCaptain({
      threadId: thread.id,
      scopeKind,
      featureId,
    });
    if (ok === true && (scopeKind === "standalone" || feature === null)) {
      tryOpenCaptainTab(openCaptainTab);
    }
  };

  if (feature !== null && !featureHasCaptain) {
    return {
      label: "Promote to Captain",
      icon: "Compass",
      choices: {
        heading: "Promote to Captain",
        items: [
          { id: "feature", label: "Feature Captain", icon: "Layers" },
          { id: "standalone", label: "Standalone Captain", icon: "Compass" },
        ],
      },
      run: async ({ value }) => {
        if (value === "feature") {
          await promoteAndMaybeOpen("feature", feature.id);
        } else if (value === "standalone") {
          await promoteAndMaybeOpen("standalone", null);
        }
      },
    };
  }

  return {
    label: "Promote to Captain",
    icon: "Compass",
    run: () => promoteAndMaybeOpen("standalone", null),
  };
}

export function buildCaptainCrewThreadAction({
  thread,
  data,
}: {
  readonly thread: Pick<CaptainThreadActionTarget, "id" | "archivedAt">;
  readonly data: CaptainThreadActionData;
}): CaptainEvaluatedThreadAction | null {
  if (!data.enabled || thread.archivedAt !== null) return null;

  const memberInfo = data.memberOfThread(thread.id);
  if (memberInfo !== undefined) {
    return {
      label: `Release from ${memberInfo.captainTitle}`,
      icon: "Unlink",
      run: () => data.onReleaseFromCaptain(memberInfo.captainThreadId, thread.id),
    };
  }

  if (data.captainOfThread(thread.id) !== undefined) return null;

  const targets = data.activeCaptains.filter(
    (target) => isLiveCaptain(target) && target.threadId !== thread.id,
  );
  if (targets.length === 0) return null;

  if (targets.length === 1) {
    const target = targets[0];
    if (target === undefined) return null;
    return {
      label: `Hand off to ${target.title}`,
      icon: "Compass",
      run: () => data.onAdoptToCaptain(target.threadId, [thread.id]),
    };
  }

  return {
    label: "Hand off to Captain",
    icon: "Compass",
    choices: {
      heading: "Hand off to Captain",
      items: targets.map((target) => ({
        id: target.threadId,
        label: target.title,
        icon: "Compass",
      })),
    },
    run: ({ value }) => {
      if (value !== undefined && value.length > 0) {
        data.onAdoptToCaptain(value, [thread.id]);
      }
    },
  };
}

export function buildCaptainCrewBulkThreadAction({
  threads,
  data,
}: {
  readonly threads: readonly Pick<CaptainThreadActionTarget, "id" | "archivedAt">[];
  readonly data: CaptainThreadActionData;
}): CaptainEvaluatedThreadAction | null {
  if (!data.enabled) return null;

  const selectedIdSet = new Set<string>();
  const crewCandidates: string[] = [];
  for (const thread of threads) {
    if (selectedIdSet.has(thread.id)) continue;
    selectedIdSet.add(thread.id);
    if (
      thread.archivedAt === null &&
      data.captainOfThread(thread.id) === undefined &&
      data.memberOfThread(thread.id) === undefined
    ) {
      crewCandidates.push(thread.id);
    }
  }
  if (crewCandidates.length === 0) return null;

  const targets = data.activeCaptains.filter(
    (target) => isLiveCaptain(target) && !selectedIdSet.has(target.threadId),
  );
  if (targets.length === 0) return null;

  const plural = crewCandidates.length === 1 ? "" : "s";
  if (targets.length === 1) {
    const target = targets[0];
    if (target === undefined) return null;
    return {
      label: `Hand off ${crewCandidates.length} thread${plural} to ${target.title}`,
      icon: "Compass",
      run: () => data.onAdoptToCaptain(target.threadId, crewCandidates),
    };
  }

  return {
    label: `Hand off ${crewCandidates.length} thread${plural} to Captain`,
    icon: "Compass",
    choices: {
      heading: "Hand off to Captain",
      items: targets.map((target) => ({
        id: target.threadId,
        label: target.title,
        icon: "Compass",
      })),
    },
    run: ({ value }) => {
      if (value !== undefined && value.length > 0) {
        data.onAdoptToCaptain(value, crewCandidates);
      }
    },
  };
}
