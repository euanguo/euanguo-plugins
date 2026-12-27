/**
 * Cross-feature inbox and the per-thread context-state lookup.
 *
 * Split out of `service.ts` so the feature service stays under the source
 * shape ceiling; both read the same snapshot, meta store and state store the
 * rest of the feature service uses.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { resolveFeatureThreadMemberships } from "../../lib/domain/feature-membership.ts";
import type { FeatureContextStateInput } from "../../lib/domain/feature-context-card.ts";
import type { FeatureInboxEntry } from "../../lib/domain/feature-state.ts";
import type { FeatureMember } from "../../lib/domain/features.ts";
import type { FeatureMetaStore } from "../../lib/stores/feature-meta-store.ts";
import type { FeatureStateStore } from "../../lib/stores/feature-state-store.ts";
import type { FeatureStore } from "../../lib/stores/feature-store.ts";
import type { FeatureStateService } from "./state-service.ts";

export function createFeatureInbox(input: {
  readonly bb: BbPluginApi;
  readonly store: FeatureStore;
  readonly metaStore: FeatureMetaStore;
  readonly stateStore: FeatureStateStore;
  readonly stateService: FeatureStateService;
  readonly membersOf: (featureId: string) => readonly FeatureMember[];
}) {
  const { bb, store, metaStore, stateStore, stateService, membersOf } = input;

  const contextStateFor = (
    featureId: string,
    context?: { readonly threadId?: string | null; readonly path?: string | null },
  ): FeatureContextStateInput => {
    const path = context?.path ?? null;
    const directory =
      path === null
        ? null
        : (membersOf(featureId).find(
            (member) => path === member.path || path.startsWith(`${member.path}/`),
          )?.directory ?? null);
    return stateService.contextState(featureId, {
      threadId: context?.threadId ?? null,
      directory,
    });
  };

  const inbox = async (): Promise<readonly FeatureInboxEntry[]> => {
    const features = store.list();
    const counts = new Map<string, { needsYou: number; failed: number; working: number }>();
    try {
      const liveThreads = await bb.sdk.threads.list({ archived: false, limit: 300 });
      const environments = await bb.sdk.environments.list({ limit: 500 });
      const envPathById = new Map(
        environments.map((env) => [
          env.id,
          typeof env.path === "string" && env.path.length > 0 ? env.path : null,
        ]),
      );
      const threadLinks = store.threadLinks();
      const adoptions = store.adoptions();
      const threadFacts = liveThreads.map((thread) => {
        const envId =
          "environmentId" in thread && typeof thread.environmentId === "string"
            ? thread.environmentId
            : null;
        return {
          id: thread.id,
          parentThreadId:
            typeof thread.parentThreadId === "string" ? thread.parentThreadId : null,
          environmentId: envId,
          environmentPath: envId === null ? null : (envPathById.get(envId) ?? null),
          isHidden: "visibility" in thread && thread.visibility === "hidden",
        };
      });
      for (const feature of features) {
        if (feature.state === "archived") continue;
        const memberships = resolveFeatureThreadMemberships({
          feature,
          members: membersOf(feature.id),
          adoptions,
          threadLinks,
          threads: threadFacts,
        });
        const bucket = { needsYou: 0, failed: 0, working: 0 };
        for (const thread of liveThreads) {
          if (!memberships.has(thread.id)) continue;
          if (thread.status === "error") bucket.failed += 1;
          else if (thread.hasPendingInteraction) bucket.needsYou += 1;
          else if (
            thread.status === "active" ||
            thread.status === "starting" ||
            thread.status === "pending"
          ) {
            bucket.working += 1;
          }
        }
        counts.set(feature.id, bucket);
      }
    } catch {
      // A thread listing failure must not take the inbox down.
    }
    return features.map((feature) => {
      const meta = metaStore.meta(feature.id);
      const questions = stateStore.questions(feature.id);
      const tasks = stateStore.tasks(feature.id);
      const drafts = meta.decisions.filter((decision) => decision.status === "draft").length;
      const bucket = counts.get(feature.id) ?? { needsYou: 0, failed: 0, working: 0 };
      return {
        featureId: feature.id,
        name: feature.name,
        state: feature.state,
        needsYou: bucket.needsYou,
        failed: bucket.failed,
        working: bucket.working,
        draftDecisions: drafts,
        openQuestions: questions.filter((question) => question.status === "open").length,
        suggestedTasks: tasks.filter((task) => task.status === "suggested").length,
        blockers: meta.brief.blockers.length,
        wakeAt: feature.state === "parked" ? (feature.wakeAt ?? null) : null,
      } satisfies FeatureInboxEntry;
    });
  };

  return { contextStateFor, inbox };
}
