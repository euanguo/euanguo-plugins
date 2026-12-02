import type { ReactNode } from "react";
import { Icon } from "@bb-ui/icon";
import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
} from "@/components/inbox/row-metadata";
import { BadgeSwatch } from "@/components/ui/badge-swatch";
import type { SettingsSetter } from "@/components/ui/settings-row";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { projectBadgeLetter } from "@/lib/domain/project-colors";
import {
  HOST_BADGE_MODES,
  ROW_STATUS_LABEL_MODES,
  STATUS_DISPLAY_OPTIONS,
} from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";

export type PreviewBlockCategory =
  | "essentials"
  | "shell"
  | "headers"
  | "rows"
  | "defaults"
  | "all";

export function nextInCycle<const T extends readonly [string, ...string[]]>(
  options: T,
  current: T[number],
): T[number] {
  const index = options.indexOf(current);
  const candidate = options[(index + 1) % options.length];
  return candidate !== undefined ? candidate : options[0];
}

export function previewLocationText(
  mode: HarborPreferences["worktreeLabel"],
): string {
  switch (mode) {
    case "alias-over-branch":
      return "sandbox";
    case "alias-and-branch":
      return "sandbox · feat/retry";
    case "branch-only":
      return "feat/retry";
  }
}

export function PreviewHotspot({
  label,
  inspect,
  onActivate,
  onFallbackSelect,
  className,
  children,
}: {
  readonly label: string;
  readonly inspect: boolean;
  readonly onActivate?: () => void;
  readonly onFallbackSelect?: () => void;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  if (!onActivate && !onFallbackSelect) {
    return <span className={className}>{children}</span>;
  }
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        if (onActivate) onActivate();
        else onFallbackSelect?.();
      }}
      className={cn(
        "relative inline-flex items-center rounded transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        inspect
          ? "outline-dashed outline-1 outline-primary/55 hover:bg-primary/15 hover:outline-primary"
          : "hover:bg-primary/12",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function PreviewStatusIndicator({
  mode,
  colorVar,
  label,
}: {
  readonly mode: HarborPreferences["statusDisplay"];
  readonly colorVar: string;
  readonly label: "working" | "waiting" | "unread";
}) {
  if (mode === "off") return null;
  if (mode === "icon") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-4 shrink-0 items-center justify-center"
        style={{ color: colorVar }}
      >
        <Icon
          name={
            label === "working"
              ? "Loading"
              : label === "waiting"
                ? "CircleQuestion"
                : "Eye"
          }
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

export function PreviewProjectBadge({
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
        className="size-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
    );
  }
  if (mode === "swatch" || !autoIcons) {
    return (
      <span
        aria-hidden="true"
        className="size-3.5 shrink-0 rounded-[3px] border border-border/40"
        style={{ backgroundColor: color }}
      />
    );
  }
  return (
    <BadgeSwatch backgroundColor={color} className="size-5 text-xs">
      {projectBadgeLetter(name)}
    </BadgeSwatch>
  );
}

export function PreviewZoneWrapper({
  zone,
  label,
  activeCategory,
  inspect,
  onSelectCategory,
  children,
}: {
  readonly zone: Exclude<PreviewBlockCategory, "all" | "defaults" | "essentials">;
  readonly label: string;
  readonly activeCategory?: PreviewBlockCategory;
  readonly inspect: boolean;
  readonly onSelectCategory?: (category: PreviewBlockCategory) => void;
  readonly children: ReactNode;
}) {
  const highlighted = activeCategory === zone;
  return (
    <section
      data-preview-zone={zone}
      aria-label={label}
      className={cn(
        "group relative space-y-1.5 rounded-md border p-1.5 transition-colors",
        highlighted
          ? "border-primary/60 bg-primary/5"
          : inspect
            ? "border-dashed border-primary/35"
            : "border-transparent hover:border-border/60 hover:bg-muted/15",
      )}
    >
      {onSelectCategory || inspect ? (
        <div className="flex items-center justify-between gap-2">
          {onSelectCategory ? (
            <button
              type="button"
              onClick={() =>
                onSelectCategory(highlighted ? "essentials" : zone)
              }
              className={cn(
                "rounded px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                highlighted || inspect
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground/75 opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100",
              )}
            >
              {label}
            </button>
          ) : (
            <span className="inline-block text-2xs font-semibold uppercase tracking-wider text-primary/80">
              {label}
            </span>
          )}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function PreviewThreadRow({
  preferences,
  setAppearance,
  inspect,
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
  readonly setAppearance?: SettingsSetter;
  readonly inspect: boolean;
  readonly title: string;
  readonly branch: string;
  readonly statusKind: "working" | "waiting" | "unread";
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

  const statusColorVar =
    statusKind === "working"
      ? "var(--harbor-status-working)"
      : statusKind === "waiting"
        ? "var(--harbor-status-waiting)"
        : "var(--harbor-status-unread)";

  const previewStatusText = (() => {
    if (preferences.rowStatusLabel === "off") return timeLabel;
    if (
      preferences.rowStatusLabel === "always" ||
      preferences.statusDisplay === "off"
    ) {
      if (statusKind === "working") return `Working · ${timeLabel}`;
      if (statusKind === "waiting") return "Needs you";
      return "Unread";
    }
    return timeLabel;
  })();

  const previewStatusTone =
    preferences.rowStatusLabel === "always" ||
    preferences.statusDisplay === "off"
      ? statusKind === "working" || statusKind === "unread"
        ? "rounded bg-primary/10 px-1.5 py-0.5 font-semibold text-primary"
        : "rounded bg-amber-500/12 px-1.5 py-0.5 font-semibold text-[color:var(--harbor-status-waiting)]"
      : statusKind === "working" && preferences.rowStatusLabel === "smart"
        ? "rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
        : statusKind === "waiting" && preferences.rowStatusLabel === "smart"
          ? "font-medium text-[color:var(--harbor-status-waiting)]"
          : "text-muted-foreground";

  const titleClass =
    statusKind === "waiting" || statusKind === "unread"
      ? "font-medium text-foreground"
      : "text-foreground";

  const line1End = (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      {pinned && preferences.rowShowPinBadge ? (
        <PreviewHotspot
          label="Toggle pin badge"
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowPinBadge: !preferences.rowShowPinBadge })
              : undefined
          }
          className="p-0.5"
        >
          <Icon name="Pin" className="size-3 shrink-0 text-amber-500" aria-hidden />
        </PreviewHotspot>
      ) : null}
      {preferences.rowShowTime ? (
        <PreviewHotspot
          label={`Trailing status text: ${preferences.rowStatusLabel} (click to cycle)`}
          inspect={inspect}
          onActivate={
            setAppearance
              ? () =>
                  setAppearance({
                    rowStatusLabel: nextInCycle(
                      ROW_STATUS_LABEL_MODES,
                      preferences.rowStatusLabel,
                    ),
                  })
              : undefined
          }
          className="px-0.5"
        >
          <span className={cn("font-mono text-2xs tabular-nums", previewStatusTone)}>
            {previewStatusText}
          </span>
        </PreviewHotspot>
      ) : null}
    </span>
  );

  const line2Right = (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap leading-none">
      {showDiff ? (
        <PreviewHotspot
          label="Click to hide uncommitted diff counts"
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowDiffCounts: false })
              : undefined
          }
          className="px-0.5"
        >
          <ChangeCounts changes={diffCounts} />
        </PreviewHotspot>
      ) : null}
      {preferences.rowShowPullRequest && prNumber !== null ? (
        <PreviewHotspot
          label="Click to hide pull request badge"
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowPullRequest: false })
              : undefined
          }
          className="px-0.5"
        >
          <span
            className="font-mono text-2xs"
            style={{ color: "var(--harbor-pr-merged)" }}
          >
            #{prNumber}
          </span>
        </PreviewHotspot>
      ) : null}
      {preferences.rowShowSubagents && subagentCount > 0 ? (
        <PreviewHotspot
          label="Click to hide subagent counter"
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowSubagents: false })
              : undefined
          }
          className="px-0.5"
        >
          <span className="font-mono text-2xs text-muted-foreground">
            +{subagentCount}
          </span>
        </PreviewHotspot>
      ) : null}
      {showChildChip ? (
        <PreviewHotspot
          label={`Child threads: ${preferences.rowShowChildThreads} (click to cycle)`}
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowChildThreads: "off" })
              : undefined
          }
          className="px-0.5"
        >
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
            1 sub
          </span>
        </PreviewHotspot>
      ) : null}
      {preferences.rowShowProvider ? (
        <PreviewHotspot
          label="Click to hide agent provider tag"
          inspect={inspect}
          onActivate={
            setAppearance
              ? () => setAppearance({ rowShowProvider: false })
              : undefined
          }
          className="px-0.5"
        >
          <span className="rounded bg-muted/70 px-1.5 py-0.5 text-2xs text-muted-foreground">
            {providerLabel}
          </span>
        </PreviewHotspot>
      ) : null}
    </span>
  );

  return (
    <div className="group rounded-md px-2 py-1.5 hover:bg-muted/40">
      <div className="flex min-w-0 items-center gap-1.5">
        {preferences.statusDisplay !== "off" ? (
          <PreviewHotspot
            label={`Status indicator: ${preferences.statusDisplay} (click to cycle)`}
            inspect={inspect}
            onActivate={
              setAppearance
                ? () =>
                    setAppearance({
                      statusDisplay: nextInCycle(
                        STATUS_DISPLAY_OPTIONS,
                        preferences.statusDisplay,
                      ),
                    })
                : undefined
            }
            className="p-0.5"
          >
            <PreviewStatusIndicator
              mode={preferences.statusDisplay}
              colorVar={statusColorVar}
              label={statusKind}
            />
          </PreviewHotspot>
        ) : null}
        {conflict && preferences.rowShowConflictBadge ? (
          <PreviewHotspot
            label="Click to hide conflict badge"
            inspect={inspect}
            onActivate={
              setAppearance
                ? () => setAppearance({ rowShowConflictBadge: false })
                : undefined
            }
            className="p-0.5"
          >
            <Icon
              name="AlertTriangle"
              className="size-3.5 shrink-0 text-destructive"
              aria-hidden
            />
          </PreviewHotspot>
        ) : null}
        <span className={cn("min-w-0 flex-1 truncate text-sm", titleClass)}>
          {title}
        </span>

        {!showDetailRow ? (
          <div className="ml-auto flex max-w-[62%] min-w-0 shrink items-center gap-1.5 overflow-hidden">
            <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
              {showProject && preferences.rowShowProjectBadge ? (
                <PreviewHotspot
                  label="Click to hide cross-project badge"
                  inspect={inspect}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ rowShowProjectBadge: false })
                      : undefined
                  }
                >
                  <InlineProjectChip name={projectName} color={projectColor} />
                </PreviewHotspot>
              ) : null}
              {showBranch ? (
                <PreviewHotspot
                  label="Click to hide branch pill"
                  inspect={inspect}
                  onActivate={
                    setAppearance
                      ? () => setAppearance({ rowShowBranch: false })
                      : undefined
                  }
                >
                  <span className="max-w-[5.5rem] truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                    {branch}
                  </span>
                </PreviewHotspot>
              ) : null}
              {showHost ? (
                <PreviewHotspot
                  label={`Machine badge: ${preferences.rowHostDisplay} (click to cycle)`}
                  inspect={inspect}
                  onActivate={
                    setAppearance
                      ? () =>
                          setAppearance({
                            rowHostDisplay: nextInCycle(
                              HOST_BADGE_MODES,
                              preferences.rowHostDisplay,
                            ),
                          })
                      : undefined
                  }
                >
                  <HostDeviceBadge
                    hostName={hostName}
                    remote={isRemote}
                    compact={showBranch}
                  />
                </PreviewHotspot>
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
          data-harbor-root-detail-row=""
          className={cn(
            "mt-0.5 flex min-h-5 min-w-0 items-center justify-between gap-2 overflow-hidden text-xs text-muted-foreground",
            preferences.statusDisplay !== "off" ? "pl-5" : "pl-0",
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {showProject && preferences.rowShowProjectBadge ? (
              <PreviewHotspot
                label="Click to hide project pill"
                inspect={inspect}
                onActivate={
                  setAppearance
                    ? () => setAppearance({ rowShowProjectBadge: false })
                    : undefined
                }
              >
                <InlineProjectChip name={projectName} color={projectColor} />
              </PreviewHotspot>
            ) : null}
            {showBranch ? (
              <PreviewHotspot
                label="Click to hide branch pill"
                inspect={inspect}
                onActivate={
                  setAppearance
                    ? () => setAppearance({ rowShowBranch: false })
                    : undefined
                }
                className="min-w-0 max-w-full"
              >
                <span className="inline-flex min-w-0 max-w-full items-center gap-1 truncate font-mono text-2xs">
                  <Icon name="FolderGit" className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{branch}</span>
                </span>
              </PreviewHotspot>
            ) : null}
            {showHost ? (
              <PreviewHotspot
                label={`Machine badge: ${preferences.rowHostDisplay} (click to cycle)`}
                inspect={inspect}
                onActivate={
                  setAppearance
                    ? () =>
                        setAppearance({
                          rowHostDisplay: nextInCycle(
                            HOST_BADGE_MODES,
                            preferences.rowHostDisplay,
                          ),
                        })
                    : undefined
                }
              >
                <HostDeviceBadge hostName={hostName} remote={isRemote} />
              </PreviewHotspot>
            ) : null}
          </span>
          {line2Right}
        </div>
      ) : null}

      {showChildTree ? (
        <div className="mt-1 ml-3.5 border-l border-border/60 pl-2.5">
          <div className="flex items-center gap-2 py-0.5 text-xs">
            <PreviewStatusIndicator
              mode={preferences.statusDisplay}
              colorVar="var(--harbor-status-waiting)"
              label="waiting"
            />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
              Verify integration tests in isolated worktree
            </span>
            {isDetailed && preferences.rowShowTime ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground/80">
                1m
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
