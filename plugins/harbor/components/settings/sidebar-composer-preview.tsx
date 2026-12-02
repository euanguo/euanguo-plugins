import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
} from "@/components/inbox/row-metadata";
import { BadgeSwatch } from "@/components/ui/badge-swatch";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { SIDEBAR_MODE_LABELS, type SidebarMode } from "@/lib/domain/organization";
import {
  type HarborPreferences,
  harborPreferenceStyle,
} from "@/lib/domain/preferences";
import {
  automaticProjectColor,
  projectBadgeLetter,
} from "@/lib/domain/project-colors";
import {
  SIDEBAR_PRESETS,
  detectActiveSidebarPreset,
} from "@/lib/domain/sidebar-presets";
import type { SidebarPresetId } from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";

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
  mode: HarborPreferences["statusDisplay"];
  colorVar: string;
  label: string;
}) {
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

/** One-click curated Preset cards with live match detection. */
export function SidebarPresetSelector({
  preferences,
  sidebarMode,
  onApplyPreset,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly onApplyPreset: (presetId: SidebarPresetId) => void;
}) {
  const activePreset = detectActiveSidebarPreset(preferences, sidebarMode);

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Sidebar Presets
          </h3>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            Start from a workflow profile, then customize individual structure or row elements below.
          </p>
        </div>
        {activePreset === "custom" ? (
          <Pill variant="outline" className="shrink-0 text-2xs">
            Custom
          </Pill>
        ) : null}
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {SIDEBAR_PRESETS.map((preset) => {
          const selected = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={selected}
              onClick={() => onApplyPreset(preset.id)}
              className={cn(
                "flex flex-col items-start justify-between gap-2 rounded-lg border p-3 text-left transition-colors",
                selected
                  ? "border-primary bg-primary/8"
                  : "border-border/70 bg-muted/15 hover:border-border hover:bg-muted/35",
              )}
            >
              <div className="w-full space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {preset.label}
                  </span>
                  {selected ? (
                    <span className="text-2xs font-medium text-primary">
                      Active
                    </span>
                  ) : null}
                </div>
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  {preset.tagline}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {preset.summaryChips.map((chip) => (
                  <span
                    key={chip}
                    className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >
                    {chip}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>
    </section>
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
  showProject,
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
  readonly showProject: boolean;
  readonly projectName: string;
  readonly projectColor: string;
  readonly hasSubthread: boolean;
}) {
  const isDetailed = preferences.rowDensity === "detailed";
  const showHost =
    preferences.rowHostDisplay === "always" ||
    (preferences.rowHostDisplay === "remote-only" && remoteHostName !== null);
  const hostName = remoteHostName ?? "laptop-main";
  const isRemote = remoteHostName !== null;
  const showDetailRow =
    isDetailed &&
    (preferences.rowShowBranch ||
      showHost ||
      preferences.rowShowDiffCounts ||
      (preferences.rowShowPullRequest && prNumber !== null) ||
      preferences.rowShowProvider ||
      (showProject && preferences.rowShowProjectBadge));

  return (
    <div className="group rounded px-1.5 py-1 hover:bg-muted/40">
      <div className="flex items-center gap-1.5">
        <PreviewStatusIndicator
          mode={preferences.statusDisplay}
          colorVar={
            statusKind === "working"
              ? "var(--harbor-status-working)"
              : "var(--harbor-status-waiting)"
          }
          label={statusKind}
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {title}
        </span>

        {!showDetailRow ? (
          <div className="flex shrink-0 items-center gap-1">
            {showProject && preferences.rowShowProjectBadge ? (
              <InlineProjectChip name={projectName} color={projectColor} />
            ) : null}
            {preferences.rowShowBranch ? (
              <span className="max-w-[5rem] truncate rounded bg-muted/60 px-1 font-mono text-[10px] text-muted-foreground">
                {branch}
              </span>
            ) : null}
            {showHost ? (
              <HostDeviceBadge
                hostName={hostName}
                remote={isRemote}
                compact={preferences.rowShowBranch}
              />
            ) : null}
            {preferences.rowShowDiffCounts ? (
              <ChangeCounts changes={diffCounts} />
            ) : null}
            {preferences.rowShowPullRequest && prNumber !== null ? (
              <span
                className="font-mono text-[10px]"
                style={{ color: "var(--harbor-pr-merged)" }}
              >
                #{prNumber}
              </span>
            ) : null}
            {preferences.rowShowTime ? (
              <span className="font-mono text-[10px] text-muted-foreground">
                {timeLabel}
              </span>
            ) : null}
          </div>
        ) : preferences.showQuickActions ? (
          <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
            <Icon name="Clock" className="size-3" aria-hidden />
            <Icon name="Archive" className="size-3" aria-hidden />
          </span>
        ) : null}
      </div>

      {showDetailRow ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-4 text-[11px] text-muted-foreground">
          {showProject && preferences.rowShowProjectBadge ? (
            <InlineProjectChip name={projectName} color={projectColor} />
          ) : null}
          {preferences.rowShowBranch ? (
            <span className="inline-flex min-w-[4.5rem] max-w-full items-center gap-1 truncate font-mono">
              <Icon name="FolderGit" className="size-2.5 shrink-0" aria-hidden />
              <span className="truncate">{branch}</span>
            </span>
          ) : null}
          {showHost ? (
            <HostDeviceBadge hostName={hostName} remote={isRemote} />
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {preferences.rowShowDiffCounts ? (
              <ChangeCounts changes={diffCounts} />
            ) : null}
            {preferences.rowShowPullRequest && prNumber !== null ? (
              <span style={{ color: "var(--harbor-pr-merged)" }}>
                PR #{prNumber}
              </span>
            ) : null}
            {preferences.rowShowTime ? <span>{timeLabel}</span> : null}
          </span>
        </div>
      ) : null}

      {hasSubthread && preferences.defaultChildrenExpanded ? (
        <div className="mt-0.5 ml-4 border-l border-border/60 pl-2.5">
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

/** Multi-element live preview reflecting mode, chrome, and row elements together. */
export function SidebarRowPreview({
  preferences,
  sidebarMode,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
}) {
  const sampleColor = automaticProjectColor("acme-app");
  const secondaryColor = automaticProjectColor("sample-portal");
  const locationText = previewLocationText(preferences.worktreeLabel);

  return (
    <div
      data-testid="sidebar-row-preview"
      style={harborPreferenceStyle(preferences)}
      className="rounded-lg border border-border/70 bg-muted/20 p-3"
    >
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        <span className="shrink-0 font-medium uppercase tracking-wider">
          Live sidebar preview
        </span>
        <span className="font-mono">
          {SIDEBAR_MODE_LABELS[sidebarMode]} · {preferences.rowDensity} ·{" "}
          {preferences.palettePreset}
        </span>
      </div>

      <div className="space-y-1.5 rounded-md border border-border/60 bg-background/90 px-2.5 py-2">
        {preferences.showFeaturesSurface ? (
          <div className="flex items-center gap-1 rounded bg-muted/50 p-0.5 text-[10px]">
            <span className="flex-1 rounded px-1.5 py-0.5 text-center text-muted-foreground">
              Features
            </span>
            <span className="flex-1 rounded bg-background px-1.5 py-0.5 text-center font-medium text-foreground shadow-xs">
              Projects
            </span>
          </div>
        ) : null}

        {preferences.showGroupTabs ? (
          <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="rounded bg-sidebar-accent px-1.5 py-0.5 font-medium text-foreground">
              All
            </span>
            <span className="rounded px-1.5 py-0.5">Core</span>
            <span className="rounded px-1.5 py-0.5">Personal</span>
          </div>
        ) : (
          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
            <span className="font-medium">
              {SIDEBAR_MODE_LABELS[sidebarMode]}
            </span>
            <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
          </div>
        )}

        {sidebarMode === "focus" ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
              <span>Needs attention</span>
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
              showProject
              projectName="sample-portal"
              projectColor={secondaryColor}
              hasSubthread={false}
            />
            <div className="flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
              <span>Working</span>
              <span className="h-px flex-1 bg-border/60" />
              <span>1</span>
            </div>
            <PreviewThreadRow
              preferences={preferences}
              title="Add idempotent retry backoff"
              branch={locationText}
              statusKind="working"
              timeLabel="3m"
              remoteHostName={null}
              diffCounts={{ insertions: 42, deletions: 8 }}
              prNumber={42}
              showProject
              projectName="acme-app"
              projectColor={sampleColor}
              hasSubthread
            />
          </div>
        ) : sidebarMode === "workspaces" ? (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              {preferences.autoProjectIcons ? (
                <BadgeSwatch
                  backgroundColor={sampleColor}
                  className="size-4 text-[9px]"
                >
                  {projectBadgeLetter("acme-app")}
                </BadgeSwatch>
              ) : (
                <Icon
                  name="FolderGit"
                  className="size-3.5 text-muted-foreground"
                  aria-hidden
                />
              )}
              <span>acme-app</span>
            </div>
            <div className="flex items-center gap-1.5 rounded bg-sidebar-accent/70 px-1.5 py-1 text-xs">
              <PreviewStatusIndicator
                mode={preferences.statusDisplay}
                colorVar="var(--harbor-status-working)"
                label="working"
              />
              <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                {locationText}
              </span>
              {preferences.rowHostDisplay !== "off" ? (
                <HostDeviceBadge
                  hostName="studio-desktop"
                  remote
                />
              ) : null}
              {preferences.rowShowDiffCounts ? (
                <ChangeCounts changes={{ insertions: 42, deletions: 8 }} />
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              {preferences.autoProjectIcons ? (
                <BadgeSwatch
                  backgroundColor={sampleColor}
                  className="size-4 text-[9px]"
                >
                  {projectBadgeLetter("acme-app")}
                </BadgeSwatch>
              ) : (
                <Icon
                  name="FolderGit"
                  className="size-3.5 text-muted-foreground"
                  aria-hidden
                />
              )}
              <span>acme-app</span>
              <span className="text-muted-foreground/60">·</span>
              <span className="font-mono text-[10px]">
                {preferences.groupByRepository ? "grouped" : preferences.worktreeGrouping}
              </span>
            </div>

            {preferences.worktreeGrouping === "always" ? (
              <div className="flex items-center gap-1.5 pl-2 text-[11px] text-muted-foreground">
                <Icon name="FolderGit" className="size-3 shrink-0" aria-hidden />
                <span className="truncate font-mono">{locationText}</span>
                {preferences.rowShowDiffCounts ? (
                  <ChangeCounts
                    changes={{ insertions: 42, deletions: 8 }}
                    className="ml-auto"
                  />
                ) : null}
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
              showProject={false}
              projectName="acme-app"
              projectColor={sampleColor}
              hasSubthread
            />
          </div>
        )}
      </div>
    </div>
  );
}
