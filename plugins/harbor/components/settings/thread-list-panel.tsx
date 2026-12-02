import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import {
  SidebarPresetSelector,
  SidebarRowPreview,
} from "@/components/settings/sidebar-composer-preview";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  type SettingsSetter,
  SettingsRowLabel,
  SettingsToggle,
} from "@/components/ui/settings-row";
import type { AppearanceValues } from "@/lib/domain/appearance";
import { MAX_PAGE_SIZE, MIN_PAGE_SIZE, resolvePageSize } from "@/lib/domain/paging";
import type { SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { resolveSidebarCapabilities } from "@/lib/domain/sidebar-presets";
import type { SidebarPresetId } from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";
import type { harborRpcContract } from "@/server/contract";

export interface ThreadListPanelProps {
  values: AppearanceValues;
  preferences: HarborPreferences;
  sidebarMode: SidebarMode;
  hostCount?: number;
  setSidebarMode: (mode: SidebarMode) => void;
  onApplyPreset: (presetId: SidebarPresetId) => void;
  setAppearance: SettingsSetter;
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

function SegmentedChoice<T extends string>({
  label,
  hint,
  value,
  options,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  disabled?: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 py-2.5",
        disabled && "opacity-55",
      )}
    >
      <SettingsRowLabel label={label} hint={hint} />
      <div className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/40 p-0.5">
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                if (!disabled && !active) onChange(option.value);
              }}
              className={cn(
                "rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ThreadListPanel({
  values,
  preferences,
  sidebarMode,
  hostCount = 1,
  setSidebarMode,
  onApplyPreset,
  setAppearance,
}: ThreadListPanelProps) {
  const rpc = useRpc<typeof harborRpcContract>();
  const [pageSizeDraft, setPageSizeDraft] = useState(
    String(preferences.pageSize),
  );
  const [refreshingIcons, setRefreshingIcons] = useState(false);
  const [iconRefreshResult, setIconRefreshResult] = useState<string | null>(null);

  const refreshProjectIcons = async () => {
    setRefreshingIcons(true);
    setIconRefreshResult(null);
    try {
      const outcome = await rpc.call("refreshProjectIcons", {});
      const issues =
        outcome.diagnostics.length > 0
          ? ` · ${outcome.diagnostics.length} issue(s): ${outcome.diagnostics[0]}`
          : "";
      setIconRefreshResult(
        `${outcome.refreshed} refreshed · ${outcome.unchanged} unchanged${issues}`,
      );
    } catch (error) {
      setIconRefreshResult(
        error instanceof Error ? error.message : "Could not re-detect icons.",
      );
    } finally {
      setRefreshingIcons(false);
    }
  };

  useEffect(() => {
    setPageSizeDraft(String(preferences.pageSize));
  }, [preferences.pageSize]);

  const commitPageSize = (raw: string) => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageSizeDraft(String(preferences.pageSize));
      return;
    }
    const clamped = resolvePageSize(parsed);
    setPageSizeDraft(String(clamped));
    if (clamped !== preferences.pageSize) {
      setAppearance({ pageSize: clamped });
    }
  };

  const capabilities = resolveSidebarCapabilities({
    sidebarMode,
    rowHostDisplay: preferences.rowHostDisplay,
    hostCount,
  });

  return (
    <div className="space-y-6">
      <SidebarRowPreview preferences={preferences} sidebarMode={sidebarMode} />

      <SidebarPresetSelector
        preferences={preferences}
        sidebarMode={sidebarMode}
        onApplyPreset={onApplyPreset}
      />

      <section className="space-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Sidebar Mode & Structure
        </h3>
        <div className="divide-y divide-border/40">
          <SegmentedChoice
            label="Layout mode"
            hint="Tree organizes by project and worktree; Workspaces surfaces checkout cards; Focus groups by Needs attention / Working / Recent."
            value={sidebarMode}
            options={[
              { value: "threads", label: "Tree" },
              { value: "workspaces", label: "Workspaces" },
              { value: "focus", label: "Focus" },
            ]}
            onChange={setSidebarMode}
          />
          <SegmentedChoice
            label="Worktree hierarchy"
            hint={
              capabilities.worktreeGroupingNote ??
              "Whether Tree mode groups worktrees into collapsible subheaders or flattens them onto thread rows."
            }
            value={preferences.worktreeGrouping}
            disabled={!capabilities.worktreeGroupingApplicable}
            options={[
              { value: "multi-only", label: "Multi-only" },
              { value: "always", label: "Always" },
              { value: "flat", label: "Flatten" },
            ]}
            onChange={(worktreeGrouping) => setAppearance({ worktreeGrouping })}
          />
          <SettingsToggle
            label="Show Features cockpit"
            hint="Display the Features | Projects top switch and multi-repo feature cockpit in the sidebar."
            value={preferences.showFeaturesSurface}
            onChange={(showFeaturesSurface) =>
              setAppearance({ showFeaturesSurface })
            }
          />
          <SettingsToggle
            label="Show Group tabs strip"
            hint="Display horizontal scope tabs (All, Work, Personal, ...) above the thread list."
            value={preferences.showGroupTabs}
            onChange={(showGroupTabs) => setAppearance({ showGroupTabs })}
          />
          <SettingsToggle
            label="Show Pinned section at top"
            hint={
              capabilities.showPinnedSectionNote ??
              "Lift pinned conversations into a dedicated cross-project section above the list."
            }
            value={preferences.showPinnedSection}
            disabled={!capabilities.showPinnedSectionApplicable}
            onChange={(showPinnedSection) =>
              setAppearance({ showPinnedSection })
            }
          />
          <SettingsToggle
            label="Isolate Working section"
            hint={
              capabilities.showWorkingSectionNote ??
              "Collect live working or waiting conversations into a top strip in Tree mode."
            }
            value={preferences.showWorkingSection}
            disabled={!capabilities.showWorkingSectionApplicable}
            onChange={(showWorkingSection) =>
              setAppearance({ showWorkingSection })
            }
          />
          <SettingsToggle
            label="Show Snoozed & Settled shelves"
            hint="Render collapsible Snoozed and Settled sections at the bottom of the sidebar."
            value={preferences.showParkedShelves}
            onChange={(showParkedShelves) =>
              setAppearance({ showParkedShelves })
            }
          />
        </div>
      </section>

      <section className="space-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Row Elements & Density
        </h3>
        <div className="divide-y divide-border/40">
          <SegmentedChoice
            label="Row layout"
            hint="Compact keeps rows on 1 line; Detailed adds a second line for branch, machine, and workspace pills."
            value={preferences.rowDensity}
            options={[
              { value: "compact", label: "Compact" },
              { value: "detailed", label: "Detailed" },
            ]}
            onChange={(rowDensity) => setAppearance({ rowDensity })}
          />
          <SegmentedChoice
            label="Status indicator"
            hint="How thread run states appear beside each title."
            value={preferences.statusDisplay}
            options={[
              { value: "dot", label: "Color dot" },
              { value: "icon", label: "Icon" },
            ]}
            onChange={(statusDisplay) => setAppearance({ statusDisplay })}
          />
          <SegmentedChoice
            label="Machine badge"
            hint={
              capabilities.remoteHostNote ??
              "Show a laptop, desktop, or cloud indicator when work lives on another machine or always."
            }
            value={preferences.rowHostDisplay}
            options={[
              { value: "off", label: "Off" },
              { value: "remote-only", label: "Remote only" },
              { value: "always", label: "Always" },
            ]}
            onChange={(rowHostDisplay) => setAppearance({ rowHostDisplay })}
          />
          <SettingsToggle
            label="Show branch / worktree"
            hint="Display worktree/checkout icon and branch name on thread rows (also works in Compact layout)."
            value={preferences.rowShowBranch}
            onChange={(rowShowBranch) => setAppearance({ rowShowBranch })}
          />
          {preferences.rowShowBranch ? (
            <SegmentedChoice
              label="Worktree label"
              hint="How worktree aliases and branch names appear in workspace and detail rows."
              value={preferences.worktreeLabel}
              options={[
                { value: "alias-over-branch", label: "Alias first" },
                { value: "alias-and-branch", label: "Both" },
                { value: "branch-only", label: "Branch only" },
              ]}
              onChange={(worktreeLabel) => setAppearance({ worktreeLabel })}
            />
          ) : null}
          <SettingsToggle
            label="Show uncommitted diffs (+A -D)"
            hint="Surface added and deleted line counts on workspace and thread rows."
            value={preferences.rowShowDiffCounts}
            onChange={(rowShowDiffCounts) =>
              setAppearance({ rowShowDiffCounts })
            }
          />
          <SettingsToggle
            label="Show pull request badge"
            hint="Display linked PR numbers and merge/CI readiness state on rows."
            value={preferences.rowShowPullRequest}
            onChange={(rowShowPullRequest) =>
              setAppearance({ rowShowPullRequest })
            }
          />
          <SettingsToggle
            label="Show agent provider & subagents"
            hint="Display provider marks and inline background subagent counts."
            value={preferences.rowShowProvider}
            onChange={(rowShowProvider) => setAppearance({ rowShowProvider })}
          />
          <SettingsToggle
            label="Show relative time / live status"
            hint="Display running duration badges and last-updated timestamps."
            value={preferences.rowShowTime}
            onChange={(rowShowTime) => setAppearance({ rowShowTime })}
          />
          <SettingsToggle
            label="Show project pill in cross-project lists"
            hint={
              capabilities.projectBadgeNote ??
              "Identify which project owns each row inside Pinned, Working, and Focus lanes."
            }
            value={preferences.rowShowProjectBadge}
            disabled={!capabilities.projectBadgeApplicable}
            onChange={(rowShowProjectBadge) =>
              setAppearance({ rowShowProjectBadge })
            }
          />
          <SettingsToggle
            label="Show quick actions"
            hint="Show pin, snooze, and settle action buttons on thread rows."
            value={preferences.showQuickActions}
            onChange={(showQuickActions) => setAppearance({ showQuickActions })}
          />
          <SegmentedChoice
            label="Default subthreads"
            hint="Initial expansion state when threads have spawned child threads."
            value={values.defaultChildExpansion}
            options={[
              { value: "expanded", label: "Expanded" },
              { value: "collapsed", label: "Collapsed" },
            ]}
            onChange={(defaultChildExpansion) =>
              setAppearance({ defaultChildExpansion })
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <SettingsRowLabel
              htmlFor="harbor-page-size-input"
              label="Threads per page"
              hint={`Number of root threads shown per group (${MIN_PAGE_SIZE}–${MAX_PAGE_SIZE}).`}
            />
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-7 font-mono text-xs"
                aria-label="Decrease threads per page"
                disabled={preferences.pageSize <= MIN_PAGE_SIZE}
                onClick={() =>
                  commitPageSize(String(preferences.pageSize - 1))
                }
              >
                -
              </Button>
              <Input
                id="harbor-page-size-input"
                type="number"
                inputMode="numeric"
                min={MIN_PAGE_SIZE}
                max={MAX_PAGE_SIZE}
                value={pageSizeDraft}
                onChange={(event) => setPageSizeDraft(event.target.value)}
                onBlur={(event) => commitPageSize(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commitPageSize(event.currentTarget.value);
                  }
                }}
                className="h-7 w-16 text-center font-mono text-xs"
              />
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-7"
                aria-label="Increase threads per page"
                disabled={preferences.pageSize >= MAX_PAGE_SIZE}
                onClick={() =>
                  commitPageSize(String(preferences.pageSize + 1))
                }
              >
                <Icon name="Plus" className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Repositories, Discovery & Title Bar
        </h3>
        <div className="divide-y divide-border/40">
          <SettingsToggle
            label="Automatic project icons"
            hint="Generate monogram color badges when a project has no custom icon."
            value={preferences.autoProjectIcons}
            onChange={(autoProjectIcons) => setAppearance({ autoProjectIcons })}
          />
          <div className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <div className="text-xs font-medium">Re-detect project icons</div>
              <div className="text-2xs text-muted-foreground">
                Re-read the icon file in every checkout now. Changed files
                replace their cached image; unchanged ones cost one stat.
              </div>
              {iconRefreshResult !== null ? (
                <div className="mt-1 text-2xs text-muted-foreground">
                  {iconRefreshResult}
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={refreshingIcons}
              onClick={() => void refreshProjectIcons()}
            >
              {refreshingIcons ? "Checking…" : "Re-detect"}
            </Button>
          </div>
          <SettingsToggle
            label="Group threads by repository"
            hint="Organize worktrees under shared Git repository sections."
            value={preferences.groupByRepository}
            onChange={(groupByRepository) =>
              setAppearance({ groupByRepository })
            }
          />
          <SettingsToggle
            label="Show unregistered worktrees"
            hint="Surface Git worktrees found on disk even before Harbor creates an environment."
            value={preferences.showUnregisteredWorktrees}
            onChange={(showUnregisteredWorktrees) =>
              setAppearance({ showUnregisteredWorktrees })
            }
          />
          <SegmentedChoice
            label="Workspace ownership"
            hint="Match worktrees by disk path or only workspaces explicitly claimed by bb."
            value={preferences.workspaceOwnership}
            options={[
              { value: "filesystem", label: "Filesystem" },
              { value: "claimed", label: "Claimed only" },
            ]}
            onChange={(workspaceOwnership) =>
              setAppearance({ workspaceOwnership })
            }
          />
          <SettingsToggle
            label="Show attention strip in title bar"
            hint="Display compact waiting or unread thread chips in the top app bar."
            value={preferences.showTitleAttention}
            onChange={(showTitleAttention) =>
              setAppearance({ showTitleAttention })
            }
          />
        </div>
      </section>
    </div>
  );
}
