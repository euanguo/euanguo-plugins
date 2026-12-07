import { Suspense, lazy, useMemo, useState } from "react";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";

import type { FeatureHubSection } from "@/components/feature-hub/hub-tab-ref";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import type { Feature } from "@/lib/domain/features";

const FeatureHubModal = lazy(() =>
  import("@/components/feature-hub/feature-hub-modal").then((m) => ({
    default: m.FeatureHubModal,
  })),
);
const FeatureCreateDialog = lazy(() =>
  import("@/components/inbox/feature-create-dialog").then((m) => ({
    default: m.FeatureCreateDialog,
  })),
);
const FeatureEndDialog = lazy(() =>
  import("@/components/inbox/feature-end-dialog").then((m) => ({
    default: m.FeatureEndDialog,
  })),
);
const FeatureParkDialog = lazy(() =>
  import("@/components/inbox/feature-park-dialog").then((m) => ({
    default: m.FeatureParkDialog,
  })),
);
const FeaturePromoteDialog = lazy(() =>
  import("@/components/inbox/feature-promote-dialog").then((m) => ({
    default: m.FeaturePromoteDialog,
  })),
);

/**
 * Which feature dialog is open, and the dialogs themselves.
 *
 * Requirement, repository, and park workflows live in the canonical
 * FeatureHubModal; only instant create/rename/promote/finish/delete dialogs
 * remain separate.
 */
export type FeatureDialogState =
  | { readonly kind: "closed" }
  | { readonly kind: "create" }
  | {
      readonly kind: "hub";
      readonly featureId: string;
      readonly section?: FeatureHubSection;
      readonly directory?: string | null;
    }
  | { readonly kind: "rename"; readonly featureId: string }
  | {
      readonly kind: "promote";
      readonly environmentId: string;
      readonly workspaceLabel: string;
      readonly branch: string | null;
      readonly projectId: string;
    }
  | { readonly kind: "park"; readonly featureId: string }
  | { readonly kind: "finish"; readonly featureId: string }
  | { readonly kind: "delete"; readonly featureId: string };

export function useFeatureDialogs() {
  const [state, setState] = useState<FeatureDialogState>({ kind: "closed" });
  return {
    state,
    open: setState,
    close: () => setState({ kind: "closed" }),
  };
}

export function FeatureDialogs({
  state,
  api,
  projects,
  onClose,
  onCreated,
}: {
  state: FeatureDialogState;
  api: FeaturesApi;
  /** The repositories a feature can hold: every project but personal and Features. */
  projects: readonly PluginSidebarProject[];
  onClose: () => void;
  onCreated: (feature: Feature, startConversation: boolean) => void;
}) {
  const featureId =
    state.kind === "closed" || state.kind === "create" || state.kind === "promote"
      ? null
      : state.featureId;
  const feature = featureId === null ? null : (api.byId.get(featureId) ?? null);
  const existingNames = useMemo(() => api.features.map((item) => item.name), [api.features]);
  return (
    <Suspense fallback={null}>
      {state.kind === "create" ? (
        <FeatureCreateDialog
          open
          projects={projects}
          existingNames={existingNames}
          onClose={onClose}
          onCreate={api.create}
          onCreated={(created, start) => {
            onClose();
            onCreated(created, start);
          }}
        />
      ) : null}
      {state.kind === "hub" ? (
        <FeatureHubModal
          open
          featureId={state.featureId}
          initialSection={state.section}
          initialDirectory={state.directory}
          onClose={onClose}
        />
      ) : null}
      {state.kind === "rename" && feature !== null ? (
        <RenameDialog
          open
          title="Rename feature"
          subtitle={
            feature.phase === "draft"
              ? "Draft stays isolated until materialized; updates name and planned slug."
              : "The folder and existing worktree branches keep their path."
          }
          fieldLabel="Feature name"
          currentName={feature.name}
          maxLength={60}
          inputAriaLabel={`Rename ${feature.name}`}
          errorFallback="Could not rename the feature."
          onClose={onClose}
          onSubmit={(next) => api.rename(feature.id, next).then(() => undefined)}
        />
      ) : null}
      {state.kind === "promote" ? (
        <FeaturePromoteDialog
          open
          source={state}
          projects={projects}
          onPromote={api.promote}
          onPromoted={(promoted) => {
            onClose();
            onCreated(promoted, false);
          }}
          onClose={onClose}
        />
      ) : null}
      {state.kind === "park" && feature !== null ? (
        <FeatureParkDialog feature={feature} onPark={api.park} onClose={onClose} />
      ) : null}
      {(state.kind === "finish" || state.kind === "delete") && feature !== null ? (
        <FeatureEndDialog mode={state.kind} feature={feature} onClose={onClose} />
      ) : null}
    </Suspense>
  );
}
