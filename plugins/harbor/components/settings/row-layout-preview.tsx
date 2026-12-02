import { useEffect, useRef, useState } from "react";
import { Icon } from "@bb-ui/icon";
import { STATE_CHIP_CLASS } from "@/components/inbox/family-status";
import { ParkButton, PinButton } from "@/components/inbox/row-controls";
import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
  SubagentBadge,
  WorkspaceConflictBadge,
} from "@/components/inbox/row-metadata";
import "@/components/inbox/sidebar-geometry.css";
import {
  ThreadRowLines,
  type ThreadRowTokenSlots,
} from "@/components/inbox/thread-row-lines";
import {
  type HarborPreferences,
  harborPreferenceStyle,
} from "@/lib/domain/preferences";
import {
  layoutRowStatusLabel,
  layoutStatusDisplay,
  type RowStatusLabelMode,
  type StatusDisplay,
} from "@/lib/domain/status-slot";
import {
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
} from "@/lib/domain/thread-row-layout";
import { layoutHostVisibility } from "@/lib/domain/host-identity";
import { cn } from "@/lib/ui/utils";
import { useRowReveal } from "@/components/inbox/row-actions";

interface SampleThreadSpec {
  readonly id: string;
  readonly title: string;
  readonly statusKind: "waiting" | "working" | "unread" | "idle";
  readonly statusLabel: string;
  readonly timeText: string;
  readonly project: { readonly name: string; readonly color: string };
  readonly branch: string | null;
  readonly isWorktree: boolean;
  readonly remoteHost: string | null;
  readonly localHost: string;
  readonly conflict: boolean;
  readonly pinned: boolean;
  readonly diff: { readonly insertions: number; readonly deletions: number } | null;
  readonly pr: { readonly number: number; readonly tone: "open" | "merged" } | null;
  readonly subagents: number;
  readonly childCount: number;
  readonly provider: string;
  readonly isCrossProject: boolean;
}

const TITLE_POOL = [
  [
    "Approve production rollout checkpoint",
    "Add idempotent payment retry guard & integration test coverage",
    "Review streaming token backpressure handling",
    "Refactor auth middleware on remote checkout",
    "Clean up unused migration flags",
  ],
  [
    "Confirm schema cutover plan before seeding database",
    "Fix sticky preview overflow across compact mobile breakpoints",
    "Audit sandbox credential isolation paths",
    "Update onboarding copy & workspace shortcuts",
    "Trim stale worktree artifacts",
  ],
  [
    "Verify database failover lock behavior under load",
    "Implement lane-based row composer with pointer geometry",
    "Investigate intermittent SSE timeout on retry",
    "Polish group tab scroll indicators",
    "Check formatting script",
  ],
] as const;

const BRANCH_POOL = [
  ["feat/rollout", "feat/idempotent-retry", "perf/streaming", "chore/auth", "main"],
  ["db/cutover", "fix/mobile-drawer", "sec/isolation", "docs/onboarding", "main"],
  ["ops/failover", "feat/row-composer", "fix/sse-retry", "ui/scroll-fade", "chore/fmt"],
] as const;

function buildSampleThreads(seed: number): readonly SampleThreadSpec[] {
  const variant = Math.abs(seed) % TITLE_POOL.length;
  const titles = TITLE_POOL[variant] ?? TITLE_POOL[0];
  const branches = BRANCH_POOL[variant] ?? BRANCH_POOL[0];
  const altDiff = seed % 2 === 1;

  return [
    {
      id: "sample-waiting",
      title: titles[0],
      statusKind: "waiting",
      statusLabel: "Needs you",
      timeText: "2m",
      project: { name: "acme-app", color: "#3B82F6" },
      branch: branches[0],
      isWorktree: true,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: true,
      pinned: false,
      diff: { insertions: altDiff ? 11 : 18, deletions: altDiff ? 3 : 4 },
      pr: { number: 19 + variant, tone: "open" },
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: true,
    },
    {
      id: "sample-working",
      title: titles[1],
      statusKind: "working",
      statusLabel: "Working · 3m",
      timeText: "3m",
      project: { name: "sample-portal", color: "#8B5CF6" },
      branch: branches[1],
      isWorktree: true,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: false,
      pinned: true,
      diff: { insertions: altDiff ? 64 : 42, deletions: altDiff ? 12 : 8 },
      pr: { number: 42 + variant, tone: "merged" },
      subagents: 2,
      childCount: 1,
      provider: "Codex",
      isCrossProject: false,
    },
    {
      id: "sample-unread",
      title: titles[2],
      statusKind: "unread",
      statusLabel: "Unread",
      timeText: "18m",
      project: { name: "acme-web", color: "#10B981" },
      branch: branches[2],
      isWorktree: false,
      remoteHost: "studio-linux",
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: { insertions: 5, deletions: 0 },
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: true,
    },
    {
      id: "sample-sparse",
      title: titles[3],
      statusKind: "idle",
      statusLabel: "Idle",
      timeText: "2h",
      project: { name: "acme-sdk", color: "#F59E0B" },
      branch: branches[3],
      isWorktree: true,
      remoteHost: "build-box",
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: null,
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "OpenCode",
      isCrossProject: false,
    },
    {
      id: "sample-minimal",
      title: titles[4],
      statusKind: "idle",
      statusLabel: "Idle",
      timeText: "1d",
      project: { name: "acme-app", color: "#3B82F6" },
      branch: null,
      isWorktree: false,
      remoteHost: null,
      localHost: "macbook-pro",
      conflict: false,
      pinned: false,
      diff: null,
      pr: null,
      subagents: 0,
      childCount: 0,
      provider: "Claude",
      isCrossProject: false,
    },
  ];
}

function SampleStatusMark({
  kind,
  display,
}: {
  readonly kind: SampleThreadSpec["statusKind"];
  readonly display: StatusDisplay;
}) {
  if (display === "off") return null;
  const colorVar =
    kind === "working"
      ? "var(--harbor-status-working)"
      : kind === "waiting"
        ? "var(--harbor-status-waiting)"
        : kind === "unread"
          ? "var(--harbor-status-unread)"
          : "var(--harbor-status-inactive)";
  if (display === "icon" && kind !== "idle") {
    return (
      <span
        aria-hidden
        className="inline-flex size-4 shrink-0 items-center justify-center"
        style={{ color: colorVar }}
      >
        <Icon
          name={
            kind === "working"
              ? "Loading"
              : kind === "waiting"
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
      aria-hidden
      className="inline-block size-1.5 shrink-0 rounded-full"
      style={{
        backgroundColor: colorVar,
        opacity: kind === "idle" ? 0.55 : 1,
      }}
    />
  );
}

function SampleTimeSlot({
  sample,
  statusDisplay,
  rowStatusLabel,
}: {
  readonly sample: SampleThreadSpec;
  readonly statusDisplay: StatusDisplay;
  readonly rowStatusLabel: RowStatusLabelMode;
}) {
  const showExplicitText =
    sample.statusKind !== "idle" &&
    (rowStatusLabel === "always" || statusDisplay === "off");
  if (showExplicitText) {
    const toneClass =
      sample.statusKind === "waiting"
        ? "bg-amber-500/12 text-[color:var(--harbor-status-waiting)]"
        : "bg-primary/10 text-primary";
    return (
      <span
        className={cn(
          "rounded px-1 text-2xs font-semibold whitespace-nowrap",
          toneClass,
        )}
      >
        {sample.statusLabel}
      </span>
    );
  }
  if (rowStatusLabel === "smart" && sample.statusKind === "working") {
    return (
      <span className="rounded bg-primary/10 px-1 text-2xs font-medium tabular-nums text-primary">
        {sample.timeText}
      </span>
    );
  }
  if (rowStatusLabel === "smart" && sample.statusKind === "waiting") {
    return (
      <span className="text-2xs font-medium tabular-nums text-[color:var(--harbor-status-waiting)] opacity-90">
        {sample.timeText}
      </span>
    );
  }
  return (
    <span className="text-2xs tabular-nums text-muted-foreground">
      {sample.timeText}
    </span>
  );
}

const DEFAULT_PREVIEW_WIDTH = 304;
const MIN_PREVIEW_WIDTH = 220;
const MAX_PREVIEW_WIDTH = 440;

function PreviewSampleCard({
  sample,
  selected,
  multipleMachines,
  childExpanded,
  preferences,
  onToggleExpandChildren,
  onToggleSelect,
}: {
  readonly sample: SampleThreadSpec;
  readonly selected: boolean;
  readonly multipleMachines: boolean;
  readonly childExpanded: boolean;
  readonly preferences: HarborPreferences;
  readonly onToggleExpandChildren: () => void;
  readonly onToggleSelect: () => void;
}) {
  const reveal = useRowReveal<HTMLDivElement>();
  const rowLayout = preferences.sidebarRowLayout;
  const statusDisplay = layoutStatusDisplay(rowLayout);
  const rowStatusLabel = layoutRowStatusLabel(rowLayout);
  const hostVis = layoutHostVisibility(rowLayout);
  const branchPlacement = findSidebarRowItemPlacement(rowLayout, "branch");
  const projectPlacement = findSidebarRowItemPlacement(rowLayout, "project");
  const childrenPlacement = findSidebarRowItemPlacement(rowLayout, "children");
  const titleWrap =
    findSidebarRowItemPlacement(rowLayout, "title").form === "wrap";
  const compactRow = isSidebarRowCompact(rowLayout);
  const showDiff = findSidebarRowItemPlacement(rowLayout, "diff").visible;
  const showPr = findSidebarRowItemPlacement(rowLayout, "pullRequest").visible;
  const showSubagents = findSidebarRowItemPlacement(
    rowLayout,
    "subagents",
  ).visible;
  const showProvider = findSidebarRowItemPlacement(
    rowLayout,
    "provider",
  ).visible;
  const showPin = findSidebarRowItemPlacement(rowLayout, "pin").visible;
  const showConflict = findSidebarRowItemPlacement(
    rowLayout,
    "conflict",
  ).visible;
  const showTime = findSidebarRowItemPlacement(rowLayout, "time").visible;

  const remoteHost = multipleMachines ? sample.remoteHost : null;
  const hostName = remoteHost ?? sample.localHost;
  const showHost =
    hostVis.mode === "always" ||
    (hostVis.mode === "remote-only" && remoteHost !== null);

  const showChildren = childrenPlacement.visible && sample.childCount > 0;
  const showChildTree =
    showChildren &&
    (childrenPlacement.form ?? "tree") === "tree" &&
    childExpanded;

  const slots: ThreadRowTokenSlots = {
    status: (
      <SampleStatusMark kind={sample.statusKind} display={statusDisplay} />
    ),
    pin:
      showPin &&
      (sample.pinned || (reveal.revealed && preferences.showQuickActions)) ? (
        <PinButton pinned={sample.pinned} onToggle={() => undefined} />
      ) : null,
    title: (
      <span
        className={cn(
          "block text-sm",
          titleWrap ? "line-clamp-2 break-words leading-snug" : "truncate",
          sample.statusKind === "waiting" || sample.statusKind === "unread"
            ? "font-medium text-foreground"
            : sample.statusKind === "idle"
              ? "text-foreground/85"
              : "text-foreground",
        )}
      >
        {sample.title}
      </span>
    ),
    time: showTime ? (
      <span
        data-harbor-root-time=""
        className="flex h-4 shrink-0 items-center whitespace-nowrap"
      >
        <SampleTimeSlot
          sample={sample}
          statusDisplay={statusDisplay}
          rowStatusLabel={rowStatusLabel}
        />
      </span>
    ) : null,
    project:
      projectPlacement.visible &&
      (projectPlacement.form === "always" || sample.isCrossProject) ? (
        <InlineProjectChip
          name={sample.project.name}
          color={sample.project.color}
        />
      ) : null,
    branch:
      branchPlacement.visible && sample.branch !== null ? (
        branchPlacement.form === "compact" ? (
          <span
            title={`Branch: ${sample.branch}`}
            className="inline-flex shrink-0 items-center text-muted-foreground/75"
          >
            <Icon
              name={sample.isWorktree ? "FolderGit" : "GitBranch"}
              className="size-3 shrink-0"
              aria-hidden
            />
          </span>
        ) : (
          <span className="inline-flex min-w-0 max-w-[8rem] items-center gap-1 truncate text-2xs text-muted-foreground">
            <Icon
              name={sample.isWorktree ? "FolderGit" : "GitBranch"}
              className="size-3 shrink-0 text-muted-foreground/60"
              aria-hidden
            />
            <span className="truncate font-mono">{sample.branch}</span>
          </span>
        )
      ) : null,
    conflict: showConflict && sample.conflict ? <WorkspaceConflictBadge /> : null,
    host: showHost ? (
      <HostDeviceBadge
        hostName={hostName}
        remote={remoteHost !== null}
        compact={hostVis.compact}
      />
    ) : null,
    diff: showDiff ? <ChangeCounts changes={sample.diff} /> : null,
    pullRequest:
      showPr && sample.pr !== null ? (
        <span
          className="font-mono text-2xs whitespace-nowrap"
          style={{
            color:
              sample.pr.tone === "merged"
                ? "var(--harbor-pr-merged)"
                : "var(--harbor-pr-ready)",
          }}
        >
          #{sample.pr.number}
        </span>
      ) : null,
    subagents:
      showSubagents && sample.subagents > 0 ? (
        <SubagentBadge count={sample.subagents} />
      ) : null,
    children: showChildren ? (
      childrenPlacement.form === "chip" ? (
        <span
          className={STATE_CHIP_CLASS}
          style={{ color: "var(--harbor-status-working)" }}
        >
          <span className="size-1.5 rounded-full bg-current" />
          <span>{sample.childCount}</span>
        </span>
      ) : (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onToggleExpandChildren();
          }}
          className={cn(
            STATE_CHIP_CLASS,
            "pointer-events-auto relative z-20 cursor-pointer hover:bg-current/20",
          )}
          style={{ color: "var(--harbor-status-working)" }}
        >
          <span className="size-1.5 rounded-full bg-current" />
          <span>{sample.childCount}</span>
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3 transition-transform",
              childExpanded && "rotate-180",
            )}
            aria-hidden
          />
        </button>
      )
    ) : null,
    provider:
      showProvider && !showChildren ? (
        <span className="rounded bg-muted/70 px-1 py-0.5 text-2xs text-muted-foreground">
          {sample.provider}
        </span>
      ) : null,
  };

  const hoverActions =
    reveal.revealed && preferences.showQuickActions ? (
      <span className="pointer-events-auto relative z-20 flex items-center gap-0.5">
        {showPin ? (
          <PinButton
            pinned={sample.pinned}
            onToggle={() => undefined}
            className="mr-0"
          />
        ) : null}
        <ParkButton
          tone="snooze"
          label="Snooze"
          icon="Clock"
          onActivate={() => undefined}
        />
        <ParkButton
          tone="settle"
          label="Settle"
          icon="Archive"
          onActivate={() => undefined}
        />
      </span>
    ) : null;

  return (
    <div>
      <div
        ref={reveal.ref}
        {...reveal.handlers}
        className={cn(
          "group/root relative rounded-md pl-1.5 pr-2 transition-colors",
          compactRow ? "min-h-6.5 py-0.5" : "min-h-[2.625rem] py-1",
          selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
        )}
      >
        <button
          type="button"
          aria-pressed={selected}
          aria-label={`Preview sample: ${sample.title}`}
          onClick={onToggleSelect}
          className="absolute inset-0 z-10 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <ThreadRowLines
          layout={rowLayout}
          slots={slots}
          actionsOverlay={hoverActions}
          hoverActionsRevealed={Boolean(hoverActions)}
          receded={sample.statusKind === "idle"}
        />
      </div>
      {showChildTree ? (
        <div className="ml-3.5 border-l-[1.5px] border-sidebar-border pl-2.5 py-0.5">
          <div className="flex items-center gap-1.5 text-xs">
            <span
              className="size-1.5 rounded-full"
              style={{ backgroundColor: "var(--harbor-status-waiting)" }}
            />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
              Verify retry tests in worktree
            </span>
            <span className="text-2xs tabular-nums text-muted-foreground">
              1m
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive preview rendering real `<ThreadRowLines>` rows inside a
 * resizable sidebar-width frame with machine count simulation & shuffle controls.
 */
export function RowLayoutPreview({
  preferences,
}: {
  readonly preferences: HarborPreferences;
}) {
  const [multipleMachines, setMultipleMachines] = useState(true);
  const [seed, setSeed] = useState(0);
  const [previewWidth, setPreviewWidth] = useState(DEFAULT_PREVIEW_WIDTH);
  const [selectedId, setSelectedId] = useState<string | null>("sample-working");
  const [childExpanded, setChildExpanded] = useState(true);
  const resizingRef = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );

  useEffect(() => {
    setChildExpanded(preferences.defaultChildrenExpanded);
  }, [preferences.defaultChildrenExpanded]);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const active = resizingRef.current;
      if (!active) return;
      const delta = event.clientX - active.startX;
      setPreviewWidth(
        Math.max(
          MIN_PREVIEW_WIDTH,
          Math.min(MAX_PREVIEW_WIDTH, Math.round(active.startWidth + delta)),
        ),
      );
    };
    const onPointerUp = () => {
      resizingRef.current = null;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, []);

  const samples = buildSampleThreads(seed);

  return (
    <div
      data-testid="sidebar-row-preview"
      data-harbor-text-size={preferences.sidebarTextSize}
      style={harborPreferenceStyle(preferences)}
      className="space-y-2.5 rounded-xl border border-border/70 bg-muted/20 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Live preview
          </span>
          <button
            type="button"
            title="Reset preview width to default (304px)"
            onClick={() => setPreviewWidth(DEFAULT_PREVIEW_WIDTH)}
            className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground hover:text-foreground"
          >
            {previewWidth}px
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <fieldset className="m-0 inline-flex items-center rounded-md border border-border/70 bg-background/80 p-0.5 text-xs">
            <legend className="sr-only">Preview host topology</legend>
            {[
              { value: false, label: "One machine" },
              { value: true, label: "Multi-machine" },
            ].map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={multipleMachines === option.value}
                onClick={() => setMultipleMachines(option.value)}
                className={cn(
                  "rounded px-2 py-1 text-xs font-medium transition-colors",
                  multipleMachines === option.value
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </fieldset>

          <button
            type="button"
            onClick={() => setSeed((value) => value + 1)}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Icon name="ArrowTurnBackward" className="size-3" aria-hidden />
            <span>Randomize</span>
          </button>
        </div>
      </div>

      <div className="flex justify-center overflow-x-auto rounded-lg border border-border/60 bg-muted/40 px-3 py-3">
        <div
          data-harbor-preview-frame=""
          style={{ width: previewWidth }}
          className="relative max-w-full shrink-0 rounded-lg border border-border/70 bg-background p-1.5 pr-3 shadow-xs"
        >
          <div className="space-y-0.5">
            {samples.map((sample) => (
              <PreviewSampleCard
                key={sample.id}
                sample={sample}
                selected={selectedId === sample.id}
                multipleMachines={multipleMachines}
                childExpanded={childExpanded}
                preferences={preferences}
                onToggleExpandChildren={() => setChildExpanded((prev) => !prev)}
                onToggleSelect={() =>
                  setSelectedId((prev) =>
                    prev === sample.id ? null : sample.id,
                  )
                }
              />
            ))}
          </div>

          <button
            type="button"
            aria-label="Resize sidebar preview width"
            title="Drag horizontally or press Left/Right arrow keys to test narrow vs wide sidebar widths"
            onPointerDown={(event) => {
              event.preventDefault();
              resizingRef.current = {
                startX: event.clientX,
                startWidth: previewWidth,
              };
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                const delta = event.key === "ArrowRight" ? 12 : -12;
                setPreviewWidth((prev) =>
                  Math.max(
                    MIN_PREVIEW_WIDTH,
                    Math.min(MAX_PREVIEW_WIDTH, prev + delta),
                  ),
                );
              }
            }}
            className="absolute inset-y-2 right-0.5 flex w-2 cursor-ew-resize items-center justify-center rounded hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span className="h-7 w-0.5 rounded-full bg-border" />
          </button>
        </div>
      </div>

      <p className="text-2xs text-muted-foreground">
        Drag the right edge of the preview frame to test wrapping and truncation at any width.
      </p>
    </div>
  );
}
