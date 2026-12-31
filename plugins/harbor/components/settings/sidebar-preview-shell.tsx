import type { ReactNode } from "react";
import { Icon } from "@bb-ui/icon";
import { SIDEBAR_MODE_SHORT_LABELS, type SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  type SidebarSectionId,
  type SidebarSectionToken,
} from "@/lib/domain/sidebar-section-layout";
import { cn } from "@/lib/ui/utils";

export type PreviewGroupTabId = "all" | "work" | "personal";

const PINNED_ITEMS = [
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
] as const;

const PREVIEW_TABS = [
  { id: "all" as const, label: "All", dot: null },
  { id: "work" as const, label: "Work", dot: "var(--harbor-status-working)" },
  { id: "personal" as const, label: "Personal", dot: "var(--harbor-status-unread)" },
];

const ringIf = (
  highlightedSection: SidebarSectionId | null | undefined,
  target: SidebarSectionId,
  padded = false,
) =>
  highlightedSection === target
    ? cn("ring-1 ring-primary bg-primary/8 rounded-md transition-colors", padded && "px-1")
    : "";

function PreviewFoldableShelf({
  section,
  label,
  count,
  highlightedSection,
}: {
  readonly section: "snoozed" | "settled";
  readonly label: string;
  readonly count: number;
  readonly highlightedSection?: SidebarSectionId | null;
}) {
  return (
    <div
      data-preview-section={section}
      className={cn(
        "flex items-center gap-1.5 px-1.5 py-1 text-2xs text-muted-foreground",
        ringIf(highlightedSection, section),
      )}
    >
      <Icon name="ChevronRight" className="size-3 opacity-70" aria-hidden />
      <span>{label}</span>
      <span className="h-px flex-1 bg-border/50" />
      <span className="tabular-nums">{count}</span>
    </div>
  );
}

/** Renders the macro vertical anatomy inside Live Studio Preview from `sidebarSectionLayout`. */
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
  const effectiveSurface = isSidebarSectionVisible(layout, "featuresSwitch")
    ? previewSurface
    : "projects";
  const showFallbackBar =
    effectiveSurface === "projects" &&
    (!isSidebarSectionVisible(layout, "groupTabs") ||
      findSidebarSectionPlacement(layout, "groupTabs").zone === "hidden");
  const effectivePreviewTab =
    preferences.hideAllGroupTabWhenGrouped && previewTab === "all" ? "work" : previewTab;
  const visiblePreviewTabs = preferences.hideAllGroupTabWhenGrouped
    ? PREVIEW_TABS.filter((tab) => tab.id !== "all")
    : PREVIEW_TABS;

  const renderZoneTokens = (
    zone: "top" | "before" | "after" | "bottom",
    tokens: readonly SidebarSectionToken[],
  ) =>
    tokens.map((token) => {
      switch (token.id) {
        case "featuresSwitch":
          return (
            <div
              key={token.id}
              className={cn(
                "grid grid-cols-2 gap-0.5 rounded-md bg-muted/40 p-0.5 text-2xs",
                ringIf(highlightedSection, "featuresSwitch"),
              )}
            >
              {(["features", "projects"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onPreviewSurfaceChange(s)}
                  className={cn(
                    "flex h-6 items-center justify-center gap-1 rounded px-1.5 font-medium transition-colors",
                    effectiveSurface === s
                      ? "bg-sidebar-accent text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon
                    name={s === "features" ? "Puzzle" : "GridView"}
                    className="size-3"
                    aria-hidden
                  />
                  <span>{s === "features" ? "Features" : "Projects"}</span>
                  {s === "features" ? <span className="tabular-nums opacity-70">2</span> : null}
                </button>
              ))}
            </div>
          );
        case "pinned": {
          if (effectiveSurface !== "projects" || sidebarMode === "workspaces") return null;
          const items =
            token.form === "active-group" && effectivePreviewTab !== "all"
              ? PINNED_ITEMS.filter((i) => i.group === effectivePreviewTab)
              : PINNED_ITEMS;
          if (items.length === 0) return null;
          return (
            <div
              key={token.id}
              data-preview-section="pinned"
              className={cn("space-y-0.5 px-1 py-1", ringIf(highlightedSection, "pinned"))}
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
                  <Icon
                    name="Pin"
                    className="size-2.5 shrink-0 text-muted-foreground/70"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="text-2xs tabular-nums text-muted-foreground">
                    {item.timeText}
                  </span>
                </div>
              ))}
            </div>
          );
        }
        case "groupTabs":
          if (effectiveSurface !== "projects") return null;
          return (
            <div
              key={token.id}
              data-preview-section="groupTabs"
              className={cn(
                "flex items-center justify-between gap-1 py-1",
                ringIf(highlightedSection, "groupTabs", true),
              )}
            >
              <div className="flex min-w-0 items-center gap-0.5 text-2xs">
                {visiblePreviewTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onPreviewTabChange(tab.id)}
                    className={cn(
                      "inline-flex h-6 items-center gap-1 rounded px-1.5 transition-colors",
                      effectivePreviewTab === tab.id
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
                ))}
                {preferences.showGroupManageButton ? (
                  <Icon
                    name="Folder"
                    className="ml-0.5 size-3 text-muted-foreground/70"
                    aria-hidden
                  />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
                <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
                {preferences.showBulkSelectButton ? (
                  <Icon name="ListTodo" className="size-3.5" aria-hidden />
                ) : null}
              </div>
            </div>
          );
        case "bots":
          if (sidebarMode === "focus") return null;
          return (
            <div
              key={token.id}
              data-preview-section="bots"
              className={cn(
                "px-1 py-1 text-2xs text-muted-foreground",
                ringIf(highlightedSection, "bots"),
              )}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Icon name="ChevronDown" className="size-3 opacity-70" aria-hidden />
                <Icon name="Bot" className="size-3 opacity-75" aria-hidden />
                <span>Bots</span>
                <span className="h-px flex-1 bg-border/60" />
                <span className="tabular-nums">
                  {token.form === "active-group" && effectivePreviewTab !== "all" ? 1 : 2}
                </span>
              </div>
            </div>
          );
        case "working":
          if (effectiveSurface !== "projects" || sidebarMode !== "threads") return null;
          return (
            <div
              key={token.id}
              data-preview-section="working"
              className={cn(
                "px-1 py-1 text-2xs text-muted-foreground",
                ringIf(highlightedSection, "working"),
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
            <PreviewFoldableShelf
              key={token.id}
              section="snoozed"
              label="Snoozed"
              count={2}
              highlightedSection={highlightedSection}
            />
          );
        case "settled":
          return (
            <PreviewFoldableShelf
              key={token.id}
              section="settled"
              label="Settled"
              count={12}
              highlightedSection={highlightedSection}
            />
          );
        case "modeSwitcher":
          return (
            <div
              key={token.id}
              data-preview-section="modeSwitcher"
              className={cn(
                "grid grid-cols-3 gap-0.5 px-1",
                token.form === "compact" ? "py-0.5" : "py-1",
                zone === "bottom" && "border-t border-border/60",
                zone === "top" && "border-b border-border/60",
                ringIf(highlightedSection, "modeSwitcher"),
              )}
            >
              {(["threads", "workspaces", "focus"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeSidebarMode?.(mode)}
                  className={cn(
                    "flex items-center justify-center rounded text-2xs transition-colors",
                    token.form === "compact" ? "h-5" : "h-6",
                    sidebarMode === mode
                      ? "bg-sidebar-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {SIDEBAR_MODE_SHORT_LABELS[mode]}
                </button>
              ))}
            </div>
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
          <span className="font-medium">{SIDEBAR_MODE_SHORT_LABELS[sidebarMode]}</span>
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
              <span className="rounded bg-muted px-1 text-2xs text-muted-foreground">2 repos</span>
            ) : null}
          </div>
          <div className="text-2xs text-muted-foreground">acme-app · sample-portal · 2 running</div>
        </div>
      ) : (
        children
      )}
      {renderZoneTokens("after", layout.after)}
      {renderZoneTokens("bottom", layout.bottom)}
    </div>
  );
}
