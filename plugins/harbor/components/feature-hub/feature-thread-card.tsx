import { useState } from "react";
import { experimental_ThreadActionsMenu as ThreadActionsMenu } from "@get-bb/plugin-sdk/app";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { Icon } from "@bb-ui/icon";
import type { ThreadSemanticSummary } from "@/components/feature-hub/use-thread-summaries";
import type { FeatureThreadCardModel } from "@/lib/domain/feature-thread-board";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import { cn } from "@/lib/ui/utils";

/**
 * One thread row on the Feature Hub `Threads` board.
 *
 * The entire card surface opens the thread, while quick actions (`Stop`,
 * `Settle`, `Unlink`) float over the top-right corner on hover/focus so resting
 * timestamps sit flush with the right edge with zero ghost gap.
 */
export function FeatureThreadCard({
  card,
  summary,
  isCurrent,
  now,
  actionBusy,
  onOpen,
  onStop,
  onSettle,
  onUnlink,
}: {
  readonly card: FeatureThreadCardModel;
  readonly summary: ThreadSemanticSummary | null;
  readonly isCurrent: boolean;
  readonly now: number;
  readonly actionBusy: boolean;
  readonly onOpen: () => void;
  readonly onStop?: () => void;
  readonly onSettle?: () => void;
  readonly onUnlink?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const coarse = usePointerCoarse();
  const title = threadDisplayTitle(card.thread);
  const prView = card.pullRequest ? pullRequestPresentation(card.pullRequest) : null;
  const relTime = relativeTimeLabel(card.thread.updatedAt, now);

  const canStop = card.status === "working" && onStop !== undefined;
  const canSettle =
    card.status !== "settled" && card.status !== "working" && onSettle !== undefined;
  const canUnlink = card.isLinked && onUnlink !== undefined;
  const hasQuickActions = true;

  const statusIcon = (() => {
    switch (card.status) {
      case "failed":
        return (
          <Icon
            name="AlertCircle"
            className="size-3.5 shrink-0 text-destructive"
            aria-label="Failed"
          />
        );
      case "needs-you":
        return (
          <Icon
            name="AlertTriangle"
            className="harbor-text-warning size-3.5 shrink-0"
            aria-label="Needs you"
          />
        );
      case "working":
        return (
          <Icon
            name="Loading"
            className="size-3.5 shrink-0 animate-spin text-primary"
            aria-label="Working"
          />
        );
      case "unread":
        return (
          <span
            className="size-2 shrink-0 rounded-full bg-primary"
            title="Unread"
            aria-hidden="true"
          />
        );
      case "settled":
        return (
          <Icon
            name="Check"
            className="harbor-text-success size-3.5 shrink-0"
            aria-label="Settled"
          />
        );
      case "idle":
        return (
          <span
            className="size-2 shrink-0 rounded-full bg-muted-foreground/40"
            title="Idle"
            aria-hidden="true"
          />
        );
    }
  })();

  const quickActionsContent = (
    <>
      {canStop ? (
        <button
          type="button"
          disabled={actionBusy}
          title="Stop running turn"
          aria-label="Stop running turn"
          onClick={(e) => {
            e.stopPropagation();
            onStop?.();
          }}
          className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-50"
        >
          <span className="size-2 rounded-[1px] bg-current" aria-hidden="true" />
          <span>Stop</span>
        </button>
      ) : null}
      {canSettle ? (
        <button
          type="button"
          disabled={actionBusy}
          title="Settle thread"
          aria-label="Settle thread"
          onClick={(e) => {
            e.stopPropagation();
            onSettle?.();
          }}
          className="inline-flex h-5 items-center gap-0.5 rounded px-1.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <Icon name="Check" className="size-3" aria-hidden />
          <span>Settle</span>
        </button>
      ) : null}
      {canUnlink ? (
        <button
          type="button"
          disabled={actionBusy}
          title="Unlink from feature (keeps thread in its project)"
          aria-label="Unlink from feature"
          onClick={(e) => {
            e.stopPropagation();
            onUnlink?.();
          }}
          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          <Icon name="CircleX" className="size-3" aria-hidden />
        </button>
      ) : null}
      <ThreadActionsMenu
        thread={{ id: card.thread.id }}
        align="end"
        onOpenChange={setMenuOpen}
        trigger={(triggerProps) => (
          <button
            type="button"
            {...triggerProps}
            aria-label={`More actions for ${title}`}
            title="More actions"
            disabled={actionBusy || triggerProps.disabled}
            onClick={(e) => {
              e.stopPropagation();
              triggerProps.onClick?.(e);
            }}
            className={cn(
              "inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
              triggerProps.className,
            )}
          >
            <Icon name="MoreHorizontal" className="size-3" aria-hidden />
          </button>
        )}
      />
    </>
  );

  return (
    <li
      data-harbor-feature-thread={card.thread.id}
      className={cn(
        "group relative flex flex-col gap-1 rounded-md border px-2.5 py-2 transition-colors",
        isCurrent
          ? "border-primary/40 bg-accent/35"
          : "border-border/80 bg-background hover:border-border hover:bg-muted/25",
      )}
    >
      <button
        type="button"
        aria-current={isCurrent ? "page" : undefined}
        aria-label={`Open thread ${title}`}
        onClick={onOpen}
        className="absolute inset-0 z-[1] rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />

      {/* Row 1: status + title + timestamp (or inline actions on touch devices) */}
      <div className="pointer-events-none relative flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {statusIcon}
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {title}
          </span>
          {isCurrent ? (
            <span className="shrink-0 rounded bg-primary/15 px-1 py-0.5 text-[10px] font-medium text-primary">
              Current
            </span>
          ) : null}
        </div>
        {coarse ? (
          <div className="pointer-events-auto relative z-[2] flex shrink-0 items-center gap-0.5 rounded-md bg-background/95 px-1 py-0.5 ring-1 ring-border/70">
            {quickActionsContent}
          </div>
        ) : relTime ? (
          <span
            className={cn(
              "shrink-0 text-[10px] tabular-nums text-muted-foreground transition-opacity",
              hasQuickActions && "group-hover:opacity-0 group-focus-within:opacity-0",
              menuOpen && "opacity-0",
            )}
          >
            {relTime}
          </span>
        ) : null}
      </div>

      {/* Desktop floating hover/focus quick actions (zero resting layout space; pointer-events disabled while hidden) */}
      {!coarse && hasQuickActions ? (
        <div
          className={cn(
            "absolute right-1.5 top-1.5 z-[2] flex items-center gap-0.5 rounded-md bg-background/95 px-1 py-0.5 shadow-xs ring-1 ring-border/70 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
            menuOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
          )}
        >
          {quickActionsContent}
        </div>
      ) : null}

      {/* Row 2: live semantic subtitle */}
      {summary !== null ? (
        <div
          className={cn(
            "pointer-events-none relative line-clamp-1 pl-5 text-2xs",
            summary.kind === "question" || summary.kind === "approval"
              ? "harbor-text-warning font-medium"
              : "text-muted-foreground",
          )}
          title={summary.text}
        >
          {summary.text}
        </div>
      ) : null}

      {/* Row 3: location + branch + PR + hierarchy (never stamps shared-checkout diff) */}
      <div className="pointer-events-none relative flex flex-wrap items-center gap-1.5 pl-5 text-[10px] text-muted-foreground">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium",
            card.isLinked || card.origin === "linked"
              ? "bg-primary/10 text-primary"
              : "bg-muted text-foreground/80",
          )}
        >
          <Icon
            name={
              card.isLinked || card.origin === "linked"
                ? "Link"
                : card.origin === "root"
                  ? "Layers"
                  : "FolderGit"
            }
            className="size-2.5"
            aria-hidden
          />
          <span className="max-w-[10.5rem] truncate">
            {card.isLinked ? `Linked · ${card.locationLabel}` : card.locationLabel}
          </span>
        </span>

        {card.branchName ? (
          <span className="inline-flex max-w-[7.5rem] items-center gap-0.5 truncate font-mono">
            <Icon name="GitBranch" className="size-2.5 shrink-0 opacity-70" aria-hidden />
            <span className="truncate">{card.branchName}</span>
          </span>
        ) : null}

        {card.pullRequest && prView ? (
          <a
            href={card.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            title={card.pullRequest.title}
            className="pointer-events-auto relative z-[2] inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-foreground hover:bg-accent"
          >
            <span className="font-mono">#{card.pullRequest.number}</span>
            <span>{prView.label}</span>
          </a>
        ) : null}

        {card.parentTitle ? (
          <span className="truncate opacity-80" title={`Child of ${card.parentTitle}`}>
            ↳ {card.parentTitle}
          </span>
        ) : null}

        {card.childCount > 0 ? (
          <span className="tabular-nums">
            {card.childCount} {card.childCount === 1 ? "child" : "children"}
          </span>
        ) : null}

        {coarse && relTime ? (
          <span className="ml-auto shrink-0 tabular-nums">{relTime}</span>
        ) : null}
      </div>
    </li>
  );
}
