import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { useHarborStore } from "@/hooks/use-harbor-store";
import {
  EMPTY_DISPATCH_POLICY,
  EMPTY_META_SUMMARY,
  type FeatureBrief,
  type FeatureDecision,
  type FeatureDispatchPolicy,
  type FeatureMeta,
  type FeatureMetaSummary,
  type FeatureRef,
  type RefKind,
} from "@/lib/domain/feature-meta";
import type {
  Feature,
  FeatureAssignment,
  FeatureMember,
  FeatureRefLink,
} from "@/lib/domain/features";
import type { ManualOrderMap } from "@/lib/domain/manual-order";
import { pinnedNeighbours } from "@/lib/domain/pinned";
import { errorMessage } from "@/lib/domain/rpc-error";
import type {
  FeatureLiveState,
  FeatureNote,
  FeatureQuestion,
  FeatureTask,
  RepositoryResult,
} from "@/lib/schemas/feature";
import type {
  NestMigrationApplyInput,
  NestMigrationApplyResult,
  NestMigrationPreview,
} from "@/lib/schemas/settings";
import { getHarborStore } from "@/lib/ui/harbor-store";
import type { harborRpcContract } from "@/server/contract";

export interface HarborOrderApi {
  readonly projects: ManualOrderMap;
  readonly families: ManualOrderMap;
  readonly workspaces: ManualOrderMap;
  readonly ready: boolean;
  readonly changedElsewhere: boolean;
  reload: () => void;
  reorderProjects: (groupId: string, projectIds: readonly string[]) => Promise<boolean>;
  reorderFamilies: (projectId: string, rootIds: readonly string[]) => Promise<boolean>;
  reorderWorkspaces: (projectId: string, workspaceKeys: readonly string[]) => Promise<boolean>;
  refresh: () => void;
}

export function useHarborOrder(): HarborOrderApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const order = useHarborStore((s) => s.order);

  const refresh = useCallback(() => {
    void store.refreshBootstrap(rpc, ["order"]).catch(() => {});
  }, [rpc, store]);

  const reorderSlice = useCallback(
    async (
      slice: "projects" | "families" | "workspaces",
      scopeId: string,
      ids: readonly string[],
      payload: Parameters<typeof rpc.call<"reorderSidebar">>[1],
    ): Promise<boolean> => {
      const next = [...ids];
      store.setState((prev) => ({
        ...prev,
        order: { ...prev.order, [slice]: { ...prev.order[slice], [scopeId]: next } },
      }));
      try {
        const result = (await rpc.call("reorderSidebar", payload)) as {
          ok: boolean;
          stale: boolean;
          revision: number;
        };
        store.setState((prev) => ({
          ...prev,
          order: {
            ...prev.order,
            revision: result.revision,
            changedElsewhere: result.ok ? false : result.stale ? true : prev.order.changedElsewhere,
          },
        }));
        if (!result.ok) refresh();
        return result.ok;
      } catch (error) {
        refresh();
        throw error;
      }
    },
    [refresh, rpc, store],
  );

  const reorderProjects = useCallback(
    (groupId: string, projectIds: readonly string[]) =>
      reorderSlice("projects", groupId, projectIds, {
        target: "projects",
        groupId,
        projectIds: [...projectIds],
        baseRevision: store.getState().order.revision,
      }),
    [reorderSlice, store],
  );

  const reorderWorkspaces = useCallback(
    (projectId: string, workspaceKeys: readonly string[]) =>
      reorderSlice("workspaces", projectId, workspaceKeys, {
        target: "workspaces",
        projectId,
        workspaceKeys: [...workspaceKeys],
        baseRevision: store.getState().order.revision,
      }),
    [reorderSlice, store],
  );

  const reorderFamilies = useCallback(
    (projectId: string, rootIds: readonly string[]) =>
      reorderSlice("families", projectId, rootIds, {
        target: "families",
        projectId,
        rootIds: [...rootIds],
        baseRevision: store.getState().order.revision,
      }),
    [reorderSlice, store],
  );

  const reload = useCallback(() => {
    store.setState((prev) => ({
      ...prev,
      order: { ...prev.order, changedElsewhere: false },
    }));
    refresh();
  }, [refresh, store]);

  return useMemo(
    () => ({
      projects: order.projects,
      families: order.families,
      workspaces: order.workspaces,
      ready: order.ready,
      changedElsewhere: order.changedElsewhere,
      reorderProjects,
      reorderFamilies,
      reorderWorkspaces,
      reload,
      refresh,
    }),
    [order, reorderProjects, reorderFamilies, reorderWorkspaces, reload, refresh],
  );
}

export interface PinnedOrderApi {
  readonly order: readonly string[];
  move(input: { sourceId: string; targetId: string; position: "before" | "after" }): void;
}

export function usePinnedOrder(pinnedIdsKey: string): PinnedOrderApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const order = useHarborStore((s) => s.pinnedOrder);
  const orderRef = useRef(order);
  orderRef.current = order;
  const lastKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastKeyRef.current === null) {
      lastKeyRef.current = pinnedIdsKey;
      return;
    }
    if (lastKeyRef.current !== pinnedIdsKey) {
      lastKeyRef.current = pinnedIdsKey;
      void store.refreshBootstrap(rpc, ["pinned"]).catch(() => {});
    }
  }, [pinnedIdsKey, rpc, store]);

  const move = useCallback(
    (input: { sourceId: string; targetId: string; position: "before" | "after" }) => {
      void (async () => {
        const neighbours = pinnedNeighbours({
          orderedIds: orderRef.current,
          sourceId: input.sourceId,
          targetId: input.targetId,
          position: input.position,
        });
        if (neighbours === null) return;
        try {
          await rpc.call("reorderSidebar", {
            target: "pinned",
            threadId: input.sourceId,
            previousThreadId: neighbours.previousThreadId,
            nextThreadId: neighbours.nextThreadId,
          });
        } catch {
          // Next read reconciles with server order.
        }
        await store.refreshBootstrap(rpc, ["pinned"]).catch(() => {});
      })();
    },
    [rpc, store],
  );

  return { order, move };
}

export interface NestMigrationApi {
  readonly preview: NestMigrationPreview | null;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
  readonly apply: (input: NestMigrationApplyInput) => Promise<NestMigrationApplyResult>;
  readonly dismissTip: () => Promise<void>;
}

export function useNestMigration(): NestMigrationApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const preview = useHarborStore((s) => s.nestMigration);
  const loading = useHarborStore((s) => s.nestMigrationLoading);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void store.refreshBootstrap(rpc, ["nestMigration"]).catch(() => {});
  }, [rpc, store]);

  const apply = useCallback(
    async (input: NestMigrationApplyInput) => {
      setBusy(true);
      setError(null);
      try {
        const res = await rpc.call("nestMigration", { action: "apply", ...input });
        const result = res.applyResult;
        if (result === undefined) throw new Error("Could not migrate Nest data.");
        store.setState((prev) => ({ ...prev, nestMigration: result.preview }));
        return result;
      } catch (caught: unknown) {
        const msg = errorMessage(caught, "Could not migrate Nest data.");
        setError(msg);
        throw new Error(msg);
      } finally {
        setBusy(false);
      }
    },
    [rpc, store],
  );

  const dismissTip = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await rpc.call("nestMigration", { action: "dismissTip" });
      store.setState((prev) => ({
        ...prev,
        nestMigration:
          prev.nestMigration === null
            ? null
            : { ...prev.nestMigration, tipDismissed: true, showTip: false },
      }));
    } catch (caught: unknown) {
      setError(errorMessage(caught, "Could not dismiss migration tip."));
    } finally {
      setBusy(false);
    }
  }, [rpc, store]);

  return useMemo(
    () => ({ preview, loading, busy, error, refresh, apply, dismissTip }),
    [preview, loading, busy, error, refresh, apply, dismissTip],
  );
}

export type { RepositoryResult };

export interface RepositoryPlan {
  readonly projectId: string;
  readonly repository: string;
  readonly branch: string;
  readonly path: string;
  readonly outcome: "create" | "reuse" | "blocked";
  readonly newBranch: boolean;
  readonly base: string | null;
  readonly reason: string | null;
  readonly role?: "worktree" | "ref";
}

export interface RepositorySpecInput {
  readonly projectId: string;
  readonly branch: string | null;
  readonly role?: "worktree" | "ref";
  readonly baseBranch?: string | null;
}

export interface BriefInput {
  readonly goal: string;
  readonly nonGoals: string;
  readonly acceptance: string;
  readonly notes: string;
  readonly openQuestions: readonly string[];
  readonly blockers: readonly string[];
}

export interface RefInput {
  readonly kind?: RefKind;
  readonly refId?: string;
  readonly url?: string;
  readonly title?: string;
}

export interface DecisionInput {
  readonly title: string;
  readonly choice: string;
  readonly rationale: string;
  readonly alternatives: readonly string[];
  readonly impact: string;
  readonly supersedes: number | null;
}

export interface ParkFeatureInput {
  readonly featureId: string;
  readonly reason?: string | null;
  readonly note?: string | null;
  readonly wakeAt?: number | null;
  readonly wakeOnActivity?: boolean;
}

export interface PromoteFeatureInput {
  readonly environmentId: string;
  readonly name: string;
  readonly slug?: string | null;
  readonly baseBranch?: string | null;
  readonly additionalRepositories?: readonly {
    readonly projectId: string;
    readonly branch?: string | null;
    readonly role?: "worktree" | "ref";
    readonly baseBranch?: string | null;
  }[];
}

export interface DispatchPolicyInput {
  readonly defaultProvider?: string | null;
  readonly defaultModel?: string | null;
  readonly defaultReasoning?: string | null;
  readonly autoAttachBrief?: boolean;
}

export interface DispatchThreadInput {
  readonly featureId: string;
  readonly directory?: string | null;
  readonly prompt: string;
  readonly title?: string | null;
  readonly parentThreadId?: string | null;
  readonly providerId?: string | null;
  readonly model?: string | null;
  readonly reasoningLevel?: string | null;
  readonly attachBrief?: boolean;
}

export interface FeaturesApi {
  readonly features: readonly Feature[];
  readonly members: readonly FeatureMember[];
  readonly refLinks: readonly FeatureRefLink[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
  readonly dispatchPolicies: Readonly<Record<string, FeatureDispatchPolicy>>;
  readonly homeProjects: Readonly<Record<string, string>>;
  readonly featureProjectIds: readonly string[];
  readonly meta: Readonly<Record<string, FeatureMetaSummary>>;
  readonly ready: boolean;
  readonly byId: ReadonlyMap<string, Feature>;
  metaOf: (featureId: string) => FeatureMetaSummary;
  policyOf: (featureId: string) => FeatureDispatchPolicy;
  getMeta: (featureId: string) => Promise<FeatureMeta>;
  getState: (featureId: string) => Promise<FeatureLiveState>;
  addNote: (
    featureId: string,
    kind: FeatureNote["kind"],
    body: string,
  ) => Promise<FeatureNote>;
  answerQuestion: (
    featureId: string,
    questionId: string,
    answer: string,
  ) => Promise<FeatureQuestion>;
  setPlan: (
    featureId: string,
    tasks: readonly {
      readonly title: string;
      readonly prompt: string;
      readonly directory?: string | null;
    }[],
  ) => Promise<readonly FeatureTask[]>;
  setTaskStatus: (
    featureId: string,
    taskId: string,
    status: FeatureTask["status"],
  ) => Promise<FeatureTask>;
  dispatchTask: (featureId: string, taskId: string) => Promise<{ readonly threadId: string }>;
  saveBrief: (featureId: string, brief: BriefInput) => Promise<FeatureBrief>;
  saveDispatchPolicy: (
    featureId: string,
    policy: DispatchPolicyInput,
  ) => Promise<FeatureDispatchPolicy>;
  linkThread: (input: {
    readonly featureId: string;
    readonly threadId: string;
  }) => Promise<boolean>;
  unlinkThread: (threadId: string) => Promise<boolean>;
  dispatchThread: (input: DispatchThreadInput) => Promise<{ readonly threadId: string }>;
  addRef: (featureId: string, ref: RefInput) => Promise<FeatureRef>;
  removeRef: (featureId: string, refId: string) => Promise<boolean>;
  addDecision: (featureId: string, decision: DecisionInput) => Promise<FeatureDecision>;
  confirmDecision: (featureId: string, decisionId: string) => Promise<FeatureDecision>;
  deleteDraft: (featureId: string, decisionId: string) => Promise<boolean>;
  create: (input: {
    name?: string;
    slug: string | null;
    draft?: boolean;
    baseBranch?: string | null;
    repositories: readonly RepositorySpecInput[];
  }) => Promise<{ feature: Feature; repositories: readonly RepositoryResult[] }>;
  materialize: (input: {
    featureId: string;
    name?: string;
    slug?: string | null;
  }) => Promise<{
    feature: Feature;
    migratedFrom: string | null;
    linkedThreadCount: number;
  }>;
  rename: (featureId: string, name: string) => Promise<boolean>;
  adopt: (input: {
    readonly featureId: string | null;
    readonly environmentId: string;
  }) => Promise<boolean>;
  planRepositories: (
    featureId: string,
    repositories: readonly RepositorySpecInput[],
  ) => Promise<readonly RepositoryPlan[]>;
  addRepositories: (
    featureId: string,
    repositories: readonly RepositorySpecInput[],
    baseBranch?: string | null,
  ) => Promise<readonly RepositoryResult[]>;
  addReferenceRepo: (featureId: string, projectId: string) => Promise<RepositoryResult>;
  removeReferenceRepo: (featureId: string, directory: string) => Promise<boolean>;
  upgradeReferenceRepo: (input: {
    featureId: string;
    directory: string;
    branch?: string | null;
    baseBranch?: string | null;
  }) => Promise<RepositoryResult>;
  renameMemberBranch: (
    featureId: string,
    directory: string,
    branch: string,
  ) => Promise<{ ok: boolean; reason: string | null }>;
  removeRepository: (featureId: string, directory: string, force: boolean) => Promise<boolean>;
  park: (input: ParkFeatureInput) => Promise<Feature>;
  unpark: (featureId: string) => Promise<Feature>;
  promote: (input: PromoteFeatureInput) => Promise<{
    feature: Feature;
    adoptedEnvironmentId: string;
    repositories: readonly RepositoryResult[];
  }>;
  reopen: (featureId: string) => Promise<void>;
  refresh: () => void;
}

export function useFeatures(): FeaturesApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const store = getHarborStore();
  const snapshot = useHarborStore((s) => s.features);
  const refresh = useCallback(() => {
    void store.refreshBootstrap(rpc, ["features"]).catch(() => {});
  }, [rpc, store]);

  const byId = useMemo(() => new Map(snapshot.features.map((f) => [f.id, f])), [snapshot.features]);
  const metaOf = useCallback(
    (featureId: string): FeatureMetaSummary => snapshot.meta[featureId] ?? EMPTY_META_SUMMARY,
    [snapshot.meta],
  );
  const policyOf = useCallback(
    (featureId: string): FeatureDispatchPolicy =>
      snapshot.dispatchPolicies[featureId] ?? EMPTY_DISPATCH_POLICY,
    [snapshot.dispatchPolicies],
  );

  const actions = useMemo(() => {
    const run = async <T>(
      call: () => Promise<T>,
      shouldRefresh: (v: T) => boolean = () => true,
    ): Promise<T> => {
      const value = await call();
      if (shouldRefresh(value)) refresh();
      return value;
    };
    const meta = <T>(payload: Parameters<typeof rpc.call<"featureMeta">>[1]) =>
      run(() => rpc.call("featureMeta", payload) as Promise<T>);
    const life = <T>(
      payload: Parameters<typeof rpc.call<"featureLifecycle">>[1],
      shouldRefresh?: (v: T) => boolean,
    ) => run(() => rpc.call("featureLifecycle", payload) as Promise<T>, shouldRefresh);
    const repos = <T>(
      payload: Parameters<typeof rpc.call<"featureRepos">>[1],
      shouldRefresh?: (v: T) => boolean,
    ) => run(() => rpc.call("featureRepos", payload) as Promise<T>, shouldRefresh);
    const featureThreads = <T>(
      payload: Parameters<typeof rpc.call<"featureThreads">>[1],
      shouldRefresh?: (v: T) => boolean,
    ) => run(() => rpc.call("featureThreads", payload) as Promise<T>, shouldRefresh);
    const okFlag = (r: { ok?: boolean }) => r.ok === true;

    return {
      getMeta: (featureId: string) =>
        rpc.call("featureMeta", { action: "get", featureId }) as Promise<FeatureMeta>,
      getState: (featureId: string) =>
        rpc.call("featureMeta", { action: "getState", featureId }).then(
          (r) => (r as { state: FeatureLiveState }).state,
        ),
      addNote: (featureId: string, kind: FeatureNote["kind"], body: string) =>
        meta<{ note: FeatureNote }>({ action: "addNote", featureId, kind, body }).then(
          (r) => r.note,
        ),
      answerQuestion: (featureId: string, questionId: string, answer: string) =>
        meta<{ question: FeatureQuestion }>({
          action: "answerQuestion",
          featureId,
          questionId,
          answer,
        }).then((r) => r.question),
      setPlan: (
        featureId: string,
        tasks: readonly {
          readonly title: string;
          readonly prompt: string;
          readonly directory?: string | null;
        }[],
      ) =>
        meta<{ tasks: readonly FeatureTask[] }>({
          action: "setPlan",
          featureId,
          tasks: tasks.map((task) => ({
            title: task.title,
            prompt: task.prompt,
            ...(task.directory === undefined ? {} : { directory: task.directory }),
          })),
        }).then((r) => r.tasks),
      setTaskStatus: (featureId: string, taskId: string, status: FeatureTask["status"]) =>
        meta<{ task: FeatureTask }>({
          action: "setTaskStatus",
          featureId,
          taskId,
          status,
        }).then((r) => r.task),
      dispatchTask: (featureId: string, taskId: string) =>
        meta<{ threadId: string }>({ action: "dispatchTask", featureId, taskId }),
      saveBrief: (featureId: string, brief: BriefInput) =>
        meta<{ brief: FeatureBrief }>({
          action: "updateBrief",
          featureId,
          brief: {
            ...brief,
            openQuestions: [...brief.openQuestions],
            blockers: [...brief.blockers],
          },
        }).then((r) => r.brief),
      saveDispatchPolicy: (featureId: string, policy: DispatchPolicyInput) =>
        featureThreads<{ policy: FeatureDispatchPolicy }>({
          action: "setDispatchPolicy",
          featureId,
          policy,
        }).then((r) => r.policy),
      linkThread: ({ featureId, threadId }: { readonly featureId: string; readonly threadId: string }) =>
        featureThreads<{ ok?: boolean }>(
          { action: "link", featureId, threadId },
          okFlag,
        ).then(okFlag),
      unlinkThread: (threadId: string) =>
        featureThreads<{ ok?: boolean }>({ action: "unlink", threadId }, okFlag).then(okFlag),
      dispatchThread: (input: DispatchThreadInput) =>
        featureThreads<{ threadId: string }>(
          {
            action: "dispatch",
            featureId: input.featureId,
            directory: input.directory ?? null,
            prompt: input.prompt,
            title: input.title ?? null,
            parentThreadId: input.parentThreadId ?? null,
            providerId: input.providerId ?? null,
            model: input.model ?? null,
            reasoningLevel: input.reasoningLevel ?? null,
            ...(input.attachBrief === undefined ? {} : { attachBrief: input.attachBrief }),
          },
          () => false,
        ),
      addRef: (featureId: string, ref: RefInput) =>
        meta<{ ref: FeatureRef }>({
          action: "addExternalLink",
          featureId,
          ref: {
            ...(ref.kind === undefined ? {} : { kind: ref.kind }),
            ...(ref.refId === undefined ? {} : { refId: ref.refId }),
            ...(ref.url === undefined ? {} : { url: ref.url }),
            ...(ref.title === undefined ? {} : { title: ref.title }),
          },
        }).then((r) => r.ref),
      removeRef: (featureId: string, refId: string) =>
        meta<{ ok?: boolean }>({ action: "removeExternalLink", featureId, refId }).then(okFlag),
      addDecision: (featureId: string, decision: DecisionInput) =>
        meta<{ decision: FeatureDecision }>({
          action: "addDecision",
          featureId,
          ...decision,
          alternatives: [...decision.alternatives],
          threadId: null,
        }).then((r) => r.decision),
      confirmDecision: (featureId: string, decisionId: string) =>
        meta<{ decision: FeatureDecision }>({
          action: "confirmDecision",
          featureId,
          decisionId,
        }).then((r) => r.decision),
      deleteDraft: (featureId: string, decisionId: string) =>
        meta<{ ok?: boolean }>({ action: "deleteDecisionDraft", featureId, decisionId }).then(
          okFlag,
        ),
      create: (input: Parameters<FeaturesApi["create"]>[0]) =>
        life<{ feature: Feature; repositories: readonly RepositoryResult[] }>({
          action: "create",
          ...input,
          repositories: [...input.repositories],
        }),
      materialize: (input: Parameters<FeaturesApi["materialize"]>[0]) =>
        life<{
          feature: Feature;
          migratedFrom: string | null;
          linkedThreadCount: number;
        }>({
          action: "materialize",
          ...input,
        }),
      rename: (featureId: string, name: string) =>
        life<{ ok?: boolean }>({ action: "rename", featureId, name }, okFlag).then(okFlag),
      adopt: ({
        environmentId,
        featureId,
      }: {
        readonly environmentId: string;
        readonly featureId: string | null;
      }) =>
        life<{ ok?: boolean }>(
          { action: "adoptWorkspace", environmentId, featureId },
          okFlag,
        ).then(okFlag),
      planRepositories: (featureId: string, repositories: readonly RepositorySpecInput[]) =>
        (
          rpc.call("featureRepos", {
            action: "plan",
            featureId,
            repositories: [...repositories],
          }) as Promise<{ plans: readonly RepositoryPlan[] }>
        ).then((r) => r.plans),
      addRepositories: (
        featureId: string,
        repositories: readonly RepositorySpecInput[],
        baseBranch?: string | null,
      ) =>
        repos<{ results: readonly RepositoryResult[] }>({
          action: "add",
          featureId,
          ...(baseBranch === undefined ? {} : { baseBranch }),
          repositories: [...repositories],
        }).then((r) => r.results),
      addReferenceRepo: (featureId: string, projectId: string) =>
        repos<{ result: RepositoryResult }>({ action: "addRefRepo", featureId, projectId }).then(
          (r) => r.result,
        ),
      removeReferenceRepo: (featureId: string, directory: string) =>
        repos<{ removed: boolean }>(
          { action: "removeRefRepo", featureId, directory },
          (r) => r.removed,
        ).then((r) => r.removed),
      upgradeReferenceRepo: (input: {
        featureId: string;
        directory: string;
        branch?: string | null;
        baseBranch?: string | null;
      }) =>
        repos<{ result: RepositoryResult }>(
          { action: "upgradeRefRepo", ...input },
          (r) => r.result.outcome !== "blocked",
        ).then((r) => r.result),
      renameMemberBranch: (featureId: string, directory: string, branch: string) =>
        repos<{ ok: boolean; reason: string | null }>(
          { action: "renameBranch", featureId, directory, branch },
          okFlag,
        ),
      removeRepository: (featureId: string, directory: string, force: boolean) =>
        repos<{ removed: boolean }>({ action: "remove", featureId, directory, force }).then(
          (r) => r.removed,
        ),
      park: (input: ParkFeatureInput) =>
        life<{ feature: Feature }>({ action: "park", ...input }).then((r) => r.feature),
      unpark: (featureId: string) =>
        life<{ feature: Feature }>({ action: "unpark", featureId }).then((r) => r.feature),
      promote: (input: PromoteFeatureInput) =>
        life<{
          feature: Feature;
          adoptedEnvironmentId: string;
          repositories: readonly RepositoryResult[];
        }>({
          action: "promote",
          ...input,
          additionalRepositories: input.additionalRepositories
            ? [...input.additionalRepositories]
            : undefined,
        }),
      reopen: async (featureId: string) => {
        await life({ action: "reopen", featureId });
      },
    };
  }, [rpc, refresh]);

  return useMemo(
    () => ({ ...snapshot, byId, metaOf, policyOf, refresh, ...actions }),
    [snapshot, byId, metaOf, policyOf, refresh, actions],
  );
}
