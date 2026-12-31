import type { ComponentProps, ReactNode } from "react";
import { BotsSection } from "@/components/inbox/bots-section";
import { FeaturesSwitch } from "@/components/inbox/features-switch";
import { GroupTabs } from "@/components/inbox/group-tabs";
import { CHROME_EDGE_CLASS } from "@/components/inbox/inbox-layout";
import { ParkedShelf } from "@/components/inbox/parked-shelf";
import { PinnedSection } from "@/components/inbox/pinned-section";
import { SegmentedBar } from "@/components/inbox/segmented-bar";
import { WorkingSection } from "@/components/inbox/working-section";
import type { FamilyStatusKind } from "@/lib/domain/family-status";
import type { WorkingEntry } from "@/lib/domain/focus-view";
import {
  SIDEBAR_MODE_LABELS,
  SIDEBAR_MODE_SHORT_LABELS,
  type SidebarMode,
} from "@/lib/domain/organization";
import type {
  SidebarSectionToken,
  SidebarSectionZone,
} from "@/lib/domain/sidebar-section-layout";
import type { SidebarSurface } from "@/lib/ui/view-state";
import { cn } from "@/lib/ui/utils";

export interface InboxMacroSlots {
  readonly projectsSurface: boolean;
  readonly threadSelectionAllowed: boolean;
  readonly firstLevel: SidebarMode;
  readonly featuresSwitch: {
    readonly visible: boolean;
    readonly surface: SidebarSurface;
    readonly count: number;
    readonly featuresStatusKind: FamilyStatusKind | null;
    readonly projectsStatusKind: FamilyStatusKind | null;
    readonly panelId: string;
    readonly onChange: (surface: SidebarSurface) => void;
  };
  readonly pinned: ComponentProps<typeof PinnedSection>;
  readonly groupTabs: {
    readonly visible: boolean;
    readonly props: Omit<ComponentProps<typeof GroupTabs>, "children">;
    readonly children: ReactNode;
  };
  readonly bots: ComponentProps<typeof BotsSection>;
  readonly working: {
    readonly entries: readonly WorkingEntry[];
  };
  readonly snoozed: {
    readonly visible: boolean;
    readonly props: ComponentProps<typeof ParkedShelf>;
  };
  readonly settled: {
    readonly visible: boolean;
    readonly props: ComponentProps<typeof ParkedShelf>;
  };
  readonly modeSwitcher: {
    readonly value: SidebarMode;
    readonly onChange: (mode: SidebarMode) => void;
  };
}

function isStickyChromeZone(zone: SidebarSectionZone): boolean {
  return zone === "top" || zone === "bottom";
}

function StickyListWrapper({
  zone,
  maxHeightClass,
  children,
}: {
  readonly zone: SidebarSectionZone;
  readonly maxHeightClass: string;
  readonly children: ReactNode;
}) {
  if (!isStickyChromeZone(zone)) {
    return <div className="mb-1">{children}</div>;
  }
  return (
    <div
      className={cn(
        "shrink-0 overflow-x-hidden overflow-y-auto",
        maxHeightClass,
        zone === "top" ? "pb-1.5" : "border-t border-sidebar-border/60 py-1",
        CHROME_EDGE_CLASS,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Unified macro section slot renderer shared across sticky `top`/`bottom` docks
 * and scrollable `before`/`after` list zones.
 */
export function InboxSectionList({
  zone,
  tokens,
  slots,
}: {
  readonly zone: Exclude<SidebarSectionZone, "hidden">;
  readonly tokens: readonly SidebarSectionToken[];
  readonly slots: InboxMacroSlots;
}) {
  const sticky = isStickyChromeZone(zone);

  return (
    <>
      {tokens.map((token) => {
        switch (token.id) {
          case "featuresSwitch": {
            if (!slots.featuresSwitch.visible) return null;
            return (
              <div
                key={token.id}
                data-harbor-section="featuresSwitch"
                className={sticky ? undefined : "-mx-1.5 mb-1"}
              >
                <FeaturesSwitch
                  surface={slots.featuresSwitch.surface}
                  count={slots.featuresSwitch.count}
                  featuresStatusKind={slots.featuresSwitch.featuresStatusKind}
                  projectsStatusKind={slots.featuresSwitch.projectsStatusKind}
                  panelId={slots.featuresSwitch.panelId}
                  onChange={slots.featuresSwitch.onChange}
                />
              </div>
            );
          }

          case "pinned": {
            if (
              !slots.projectsSurface ||
              !slots.threadSelectionAllowed ||
              slots.pinned.pinned.length === 0
            ) {
              return null;
            }
            return (
              <div key={token.id} data-harbor-section="pinned">
                <StickyListWrapper zone={zone} maxHeightClass="max-h-[38vh]">
                  <PinnedSection {...slots.pinned} />
                </StickyListWrapper>
              </div>
            );
          }

          case "groupTabs": {
            if (!slots.projectsSurface || !slots.groupTabs.visible) {
              return null;
            }
            return (
              <div
                key={token.id}
                data-harbor-section="groupTabs"
                className={sticky ? "shrink-0" : "-mx-1.5 mb-1 shrink-0"}
              >
                <GroupTabs {...slots.groupTabs.props}>
                  {slots.groupTabs.children}
                </GroupTabs>
              </div>
            );
          }

          case "bots": {
            if (
              slots.firstLevel === "focus" ||
              slots.bots.entries.length === 0
            ) {
              return null;
            }
            return (
              <div key={token.id} data-harbor-section="bots">
                <StickyListWrapper zone={zone} maxHeightClass="max-h-[34vh]">
                  <BotsSection {...slots.bots} />
                </StickyListWrapper>
              </div>
            );
          }

          case "working": {
            if (
              !slots.projectsSurface ||
              slots.firstLevel !== "threads" ||
              slots.working.entries.length === 0
            ) {
              return null;
            }
            return (
              <div key={token.id} data-harbor-section="working">
                <StickyListWrapper zone={zone} maxHeightClass="max-h-[34vh]">
                  <WorkingSection entries={slots.working.entries} />
                </StickyListWrapper>
              </div>
            );
          }

          case "snoozed": {
            if (!slots.snoozed.visible) return null;
            return (
              <div key={token.id} data-harbor-section="snoozed">
                <StickyListWrapper zone={zone} maxHeightClass="max-h-[32vh]">
                  <ParkedShelf {...slots.snoozed.props} />
                </StickyListWrapper>
              </div>
            );
          }

          case "settled": {
            if (!slots.settled.visible) return null;
            return (
              <div key={token.id} data-harbor-section="settled">
                <StickyListWrapper zone={zone} maxHeightClass="max-h-[32vh]">
                  <ParkedShelf {...slots.settled.props} />
                </StickyListWrapper>
              </div>
            );
          }

          case "modeSwitcher": {
            return (
              <div
                key={token.id}
                data-harbor-section="modeSwitcher"
                className={sticky ? undefined : "-mx-1.5 my-1"}
              >
                <SegmentedBar<SidebarMode>
                  ariaLabel="Organize the sidebar by"
                  compact={token.form === "compact"}
                  className={cn(
                    zone === "bottom" && "border-t border-sidebar-border/70",
                    zone === "top" && "border-b border-sidebar-border/60",
                    !sticky && "rounded-md border border-sidebar-border/60",
                  )}
                  value={slots.modeSwitcher.value}
                  onChange={slots.modeSwitcher.onChange}
                  items={[
                    {
                      value: "threads",
                      label: SIDEBAR_MODE_SHORT_LABELS.threads,
                      icon: "Layers",
                      title: SIDEBAR_MODE_LABELS.threads,
                    },
                    {
                      value: "workspaces",
                      label: SIDEBAR_MODE_SHORT_LABELS.workspaces,
                      icon: "FolderGit",
                      title: SIDEBAR_MODE_LABELS.workspaces,
                    },
                    {
                      value: "focus",
                      label: SIDEBAR_MODE_SHORT_LABELS.focus,
                      icon: "Target",
                      title: SIDEBAR_MODE_LABELS.focus,
                    },
                  ]}
                />
              </div>
            );
          }
          default:
            return null;
        }
      })}
    </>
  );
}
