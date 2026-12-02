import { useState } from "react";
import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
} from "@/components/inbox/row-metadata";
import { BadgeSwatch } from "@/components/ui/badge-swatch";
import { Icon } from "@bb-ui/icon";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import {
  type HarborPreferences,
  harborPreferenceStyle,
} from "@/lib/domain/preferences";
import {
  automaticProjectColor,
  projectBadgeLetter,
} from "@/lib/domain/project-colors";
import { cn } from "@/lib/ui/utils";

export type PreviewBlockCategory =
  | "all"
  | "shell"
  | "headers"
  | "rows"
  | "defaults";

function previewLocationText(
  mode: HarborPreferences["worktreeLabel"],
): string {
  switch (mode) {
    case "alias-over-branch":
      return "sandbox";
    case "alias-and-branch":
      return "sandbox · feat/retry-backoff";
    case "branch-only":
      return "feat/retry-backoff";
  }
}

function PreviewStatusIndicator({
  mode,
  colorVar,
  label,
}: {
  readonly mode: HarborPreferences["statusDisplay"];
  readonly colorVar: string;
  readonly label: string;
}) {
  if (mode === "off") return null;
  if (mode === "icon") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex shrink-0 items-center"
        style={{ color: colorVar }}
      >
        <Icon
          name={label === "working" ? "Loading" : "Clock"}
          className="size-3.5"
          aria-hidden
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: colorVar }}
    />
  );
}

function PreviewProjectBadge({
  mode,
  name,
  color,
  autoIcons,
}: {
  readonly mode: HarborPreferences["projectBadgeDisplay"];
  readonly name: string;
  readonly color: string;
  readonly autoIcons: boolean;
}) {
  if (mode === "off") return null;
  if (mode === "dot") {
    return (
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
    );
  }
  if (mode === "swatch" || !autoIcons) {
    return (
      <span
        aria-hidden="true"
        className="size-3 shrink-0 rounded-[3px] border border-border/40"
        style={{ backgroundColor: color }}
      />
    );
  }
  return (
    <BadgeSwatch backgroundColor={color} className="size-4 text-[9px]">
      {projectBadgeLetter(name)}
    </BadgeSwatch>
  );
}

function PreviewZoneWrapper({
  zone,
  label,
  activeCategory,
  onSelectCategory,
  children,
}: {
  readonly zone: Exclude<PreviewBlockCategory, "all" | "defaults">;
  readonly label: string;
  readonly activeCategory?: PreviewBlockCategory;
  readonly onSelectCategory?: (category: PreviewBlockCategory) => void;
  readonly children: React.ReactNode;
}) {
  const highlighted = activeCategory === zone;
  if (!onSelectCategory) {
    return <div className="space-y-1">{children}</div>;
  }
  return (
    <div
      className={cn(
        "relative space-y-1 rounded border p-1 transition-colors",
        highlighted
          ? "border-primary/60 bg-primary/5"
          : "border-transparent hover:border-border/60 hover:bg-muted/20",
      )}
    >
      <button
        type="button"
        aria-pressed={highlighted}
        aria-label={`Jump to ${label} blocks`}
        onClick={() => onSelectCategory(highlighted ? "all" : zone)}
        className="absolute inset-0 z-10 cursor-pointer rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      {children}
    </div>
  );
}

function PreviewThreadRow({
  preferences,
  title,
  branch,
  statusKind,
  timeLabel,
  remoteHostName,
  diffCounts,
  prNumber,
  providerLabel,
  subagentCount,
  pinned,
  conflict,
  showProject,
  inWorktreeGroup = false,
  projectName,
  projectColor,
  hasSubthread,
}: {
  readonly preferences: HarborPreferences;
  readonly title: string;
  readonly branch: string;
  readonly statusKind: "working" | "waiting";
  readonly timeLabel: string;
  readonly remoteHostName: string | null;
  readonly diffCounts: { readonly insertions: number; readonly deletions: number };
  readonly prNumber: number | null;
  readonly providerLabel: string;
  readonly subagentCount: number;
  readonly pinned: boolean;
  readonly conflict: boolean;
  readonly showProject: boolean;
  readonly inWorktreeGroup?: boolean;
  readonly projectName: string;
  readonly projectColor: string;
  readonly hasSubthread: boolean;
}) {
  const isDetailed = preferences.rowDensity === "detailed";
  const suppressWorktreeDupes =
    inWorktreeGroup && preferences.dedupeWorktreeRows;
  const showBranch = preferences.rowShowBranch && !suppressWorktreeDupes;
  const showDiff = preferences.rowShowDiffCounts && !suppressWorktreeDupes;
  const showHost =
    preferences.rowHostDisplay === "always" ||
    (preferences.rowHostDisplay === "remote-only" && remoteHostName !== null);
  const hostName = remoteHostName ?? "laptop-main";
  const isRemote = remoteHostName !== null;
  const showDetailRow =
    isDetailed &&
    (showBranch ||
      showHost ||
      showDiff ||
      (preferences.rowShowPullRequest && prNumber !== null) ||
      preferences.rowShowProvider ||
      (preferences.rowShowSubagents && subagentCount > 0) ||
      (showProject && preferences.rowShowProjectBadge));

  const showChildTree =
    hasSubthread &&
    preferences.rowShowChildThreads === "tree" &&
    preferences.defaultChildrenExpanded;
  const showChildChip =
    hasSubthread &&
    (preferences.rowShowChildThreads === "chip-only" ||
      (preferences.rowShowChildThreads === "tree" &&
        !preferences.defaultChildrenExpanded));

  const previewStatusText = (() => {
    if (preferences.rowStatusLabel === "off") return timeLabel;
    if (
      preferences.rowStatusLabel === "always" ||
      preferences.statusDisplay === "off"
    ) {
      return statusKind === "working" ? `Working · ${timeLabel}` : "Needs you";
    }
    return timeLabel;
  })();
  const previewStatusTone =
    preferences.rowStatusLabel === "always" ||
    preferences.statusDisplay === "off"
      ? statusKind === "working"
        ? "rounded bg-primary/10 px-1 font-semibold text-primary"
        : "rounded bg-amber-500/12 px-1 font-semibold text-[color:var(--harbor-status-waiting)]"
      : statusKind === "working" && preferences.rowStatusLabel === "smart"
        ? "rounded bg-primary/10 px-1 font-medium text-primary"
        : statusKind === "waiting" && preferences.rowStatusLabel === "smart"
          ? "font-medium text-[color:var(--harbor-status-waiting)]"
          : "text-muted-foreground";

  const line1End = (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
      {pinned && preferences.rowShowPinBadge ? (
        <Icon
          name="Pin"
          className="size-2.5 shrink-0 text-amber-500"
          aria-hidden
        />
      ) : null}
      {preferences.rowShowTime ? (
        <span className={cn("font-mono text-[10px]", previewStatusTone)}>
          {previewStatusText}
        </span>
      ) : null}
    </span>
  );

  const line2Right = (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap leading-none">
      {showDiff ? <ChangeCounts changes={diffCounts} /> : null}
      {preferences.rowShowPullRequest && prNumber !== null ? (
        <span
          className="font-mono text-[10px]"
          style={{ color: "var(--harbor-pr-merged)" }}
        >
          #{prNumber}
        </span>
      ) : null}
      {preferences.rowShowSubagents && subagentCount > 0 ? (
        <span className="font-mono text-[10px] text-muted-foreground">
          +{subagentCount}
        </span>
      ) : null}
      {showChildChip ? (
        <span className="shrink-0 rounded bg-muted px-1 py-0.2 text-[9px] text-muted-foreground">
          1 sub
        </span>
      ) : null}
      {preferences.rowShowProvider ? (
        <span className="rounded bg-muted/60 px-1 text-[9px] text-muted-foreground">
          {providerLabel}
        </span>
      ) : null}
    </span>
  );

  return (
    <div className="group rounded px-1.5 py-1 hover:bg-muted/40">
      <div className="flex min-w-0 items-center gap-1.5">
        <PreviewStatusIndicator
          mode={preferences.statusDisplay}
          colorVar={
            statusKind === "working"
              ? "var(--harbor-status-working)"
              : "var(--harbor-status-waiting)"
          }
          label={statusKind}
        />
        {conflict && preferences.rowShowConflictBadge ? (
          <Icon
            name="AlertTriangle"
            className="size-3 shrink-0 text-destructive"
            aria-hidden
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {title}
        </span>

        {!showDetailRow ? (
          <div className="ml-auto flex max-w-[60%] min-w-0 shrink items-center justify-end gap-1.5">
            <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
              {showProject && preferences.rowShowProjectBadge ? (
                <InlineProjectChip name={projectName} color={projectColor} />
              ) : null}
              {showBranch ? (
                <span className="max-w-[5rem] truncate rounded bg-muted/60 px-1 font-mono text-[10px] text-muted-foreground">
                  {branch}
                </span>
              ) : null}
              {showHost ? (
                <HostDeviceBadge
                  hostName={hostName}
                  remote={isRemote}
                  compact={showBranch}
                />
              ) : null}
            </span>
            {line2Right}
            {line1End}
          </div>
        ) : (
          line1End
        )}
      </div>

      {showDetailRow ? (
        <div
          className={cn(
            "mt-0.5 flex h-4 min-w-0 items-center justify-between gap-2 overflow-hidden text-[11px] text-muted-foreground",
            preferences.statusDisplay !== "off" ? "pl-4" : "pl-0",
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {showProject && preferences.rowShowProjectBadge ? (
              <InlineProjectChip name={projectName} color={projectColor} />
            ) : null}
            {showBranch ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 truncate font-mono">
                <Icon name="FolderGit" className="size-2.5 shrink-0" aria-hidden />
                <span className="truncate">{branch}</span>
              </span>
            ) : null}
            {showHost ? (
              <HostDeviceBadge hostName={hostName} remote={isRemote} />
            ) : null}
          </span>
          {line2Right}
        </div>
      ) : null}

      {showChildTree ? (
        <div className="mt-0.5 ml-3 border-l border-border/60 pl-2">
          <div className="flex items-center gap-2 py-0.5 text-xs">
            <PreviewStatusIndicator
              mode={preferences.statusDisplay}
              colorVar="var(--harbor-status-waiting)"
              label="waiting"
            />
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              Verify integration tests in isolated worktree
            </span>
            {isDetailed && preferences.rowShowTime ? (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground/80">
                1m
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive multi-zone live preview reflecting shell, headers, and row blocks.
 * Clicking a preview zone jumps directly to that building-block category below.
 */
export function SidebarRowPreview({
  preferences,
  sidebarMode,
  activeCategory,
  onSelectCategory,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly activeCategory?: PreviewBlockCategory;
  readonly onSelectCategory?: (category: PreviewBlockCategory) => void;
}) {
  const [previewWidth, setPreviewWidth] = useState<"desktop" | "mobile">(
    "desktop",
  );
  const sampleColor = automaticProjectColor("acme-app");
  const secondaryColor = automaticProjectColor("sample-portal");
  const locationText = previewLocationText(preferences.worktreeLabel);
  const inWorktreeGroupPreview =
    sidebarMode === "threads" && preferences.worktreeGrouping === "always";

  return (
    <div
      data-testid="sidebar-row-preview"
      style={harborPreferenceStyle(preferences)}
      className="rounded-lg border border-border/70 bg-muted/20 p-3"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="shrink-0 font-medium uppercase tracking-wider">
          Live sidebar preview
          {onSelectCategory ? (
            <span className="ml-1.5 font-normal normal-case tracking-normal opacity-75">
              · click a region to jump to its blocks
            </span>
          ) : null}
        </span>
        <div className="flex items-center gap-2">
          <span className="font-mono">
            {SIDEBAR_MODE_LABELS[sidebarMode]} · {preferences.rowDensity}
          </span>
          <fieldset className="inline-flex items-center rounded border border-border/70 bg-background/80 p-0.5 text-[10px]">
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
                  "rounded px-1.5 py-0.5 font-medium transition-colors",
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

      <div
        data-harbor-preview-frame={previewWidth}
        className={cn(
          "space-y-1.5 rounded-md border border-border/60 bg-background/90 px-2 py-2 transition-[max-width] duration-150",
          previewWidth === "mobile" ? "mx-auto max-w-[270px]" : "w-full",
        )}
      >
        <PreviewZoneWrapper
          zone="shell"
          label="Shell & Chrome"
          activeCategory={activeCategory}
          onSelectCategory={onSelectCategory}
        >
          {preferences.headerWorkspaceTabs !== "off" ? (
            <div className="flex items-center gap-1 border-b border-border/40 pb-1 text-[9px] text-muted-foreground">
              <Icon name="FolderGit" className="size-2.5 opacity-75" aria-hidden />
              <span className="rounded bg-muted/70 px-1.5 py-0.5 font-medium text-foreground">
                main
              </span>
              <span className="rounded px-1.5 py-0.5">sandbox</span>
              <span className="ml-auto font-mono opacity-60">
                header: {preferences.headerWorkspaceTabs}
              </span>
            </div>
          ) : null}

          {preferences.showFeaturesSurface !== "off" ? (
            <div className="flex items-center gap-1 rounded bg-muted/50 p-0.5 text-[10px]">
              <span className="flex-1 rounded px-1.5 py-0.5 text-center text-muted-foreground">
                Features
                {preferences.showFeaturesSurface === "auto" ? " · auto" : ""}
              </span>
              <span className="flex-1 rounded bg-background px-1.5 py-0.5 text-center font-medium text-foreground shadow-xs">
                Projects
              </span>
            </div>
          ) : null}

          {preferences.showGroupTabs ? (
            <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <div className="flex min-w-0 items-center gap-1">
                <span className="rounded bg-sidebar-accent px-1.5 py-0.5 font-medium text-foreground">
                  All
                </span>
                <span className="rounded px-1.5 py-0.5">Core</span>
                <span className="rounded px-1.5 py-0.5">Personal</span>
                {preferences.showGroupManageButton ? (
                  <Icon name="Edit" className="size-2.5 opacity-70" aria-hidden />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
                {preferences.showBulkSelectButton ? (
                  <Icon name="ListTodo" className="size-3" aria-hidden />
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span className="font-medium">
                {SIDEBAR_MODE_LABELS[sidebarMode]}
              </span>
              <div className="flex items-center gap-1">
                <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
                {preferences.showBulkSelectButton ? (
                  <Icon name="ListTodo" className="size-3" aria-hidden />
                ) : null}
              </div>
            </div>
          )}
        </PreviewZoneWrapper>

        {sidebarMode !== "focus" ? (
          <PreviewZoneWrapper
            zone="headers"
            label="Groups & Projects"
            activeCategory={activeCategory}
            onSelectCategory={onSelectCategory}
          >
            {preferences.showGroupHeaders ? (
              <div className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
                {preferences.groupShowIcon ? (
                  <Icon name="Folder02" className="size-2.5 shrink-0" aria-hidden />
                ) : null}
                <span>Core</span>
                {preferences.groupShowRollup ? (
                  <span className="ml-auto font-mono text-[9px] opacity-75">
                    2 live · 3 repos
                  </span>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <PreviewProjectBadge
                mode={preferences.projectBadgeDisplay}
                name="acme-app"
                color={sampleColor}
                autoIcons={preferences.autoProjectIcons}
              />
              <span className="truncate text-foreground">acme-app</span>
              {preferences.projectShowRollup ? (
                <span className="rounded bg-muted px-1 text-[9px]">1 live</span>
              ) : null}
              {preferences.projectShowQuickActions ? (
                <Icon name="Plus" className="ml-auto size-3 opacity-70" aria-hidden />
              ) : null}
            </div>

            {sidebarMode === "workspaces" ||
            preferences.worktreeGrouping === "always" ? (
              <div className="flex items-center gap-1.5 rounded bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                <PreviewStatusIndicator
                  mode={preferences.statusDisplay}
                  colorVar="var(--harbor-status-working)"
                  label="working"
                />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {locationText}
                </span>
                {preferences.workspaceShowThreadCount ? (
                  <span className="font-mono text-[9px]">3</span>
                ) : null}
                {preferences.rowHostDisplay !== "off" ? (
                  <HostDeviceBadge hostName="studio-desktop" remote />
                ) : null}
                {preferences.rowShowDiffCounts ? (
                  <ChangeCounts changes={{ insertions: 42, deletions: 8 }} />
                ) : null}
                {preferences.workspaceShowQuickActions ? (
                  <Icon name="Plus" className="size-3 opacity-70" aria-hidden />
                ) : null}
              </div>
            ) : null}
          </PreviewZoneWrapper>
        ) : null}

        <PreviewZoneWrapper
          zone="rows"
          label="Thread Rows"
          activeCategory={activeCategory}
          onSelectCategory={onSelectCategory}
        >
          {sidebarMode === "focus" ? (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
                <span>Needs you</span>
                <span className="h-px flex-1 bg-border/60" />
                <span>1</span>
              </div>
              <PreviewThreadRow
                preferences={preferences}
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
            </div>
          ) : null}

          <PreviewThreadRow
            preferences={preferences}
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
            showProject={sidebarMode === "focus"}
            inWorktreeGroup={inWorktreeGroupPreview}
            projectName="acme-app"
            projectColor={sampleColor}
            hasSubthread
          />
        </PreviewZoneWrapper>

        {preferences.showModeSwitcher ? (
          <PreviewZoneWrapper
            zone="shell"
            label="Shell & Chrome"
            activeCategory={activeCategory}
            onSelectCategory={onSelectCategory}
          >
            <div className="flex items-center justify-around border-t border-border/50 pt-1 text-[10px] text-muted-foreground">
              {(["threads", "workspaces", "focus"] as const).map((mode) => (
                <span
                  key={mode}
                  className={cn(
                    "rounded px-2 py-0.5",
                    sidebarMode === mode &&
                      "bg-muted font-medium text-foreground",
                  )}
                >
                  {SIDEBAR_MODE_LABELS[mode]}
                </span>
              ))}
            </div>
          </PreviewZoneWrapper>
        ) : null}
      </div>
    </div>
  );
}
