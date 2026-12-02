import type { ReactNode } from "react";
import { Icon } from "@bb-ui/icon";
import {
  SIDEBAR_MODE_SHORT_LABELS,
  type SidebarMode,
} from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  type SidebarSectionId,
  type SidebarSectionToken,
} from "@/lib/domain/sidebar-section-layout";
import { cn } from "@/lib/ui/utils";

export type PreviewGroupTabId = "all" | "work" | "personal";

export interface PreviewPinnedDemoItem {
  readonly id: string;
  readonly group: Exclude<PreviewGroupTabId, "all">;
  readonly title: string;
  readonly dotColor: string;
  readonly timeText: string;
}

const PREVIEW_PINNED_ITEMS: readonly PreviewPinnedDemoItem[] = [
  {
    id: "pin-work",
    group: "work",
    title: "Release CI cache audit",
    dotColor: "var(--harbor-status-working)",
    timeText: "2m",
  },
  {
    id: "pin-personal",
    group: "personal",
    title: "Side project landing polish",
    dotColor: "var(--harbor-status-unread)",
    timeText: "14m",
  },
];

function highlightRing(
  highlightedSection: SidebarSectionId | null | undefined,
  target: SidebarSectionId,
): string {
  return highlightedSection === target
    ? "ring-1 ring-primary bg-primary/8 rounded-md transition-colors"
    : "";
}

function PreviewFeaturesBar({
  surface,
  onSurfaceChange,
  highlighted,
}: {
  readonly surface: "features" | "projects";
  readonly onSurfaceChange: (next: "features" | "projects") => void;
  readonly highlighted: boolean;
}) {
  return (
    <div
      className={cn(
        "grid grid-cols-2 gap-0.5 rounded-md bg-muted/40 p-0.5 text-2xs",
        highlighted && "ring-1 ring-primary bg-primary/10",
      )}
    >
      <button
        type="button"
        onClick={() => onSurfaceChange("features")}
        className={cn(
          "flex h-6 items-center justify-center gap-1 rounded px-1.5 font-medium transition-colors",
          surface === "features"
            ? "bg-sidebar-accent text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Icon name="Puzzle" className="size-3" aria-hidden />
        <span>Features</span>
        <span className="tabular-nums opacity-70">2</span>
      </button>
      <button
        type="button"
        onClick={() => onSurfaceChange("projects")}
        className={cn(
          "flex h-6 items-center justify-center gap-1 rounded px-1.5 font-medium transition-colors",
          surface === "projects"
            ? "bg-sidebar-accent text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Icon name="GridView" className="size-3" aria-hidden />
        <span>Projects</span>
      </button>
    </div>
  );
}

function PreviewPinnedBlock({
  activeTab,
  form,
  highlighted,
}: {
  readonly activeTab: PreviewGroupTabId;
  readonly form: string | null;
  readonly highlighted: boolean;
}) {
  const items =
    form === "active-group" && activeTab !== "all"
      ? PREVIEW_PINNED_ITEMS.filter((item) => item.group === activeTab)
      : PREVIEW_PINNED_ITEMS;
  if (items.length === 0) return null;

  return (
    <div
      data-preview-section="pinned"
      className={cn("space-y-0.5 px-1 py-1", highlighted && "ring-1 ring-primary bg-primary/8 rounded-md")}
    >
      <div className="flex items-center gap-1.5 px-1 text-2xs font-medium text-muted-foreground/75">
        <span>Pinned</span>
        <span className="h-px flex-1 bg-border/60" />
        <span className="tabular-nums">{items.length}</span>
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-foreground"
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: item.dotColor }}
          />
          <Icon name="Pin" className="size-2.5 shrink-0 text-muted-foreground/70" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className="text-2xs tabular-nums text-muted-foreground">
            {item.timeText}
          </span>
        </div>
      ))}
    </div>
  );
}

function PreviewGroupTabs({
  activeTab,
  onSelectTab,
  showManage,
  showBulkSelect,
  highlighted,
}: {
  readonly activeTab: PreviewGroupTabId;
  readonly onSelectTab: (next: PreviewGroupTabId) => void;
  readonly showManage: boolean;
  readonly showBulkSelect: boolean;
  readonly highlighted: boolean;
}) {
  return (
    <div
      data-preview-section="groupTabs"
      className={cn(
        "flex items-center justify-between gap-1 py-1",
        highlighted && "ring-1 ring-primary bg-primary/8 rounded-md px-1",
      )}
    >
      <div className="flex min-w-0 items-center gap-0.5 text-2xs">
        {(
          [
            { id: "all", label: "All", dot: null },
            { id: "work", label: "Work", dot: "var(--harbor-status-working)" },
            { id: "personal", label: "Personal", dot: "var(--harbor-status-unread)" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded px-1.5 transition-colors",
                active
                  ? "bg-sidebar-accent font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              {tab.dot ? (
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: tab.dot }}
                />
              ) : null}
            </button>
          );
        })}
        {showManage ? (
          <Icon name="Folder" className="ml-0.5 size-3 text-muted-foreground/70" aria-hidden />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
        <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
        {showBulkSelect ? <Icon name="ListTodo" className="size-3.5" aria-hidden /> : null}
      </div>
    </div>
  );
}

function PreviewModeBar({
  sidebarMode,
  compact,
  onChangeMode,
  highlighted,
  position,
}: {
  readonly sidebarMode: SidebarMode;
  readonly compact: boolean;
  readonly onChangeMode?: (mode: SidebarMode) => void;
  readonly highlighted: boolean;
  readonly position: "top" | "bottom" | "inline";
}) {
  return (
    <div
      data-preview-section="modeSwitcher"
      className={cn(
        "grid grid-cols-3 gap-0.5 px-1",
        compact ? "py-0.5" : "py-1",
        position === "bottom" && "border-t border-border/60",
        position === "top" && "border-b border-border/60",
        highlighted && "ring-1 ring-primary bg-primary/10 rounded",
      )}
    >
      {(["threads", "workspaces", "focus"] as const).map((mode) => {
        const active = sidebarMode === mode;
        return (
          <button
            key={mode}
            type="button"
            onClick={() => onChangeMode?.(mode)}
            className={cn(
              "flex items-center justify-center rounded text-2xs transition-colors",
              compact ? "h-5" : "h-6",
              active
                ? "bg-sidebar-accent font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {SIDEBAR_MODE_SHORT_LABELS[mode]}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Renders the full vertical macro anatomy inside Live Studio Preview using the
 * exact `sidebarSectionLayout` zone order (`top`, `before`, main list, `after`, `bottom`).
 */
export function SidebarPreviewShell({
  preferences,
  sidebarMode,
  previewSurface,
  onPreviewSurfaceChange,
  previewTab,
  onPreviewTabChange,
  onChangeSidebarMode,
  highlightedSection,
  children,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly previewSurface: "features" | "projects";
  readonly onPreviewSurfaceChange: (next: "features" | "projects") => void;
  readonly previewTab: PreviewGroupTabId;
  readonly onPreviewTabChange: (next: PreviewGroupTabId) => void;
  readonly onChangeSidebarMode?: (mode: SidebarMode) => void;
  readonly highlightedSection?: SidebarSectionId | null;
  readonly children: ReactNode;
}) {
  const layout = preferences.sidebarSectionLayout;
  const featuresVisible = isSidebarSectionVisible(layout, "featuresSwitch");
  const effectiveSurface = featuresVisible ? previewSurface : "projects";
  const groupTabsVisible = isSidebarSectionVisible(layout, "groupTabs");
  const showFallbackBar =
    effectiveSurface === "projects" &&
    (!groupTabsVisible || findSidebarSectionPlacement(layout, "groupTabs").zone === "hidden");

  const renderZoneTokens = (
    zone: "top" | "before" | "after" | "bottom",
    tokens: readonly SidebarSectionToken[],
  ) =>
    tokens.map((token) => {
      const highlighted = highlightedSection === token.id;
      switch (token.id) {
        case "featuresSwitch":
          return (
            <PreviewFeaturesBar
              key={token.id}
              surface={effectiveSurface}
              onSurfaceChange={onPreviewSurfaceChange}
              highlighted={highlighted}
            />
          );
        case "pinned":
          if (effectiveSurface !== "projects" || sidebarMode === "workspaces") {
            return null;
          }
          return (
            <PreviewPinnedBlock
              key={token.id}
              activeTab={previewTab}
              form={token.form}
              highlighted={highlighted}
            />
          );
        case "groupTabs":
          if (effectiveSurface !== "projects") return null;
          return (
            <PreviewGroupTabs
              key={token.id}
              activeTab={previewTab}
              onSelectTab={onPreviewTabChange}
              showManage={preferences.showGroupManageButton}
              showBulkSelect={preferences.showBulkSelectButton}
              highlighted={highlighted}
            />
          );
        case "working":
          if (effectiveSurface !== "projects" || sidebarMode !== "threads") {
            return null;
          }
          return (
            <div
              key={token.id}
              data-preview-section="working"
              className={cn(
                "px-1 py-1 text-2xs text-muted-foreground",
                highlightRing(highlightedSection, "working"),
              )}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Icon name="ChevronDown" className="size-3 opacity-70" aria-hidden />
                <span>Active</span>
                <span className="h-px flex-1 bg-border/60" />
                <span className="tabular-nums">2</span>
              </div>
            </div>
          );
        case "snoozed":
          return (
            <div
              key={token.id}
              data-preview-section="snoozed"
              className={cn(
                "flex items-center gap-1.5 px-1.5 py-1 text-2xs text-muted-foreground",
                highlightRing(highlightedSection, "snoozed"),
              )}
            >
              <Icon name="ChevronRight" className="size-3 opacity-70" aria-hidden />
              <span>Snoozed</span>
              <span className="h-px flex-1 bg-border/50" />
              <span className="tabular-nums">2</span>
            </div>
          );
        case "settled":
          return (
            <div
              key={token.id}
              data-preview-section="settled"
              className={cn(
                "flex items-center gap-1.5 px-1.5 py-1 text-2xs text-muted-foreground",
                highlightRing(highlightedSection, "settled"),
              )}
            >
              <Icon name="ChevronRight" className="size-3 opacity-70" aria-hidden />
              <span>Settled</span>
              <span className="h-px flex-1 bg-border/50" />
              <span className="tabular-nums">12</span>
            </div>
          );
        case "modeSwitcher":
          return (
            <PreviewModeBar
              key={token.id}
              sidebarMode={sidebarMode}
              compact={token.form === "compact"}
              onChangeMode={onChangeSidebarMode}
              highlighted={highlighted}
              position={
                zone === "bottom" ? "bottom" : zone === "top" ? "top" : "inline"
              }
            />
          );
        default:
          return null;
      }
    });

  return (
    <div className="flex flex-col gap-1">
      {renderZoneTokens("top", layout.top)}
      {showFallbackBar ? (
        <div
          data-preview-section="compact-toolbar"
          className="flex h-7 items-center justify-between px-1 text-2xs text-muted-foreground"
        >
          <span className="font-medium">
            {SIDEBAR_MODE_SHORT_LABELS[sidebarMode]}
          </span>
          <span className="inline-flex items-center gap-1">
            <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
            {preferences.showBulkSelectButton ? (
              <Icon name="ListTodo" className="size-3" aria-hidden />
            ) : null}
          </span>
        </div>
      ) : null}
      {renderZoneTokens("before", layout.before)}
      {effectiveSurface === "features" ? (
        <div className="space-y-1.5 rounded-md border border-border/50 bg-muted/20 p-2 text-xs">
          <div className="flex items-center justify-between font-medium text-foreground">
            <span>Checkout & Notification Refresh</span>
            {preferences.featureRowIcons.repoCount ? (
              <span className="rounded bg-muted px-1 text-2xs text-muted-foreground">
                2 repos
              </span>
            ) : null}
          </div>
          <div className="text-2xs text-muted-foreground">
            acme-app · sample-portal · 2 running
          </div>
        </div>
      ) : (
        children
      )}
      {renderZoneTokens("after", layout.after)}
      {renderZoneTokens("bottom", layout.bottom)}
    </div>
  );
}
