import type Database from "better-sqlite3";

import {
  createFeatureDispatchStore,
  FEATURE_DISPATCH_POLICY_MIGRATION,
  type FeatureDispatchStore,
} from "./feature-dispatch-store.ts";
import { createFeatureMetaStore, FEATURE_META_MIGRATIONS, type FeatureMetaStore } from "./feature-meta-store.ts";
import { FEATURE_PRESET_MIGRATION } from "./feature-preset-store.ts";
import {
  createFeatureRefLinkStore,
  FEATURE_REF_LINK_MIGRATION,
  type FeatureRefLinkStore,
} from "./feature-ref-link-store.ts";
import {
  FEATURE_BRANCH_MIGRATION,
  FEATURE_CONTAINER_MIGRATION,
  FEATURE_LABEL_MIGRATION,
  FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
  FEATURE_MIGRATION,
  FEATURE_PARK_MIGRATIONS,
  FEATURE_ROOT_CHOICE_MIGRATION,
  FEATURE_THREAD_LINK_INDEX_MIGRATION,
  FEATURE_THREAD_LINK_MIGRATION,
  createFeatureStore,
  type FeatureStore,
} from "./feature-store.ts";

/**
 * The Harbor v1 feature migration slice embedded inside `HARBOR_MIGRATIONS`.
 *
 * Never reorder or append inside this slice directly — `HARBOR_MIGRATIONS` in
 * `server.ts` pins exact migration indices for installed databases.
 */
export const FEATURE_REPOSITORY_MIGRATIONS = [
  FEATURE_MIGRATION,
  FEATURE_LABEL_MIGRATION,
  FEATURE_BRANCH_MIGRATION,
  FEATURE_ROOT_CHOICE_MIGRATION,
  FEATURE_CONTAINER_MIGRATION,
  ...FEATURE_META_MIGRATIONS,
  ...FEATURE_PARK_MIGRATIONS,
  FEATURE_REF_LINK_MIGRATION,
  FEATURE_PRESET_MIGRATION,
] as const;

/**
 * Complete feature schema including appended thread-link and dispatch-policy
 * tables, for standalone store tests and fresh databases.
 */
export const ALL_FEATURE_MIGRATIONS = [
  ...FEATURE_REPOSITORY_MIGRATIONS,
  FEATURE_THREAD_LINK_MIGRATION,
  FEATURE_THREAD_LINK_INDEX_MIGRATION,
  FEATURE_DISPATCH_POLICY_MIGRATION,
  ...FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
] as const;

export interface FeatureRepository
  extends Omit<FeatureStore, "remove">,
    FeatureMetaStore {
  readonly refLinks: FeatureRefLinkStore;
  readonly dispatch: FeatureDispatchStore;
  remove(featureId: string): boolean;
}

export function createFeatureRepository(
  db: Database.Database,
  metaStore: FeatureMetaStore = createFeatureMetaStore(db),
  refLinks: FeatureRefLinkStore = createFeatureRefLinkStore(db),
  store: FeatureStore = createFeatureStore(db),
  dispatch: FeatureDispatchStore = createFeatureDispatchStore(db),
): FeatureRepository {
  const remove: FeatureRepository["remove"] = (featureId) => {
    return db.transaction(() => {
      if (store.find(featureId) === undefined) return false;
      metaStore.deleteForFeature(featureId);
      refLinks.deleteForFeature(featureId);
      dispatch.deleteForFeature(featureId);
      return store.remove(featureId);
    })();
  };

  return {
    ...store,
    refLinks,
    dispatch,
    remove,
    ...metaStore,
  };
}
