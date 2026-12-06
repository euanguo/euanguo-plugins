import { useMemo } from "react";
import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";

import { resolveThreadFeature } from "@/components/feature-hub/hub-tab-ref";
import { useFeatures } from "@/hooks/use-harbor-mutations";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";

export function useThreadFeature(
  environment: ExperimentalThreadTabProps["environment"],
  threadId?: string | null,
) {
  const api = useFeatures();
  const index = useWorkspaceIndex();

  const environmentId = environment?.id ?? null;
  const indexedKey =
    environmentId === null ? undefined : index.byEnvironmentId.get(environmentId);
  const indexedPath =
    indexedKey === undefined ? null : (index.byKey?.get(indexedKey)?.path ?? null);
  const environmentPath = indexedPath;

  const feature = useMemo(
    () =>
      resolveThreadFeature({
        threadId: threadId ?? null,
        environmentId,
        environmentPath,
        features: api.features,
        members: api.members,
        adoptions: api.adoptions,
        threadLinks: api.threadLinks,
      }),
    [
      api.adoptions,
      api.features,
      api.members,
      api.threadLinks,
      environmentId,
      environmentPath,
      threadId,
    ],
  );

  const members = useMemo(
    () =>
      feature === null
        ? []
        : api.members.filter((member) => member.featureId === feature.id),
    [api.members, feature],
  );

  const refLinks = useMemo(
    () =>
      feature === null
        ? []
        : api.refLinks.filter((link) => link.featureId === feature.id),
    [api.refLinks, feature],
  );

  return {
    feature,
    members,
    refLinks,
    api,
    environmentId,
    environmentPath,
  };
}

export function useFeatureHubVisible(props: ExperimentalThreadTabProps): boolean {
  const { feature } = useThreadFeature(props.environment, props.threadId);
  return feature !== null;
}
