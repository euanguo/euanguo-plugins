import { StatusDot } from "@/components/inbox/family-status";
import { SegmentedBar } from "@/components/inbox/segmented-bar";
import {
  familyStatusPresentation,
  type FamilyStatusKind,
} from "@/lib/domain/family-status";
import type { SidebarSurface } from "@/lib/ui/view-state";

export interface FeaturesSwitchProps {
  readonly surface: SidebarSurface;
  readonly count: number;
  readonly featuresStatusKind: FamilyStatusKind | null;
  readonly projectsStatusKind: FamilyStatusKind | null;
  readonly panelId: string;
  readonly onChange: (surface: SidebarSurface) => void;
}

/**
 * Top-level `Features | Projects` segmented switcher carrying both the active
 * feature count and the dominant non-quiet status dot for each surface.
 */
export function FeaturesSwitch({
  surface,
  count,
  featuresStatusKind,
  projectsStatusKind,
  panelId,
  onChange,
}: FeaturesSwitchProps) {
  const featuresStatus =
    featuresStatusKind === null
      ? null
      : familyStatusPresentation(featuresStatusKind);
  const projectsStatus =
    projectsStatusKind === null
      ? null
      : familyStatusPresentation(projectsStatusKind);

  return (
    <SegmentedBar
      ariaLabel="What the sidebar lists"
      steadyLabel
      value={surface}
      onChange={onChange}
      items={[
        {
          value: "features",
          label: "Features",
          icon: "Puzzle",
          ariaControls: panelId,
          title:
            featuresStatus === null
              ? undefined
              : `Features (${featuresStatus.label}: ${featuresStatus.description})`,
          badge:
            count > 0 || featuresStatus !== null ? (
              <>
                {count > 0 ? (
                  <span className="tabular-nums opacity-70">{count}</span>
                ) : null}
                {featuresStatus !== null ? (
                  <span className="flex shrink-0 items-center">
                    <StatusDot status={featuresStatus} />
                  </span>
                ) : null}
              </>
            ) : undefined,
        },
        {
          value: "projects",
          label: "Projects",
          icon: "GridView",
          ariaControls: panelId,
          title:
            projectsStatus === null
              ? undefined
              : `Projects (${projectsStatus.label}: ${projectsStatus.description})`,
          badge:
            projectsStatus !== null ? (
              <span className="flex shrink-0 items-center">
                <StatusDot status={projectsStatus} />
              </span>
            ) : undefined,
        },
      ]}
    />
  );
}
