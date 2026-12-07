/**
 * One-time promotion of an unmaterialized draft feature from `harbor-drafts/<id>`
 * into `harbor-features/<slug>`, preserving `AGENTS.md` user notes, user files,
 * and `ref` symlinks while auto-linking active draft threads.
 */
import { isWithinPath } from "../../lib/domain/feature-root.ts";
import {
  featureNameIntent,
  resolveUpdatedSlug,
  type Feature,
} from "../../lib/domain/features.ts";
import {
  FeatureError,
  messageOf,
  PROBE_TIMEOUT_MS,
  type FeatureServiceCore,
  type FeatureSnapshot,
} from "./types.ts";

export interface MaterializeFeatureResult {
  readonly feature: Feature;
  readonly migratedFrom: string | null;
  readonly linkedThreadCount: number;
}

export async function materializeDraftFeature(input: {
  readonly core: FeatureServiceCore;
  readonly refresh: () => Promise<FeatureSnapshot>;
  readonly args: {
    readonly featureId: string;
    readonly name?: string | null;
    readonly slug?: string | null;
  };
}): Promise<MaterializeFeatureResult> {
  const { core, refresh, args } = input;
  const {
    bb,
    store,
    call,
    publish,
    invalidate,
    membersOf,
    requireFeature,
    writeContext,
    ensureDirectory,
    featuresFolderOf,
    pickHost,
  } = core;

  const existing = requireFeature(args.featureId);
  const takenSlugs = new Set(
    store
      .list()
      .filter((candidate) => candidate.id !== existing.id)
      .map((candidate) => candidate.slug),
  );
  const nextName =
    args.name !== undefined && args.name !== null && args.name.trim().length > 0
      ? (featureNameIntent(args.name) ?? args.name.trim())
      : existing.name;
  const slugResolution = resolveUpdatedSlug({
    currentSlug: existing.slug,
    nextName,
    explicitSlug: args.slug,
    takenSlugs,
    forceReplaceDraft: existing.phase === "draft",
  });
  if (!slugResolution.ok) {
    throw new FeatureError(slugResolution.reason, slugResolution.code);
  }

  if (existing.phase !== "draft") {
    if (nextName !== existing.name) {
      store.rename(existing.id, nextName);
    }
    if (slugResolution.slug !== existing.slug) {
      store.updateSlug(existing.id, slugResolution.slug);
    }
    await refresh();
    const updated = store.find(existing.id) ?? existing;
    await writeContext(updated, membersOf(updated.id));
    publish();
    invalidate(["features", `feature:${existing.id}`]);
    return { feature: updated, migratedFrom: null, linkedThreadCount: 0 };
  }

  const hostId = existing.hostId ?? (await pickHost([]));
  const oldRootPath = existing.rootPath;
  const container = await featuresFolderOf(hostId);
  const newRootPath = `${container}/${slugResolution.slug}`;
  store.recordContainer(container);

  let liveThreadIds: string[] = [];
  let draftEnvIds: string[] = [];
  let hasAnyDraftThread = false;
  if (oldRootPath !== null) {
    const environments = await bb.sdk.environments
      .list({ hostId, limit: 1_000 })
      .catch(() => []);
    const draftEnvs = environments.filter(
      (env) => typeof env.path === "string" && isWithinPath(oldRootPath, env.path),
    );
    draftEnvIds = draftEnvs.map((env) => env.id);
    if (draftEnvs.length > 0) {
      const threadLists = await Promise.all(
        draftEnvs.map(async (env) => {
          const [live, archived] = await Promise.all([
            bb.sdk.threads
              .list({ environmentId: env.id, archived: false, limit: 200 })
              .catch(() => []),
            bb.sdk.threads
              .list({ environmentId: env.id, archived: true, limit: 1 })
              .catch(() => []),
          ]);
          return { live, hasArchived: archived.length > 0 };
        }),
      );
      liveThreadIds = threadLists.flatMap((entry) => entry.live.map((thread) => thread.id));
      hasAnyDraftThread =
        liveThreadIds.length > 0 || threadLists.some((entry) => entry.hasArchived);
    }
  }

  if (oldRootPath !== null) {
    const migrated = await call<{ status: "ok" } | { status: "failed"; message: string }>(
      "migrateDraftFeatureDirectory",
      {
        oldDirectory: oldRootPath,
        newDirectory: newRootPath,
        name: nextName,
        previousSlug: existing.slug,
      },
      hostId,
      PROBE_TIMEOUT_MS,
    ).catch((error: unknown) => ({ status: "failed" as const, message: messageOf(error) }));
    if (migrated.status === "failed") {
      throw new FeatureError(migrated.message, "conflict");
    }
  } else {
    await ensureDirectory(newRootPath, hostId);
  }

  let linkedThreadCount = 0;
  for (const threadId of liveThreadIds) {
    if (store.linkThread({ featureId: existing.id, threadId, linkedBy: "agent" })) {
      linkedThreadCount += 1;
    }
  }

  const retainedDraftRoot = hasAnyDraftThread ? oldRootPath : null;
  if (
    !store.materialize(existing.id, {
      name: nextName,
      slug: slugResolution.slug,
      rootPath: newRootPath,
      draftRootPath: retainedDraftRoot,
    })
  ) {
    throw new FeatureError("Could not persist materialized feature state.", "unavailable");
  }

  if (!hasAnyDraftThread && oldRootPath !== null && oldRootPath !== newRootPath) {
    await call<{ status: string }>(
      "removeFeatureDirectory",
      { featureDirectory: oldRootPath },
      hostId,
      PROBE_TIMEOUT_MS,
    ).catch(() => ({ status: "kept" }));
    for (const environmentId of draftEnvIds) {
      await bb.sdk.environments.delete?.({ environmentId }).catch(() => undefined);
    }
  }

  await refresh();
  const updated = store.find(existing.id) ?? existing;
  await writeContext(updated, membersOf(updated.id));
  publish();
  invalidate(["features", `feature:${existing.id}`]);
  return {
    feature: updated,
    migratedFrom: oldRootPath,
    linkedThreadCount,
  };
}
