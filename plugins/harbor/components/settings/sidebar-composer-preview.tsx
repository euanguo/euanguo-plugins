import { useState } from "react";
import { Icon } from "@bb-ui/icon";
import {
  ChangeCounts,
  HostDeviceBadge,
} from "@/components/inbox/row-metadata";
import "@/components/inbox/sidebar-geometry.css";
import {
  type PreviewBlockCategory,
  PreviewHotspot,
  PreviewProjectBadge,
  PreviewStatusIndicator,
  PreviewThreadRow,
  PreviewZoneWrapper,
  nextInCycle,
  previewLocationText,
} from "@/components/settings/sidebar-preview-elements";
import type { SettingsSetter } from "@/components/ui/settings-row";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import {
  type HarborPreferences,
  harborPreferenceStyle,
} from "@/lib/domain/preferences";
import { automaticProjectColor } from "@/lib/domain/project-colors";
import {
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
} from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";

export type { PreviewBlockCategory };

/**
 * Interactive Studio live preview with 1:1 readable sizing, inline mode/width
 * controls, optional direct-click inspect outlines, and zone jumping.
 */
export function SidebarRowPreview({
  preferences,
  sidebarMode,
  activeCategory,
  onSelectCategory,
  onChangeSidebarMode,
  setAppearance,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly activeCategory?: PreviewBlockCategory;
  readonly onSelectCategory?: (category: PreviewBlockCategory) => void;
  readonly onChangeSidebarMode?: (mode: SidebarMode) => void;
  readonly setAppearance?: SettingsSetter;
}) {
  const [previewWidth, setPreviewWidth] = useState<"desktop" | "mobile">(
    "desktop",
  );
  const [inspectBlocks, setInspectBlocks] = useState(false);
  const sampleColor = automaticProjectColor("acme-app");
  const secondaryColor = automaticProjectColor("sample-portal");
  const locationText = previewLocationText(preferences.worktreeLabel);
  const inWorktreeGroupPreview =
    sidebarMode === "threads" && preferences.worktreeGrouping === "always";

  return (
    <div
      data-testid="sidebar-row-preview"
      data-harbor-text-size={preferences.sidebarTextSize}
      style={harborPreferenceStyle(preferences)}
      className="rounded-xl border border-border/70 bg-muted/20 p-3.5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Live preview
          </span>
          {onChangeSidebarMode ? (
            <fieldset className="inline-flex items-center rounded-md border border-border/70 bg-background/80 p-0.5 text-xs">
              <legend className="sr-only">Preview layout mode</legend>
              {(["threads", "workspaces", "focus"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={sidebarMode === mode}
                  onClick={() => onChangeSidebarMode(mode)}
                  className={cn(
                    "rounded px-2 py-1 font-medium transition-colors",
                    sidebarMode === mode
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {SIDEBAR_MODE_LABELS[mode]}
                </button>
              ))}
            </fieldset>
          ) : (
            <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
              {SIDEBAR_MODE_LABELS[sidebarMode]} · {preferences.rowDensity}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {setAppearance ? (
            <button
              type="button"
              aria-pressed={inspectBlocks}
              title="Highlight clickable elements inside the preview so you can toggle them directly"
              onClick={() => setInspectBlocks((prev) => !prev)}
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                inspectBlocks
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border/70 bg-background/80 text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon name="Target" className="size-3.5" aria-hidden />
              <span>Edit blocks</span>
            </button>
          ) : null}

          <fieldset className="inline-flex items-center rounded-md border border-border/70 bg-background/80 p-0.5 text-xs">
            <legend className="sr-only">Preview width</legend>
            {(
              [
                { value: "desktop", label: "Desktop" },
                { value: "mobile", label: "Narrow" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={previewWidth === opt.value}
                onClick={() => setPreviewWidth(opt.value)}
                className={cn(
                  "rounded px-2 py-1 font-medium transition-colors",
                  previewWidth === opt.value
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </fieldset>
        </div>
      </div>

      {setAppearance ? (
        <p className="mb-2.5 text-xs text-muted-foreground">
          {inspectBlocks
            ? "Click any dashed badge, status mark, or chrome bar below to toggle or cycle it directly."
            : "Click a region to jump to its controls, or enable Edit blocks to toggle elements directly on the canvas."}
        </p>
      ) : null}

      <div
        data-harbor-preview-frame={previewWidth}
        className={cn(
          "space-y-2 rounded-lg border border-border/70 bg-background/95 p-2.5 transition-[max-width] duration-150",
          previewWidth === "mobile" ? "mx-auto max-w-[290px]" : "w-full",
        )}
      >
        <PreviewZoneWrapper
          zone="shell"
          label="Shell & Chrome"
          activeCategory={activeCategory}
          inspect={inspectBlocks}
          onSelectCategory={onSelectCategory}
        >
          {preferences.headerWorkspaceTabs !== "off" ? (
            <PreviewHotspot
              label={`Header workspace tabs: ${preferences.headerWorkspaceTabs} (click to cycle)`}
              inspect={inspectBlocks}
              onActivate={
                setAppearance
                  ? () =>
                      setAppearance({
                        headerWorkspaceTabs: nextInCycle(
                          HEADER_WORKSPACE_TABS_OPTIONS,
                          preferences.headerWorkspaceTabs,
                        ),
                      })
                  : undefined
              }
              className="flex w-full items-center gap-1.5 border-b border-border/50 pb-1.5 text-xs text-muted-foreground"
            >
              <Icon name="FolderGit" className="size-3.5 opacity-75" aria-hidden />
              <span className="rounded bg-muted/80 px-2 py-0.5 font-medium text-foreground">
                main
              </span>
              <span className="rounded px-2 py-0.5">sandbox</span>
              <span className="ml-auto font-mono text-2xs opacity-70">
                header: {preferences.headerWorkspaceTabs}
              </span>
            </PreviewHotspot>
          ) : null}

          {preferences.showFeaturesSurface !== "off" ? (
            <PreviewHotspot
              label={`Features cockpit: ${preferences.showFeaturesSurface} (click to cycle)`}
              inspect={inspectBlocks}
              onActivate={
                setAppearance
                  ? () =>
                      setAppearance({
                        showFeaturesSurface: nextInCycle(
                          FEATURES_SURFACE_MODES,
                          preferences.showFeaturesSurface,
                        ),
                      })
                  : undefined
              }
              className="flex w-full items-center gap-1 rounded-md bg-muted/60 p-1 text-xs"
            >
              <span className="flex-1 rounded px-2 py-1 text-center text-muted-foreground">
                Features
                {preferences.showFeaturesSurface === "auto" ? " · auto" : ""}
              </span>
              <span className="flex-1 rounded bg-background px-2 py-1 text-center font-medium text-foreground shadow-xs">
                Projects
              </span>
            </PreviewHotspot>
          ) : null}

          {preferences.showGroupTabs ? (
            <div className="flex items-center justify-between gap-1.5 text-xs text-muted-foreground">
              <div className="flex min-w-0 items-center gap-1">
                <PreviewHotspot
                  label="Click to toggle Group tabs strip"
                  inspect={inspectBlocks}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ showGroupTabs: false })
                      : undefined
                  }
                  className="flex items-center gap-1"
                >
                  <span className="rounded bg-sidebar-accent px-2 py-0.5 font-medium text-foreground">
                    All
                  </span>
                  <span className="rounded px-2 py-0.5">Core</span>
                  <span className="rounded px-2 py-0.5">Personal</span>
                </PreviewHotspot>
                {preferences.showGroupManageButton ? (
                  <PreviewHotspot
                    label="Click to hide Group manager button"
                    inspect={inspectBlocks}
                    onActivate={
                      setAppearance
                        ? () => setAppearance({ showGroupManageButton: false })
                        : undefined
                    }
                    className="p-1"
                  >
                    <Icon name="Edit" className="size-3 opacity-75" aria-hidden />
                  </PreviewHotspot>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
                {preferences.showBulkSelectButton ? (
                  <PreviewHotspot
                    label="Click to hide Bulk select button"
                    inspect={inspectBlocks}
                    onActivate={
                      setAppearance
                        ? () => setAppearance({ showBulkSelectButton: false })
                        : undefined
                    }
                    className="p-0.5"
                  >
                    <Icon name="ListTodo" className="size-3.5" aria-hidden />
                  </PreviewHotspot>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="font-medium">
                {SIDEBAR_MODE_LABELS[sidebarMode]}
              </span>
              <div className="flex items-center gap-1.5">
                <Icon name="SlidersHorizontal" className="size-3.5" aria-hidden />
                {preferences.showBulkSelectButton ? (
                  <Icon name="ListTodo" className="size-3.5" aria-hidden />
                ) : null}
              </div>
            </div>
          )}
        </PreviewZoneWrapper>

        {sidebarMode !== "focus" ? (
          <PreviewZoneWrapper
            zone="headers"
            label="Groups & Worktrees"
            activeCategory={activeCategory}
            inspect={inspectBlocks}
            onSelectCategory={onSelectCategory}
          >
            {preferences.showGroupHeaders ? (
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <PreviewHotspot
                  label="Click to toggle Group headers"
                  inspect={inspectBlocks}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ showGroupHeaders: false })
                      : undefined
                  }
                  className="flex items-center gap-1"
                >
                  {preferences.groupShowIcon ? (
                    <Icon name="Folder02" className="size-3.5 shrink-0" aria-hidden />
                  ) : null}
                  <span>Core</span>
                </PreviewHotspot>
                {preferences.groupShowRollup ? (
                  <PreviewHotspot
                    label="Click to hide Group counts"
                    inspect={inspectBlocks}
                    onActivate={
                      setAppearance
                        ? () => setAppearance({ groupShowRollup: false })
                        : undefined
                    }
                    className="ml-auto"
                  >
                    <span className="font-mono text-2xs opacity-80">
                      2 live · 3 repos
                    </span>
                  </PreviewHotspot>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <PreviewHotspot
                label={`Project badge: ${preferences.projectBadgeDisplay} (click to cycle)`}
                inspect={inspectBlocks}
                onActivate={
                  setAppearance
                    ? () =>
                        setAppearance({
                          projectBadgeDisplay: nextInCycle(
                            PROJECT_BADGE_DISPLAY_OPTIONS,
                            preferences.projectBadgeDisplay,
                          ),
                        })
                    : undefined
                }
              >
                <PreviewProjectBadge
                  mode={preferences.projectBadgeDisplay}
                  name="acme-app"
                  color={sampleColor}
                  autoIcons={preferences.autoProjectIcons}
                />
              </PreviewHotspot>
              <span className="truncate">acme-app</span>
              {preferences.projectShowRollup ? (
                <PreviewHotspot
                  label="Click to hide Project rollup badge"
                  inspect={inspectBlocks}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ projectShowRollup: false })
                      : undefined
                  }
                >
                  <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                    1 live
                  </span>
                </PreviewHotspot>
              ) : null}
              {preferences.projectShowQuickActions ? (
                <PreviewHotspot
                  label="Click to hide Project hover actions"
                  inspect={inspectBlocks}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ projectShowQuickActions: false })
                      : undefined
                  }
                  className="ml-auto p-0.5 text-muted-foreground"
                >
                  <Icon name="Plus" className="size-3.5" aria-hidden />
                </PreviewHotspot>
              ) : null}
            </div>

            {sidebarMode === "workspaces" ||
            preferences.worktreeGrouping === "always" ? (
              <div className="flex items-center gap-1.5 rounded-md bg-muted/45 px-2 py-1 text-xs text-muted-foreground">
                <PreviewStatusIndicator
                  mode={preferences.statusDisplay}
                  colorVar="var(--harbor-status-working)"
                  label="working"
                />
                <PreviewHotspot
                  label={
                    sidebarMode === "threads"
                      ? `Worktree hierarchy: ${preferences.worktreeGrouping} (click to cycle)`
                      : "Workspace row"
                  }
                  inspect={inspectBlocks}
                  onActivate={
                    setAppearance && sidebarMode === "threads"
                      ? () =>
                          setAppearance({
                            worktreeGrouping: nextInCycle(
                              WORKTREE_GROUPING_OPTIONS,
                              preferences.worktreeGrouping,
                            ),
                          })
                      : undefined
                  }
                  className="min-w-0 flex-1 justify-start"
                >
                  <span className="truncate font-mono">{locationText}</span>
                </PreviewHotspot>
                {preferences.workspaceShowThreadCount ? (
                  <PreviewHotspot
                    label="Click to hide Workspace thread count"
                    inspect={inspectBlocks}
                    onActivate={
                      setAppearance
                        ? () => setAppearance({ workspaceShowThreadCount: false })
                        : undefined
                    }
                  >
                    <span className="font-mono text-2xs">3</span>
                  </PreviewHotspot>
                ) : null}
                {preferences.rowHostDisplay !== "off" ? (
                  <HostDeviceBadge hostName="studio-desktop" remote />
                ) : null}
                {preferences.rowShowDiffCounts ? (
                  <ChangeCounts changes={{ insertions: 42, deletions: 8 }} />
                ) : null}
                {preferences.workspaceShowQuickActions ? (
                  <Icon name="Plus" className="size-3.5 opacity-70" aria-hidden />
                ) : null}
              </div>
            ) : null}
          </PreviewZoneWrapper>
        ) : null}

        <PreviewZoneWrapper
          zone="rows"
          label="Rows & Badges"
          activeCategory={activeCategory}
          inspect={inspectBlocks}
          onSelectCategory={onSelectCategory}
        >
          {sidebarMode === "focus" ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                <span>Needs you</span>
                <span className="h-px flex-1 bg-border/60" />
                <span className="tabular-nums">1</span>
              </div>
              <PreviewThreadRow
                preferences={preferences}
                setAppearance={setAppearance}
                inspect={inspectBlocks}
                title="Approve database migration lock"
                branch="fix/sync-daemon"
                statusKind="waiting"
                timeLabel="2m"
                remoteHostName="studio-desktop"
                diffCounts={{ insertions: 18, deletions: 4 }}
                prNumber={19}
                providerLabel="Claude"
                subagentCount={0}
                pinned={false}
                conflict
                showProject
                projectName="sample-portal"
                projectColor={secondaryColor}
                hasSubthread={false}
              />

              <div className="flex items-center gap-2 px-1 pt-0.5 text-xs font-medium text-muted-foreground">
                <span>Working</span>
                <span className="h-px flex-1 bg-border/60" />
                <span className="tabular-nums">1</span>
              </div>
              <PreviewThreadRow
                preferences={preferences}
                setAppearance={setAppearance}
                inspect={inspectBlocks}
                title="Add idempotent retry backoff to webhook worker"
                branch={locationText}
                statusKind="working"
                timeLabel="3m"
                remoteHostName="studio-desktop"
                diffCounts={{ insertions: 42, deletions: 8 }}
                prNumber={42}
                providerLabel="Codex"
                subagentCount={2}
                pinned
                conflict={false}
                showProject
                projectName="acme-app"
                projectColor={sampleColor}
                hasSubthread
              />

              <div className="flex items-center gap-2 px-1 pt-0.5 text-xs font-medium text-muted-foreground">
                <span>Unread</span>
                <span className="h-px flex-1 bg-border/60" />
                <span className="tabular-nums">1</span>
              </div>
              <PreviewThreadRow
                preferences={preferences}
                setAppearance={setAppearance}
                inspect={inspectBlocks}
                title="Review streaming parser benchmarks"
                branch="perf/stream"
                statusKind="unread"
                timeLabel="2h"
                remoteHostName={null}
                diffCounts={{ insertions: 0, deletions: 0 }}
                prNumber={null}
                providerLabel="Claude"
                subagentCount={0}
                pinned={false}
                conflict={false}
                showProject
                projectName="acme-app"
                projectColor={sampleColor}
                hasSubthread={false}
              />
            </div>
          ) : (
            <PreviewThreadRow
              preferences={preferences}
              setAppearance={setAppearance}
              inspect={inspectBlocks}
              title="Add idempotent retry backoff to webhook worker"
              branch={locationText}
              statusKind="working"
              timeLabel="3m"
              remoteHostName="studio-desktop"
              diffCounts={{ insertions: 42, deletions: 8 }}
              prNumber={42}
              providerLabel="Codex"
              subagentCount={2}
              pinned
              conflict={false}
              showProject={false}
              inWorktreeGroup={inWorktreeGroupPreview}
              projectName="acme-app"
              projectColor={sampleColor}
              hasSubthread
            />
          )}
        </PreviewZoneWrapper>

        {preferences.showModeSwitcher ? (
          <PreviewZoneWrapper
            zone="shell"
            label="Shell & Chrome"
            activeCategory={activeCategory}
            inspect={inspectBlocks}
            onSelectCategory={onSelectCategory}
          >
            <PreviewHotspot
              label="Click to hide Bottom mode bar"
              inspect={inspectBlocks}
              onActivate={
                setAppearance
                  ? () => setAppearance({ showModeSwitcher: false })
                  : undefined
              }
              className="flex w-full items-center justify-around border-t border-border/50 pt-1.5 text-xs text-muted-foreground"
            >
              {(["threads", "workspaces", "focus"] as const).map((mode) => (
                <span
                  key={mode}
                  className={cn(
                    "rounded px-2.5 py-1",
                    sidebarMode === mode &&
                      "bg-muted font-medium text-foreground",
                  )}
                >
                  {SIDEBAR_MODE_LABELS[mode]}
                </span>
              ))}
            </PreviewHotspot>
          </PreviewZoneWrapper>
        ) : null}
      </div>
    </div>
  );
}
