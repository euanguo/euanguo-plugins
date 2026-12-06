import { Icon } from "@bb-ui/icon";
import type { ThreadSemanticSummary } from "@/components/feature-hub/use-thread-summaries";
import type {
  FeatureSpaceBoardModel,
  SpaceThreadCardModel,
} from "@/lib/domain/feature-space-board";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import { cn } from "@/lib/ui/utils";

export function SpaceThreadCard({
  card,
  summary,
  isCurrent,
  now,
  unlinking,
  onOpen,
  onUnlink,
}: {
  readonly card: SpaceThreadCardModel;
  readonly summary: ThreadSemanticSummary | null;
  readonly isCurrent: boolean;
  readonly now: number;
  readonly unlinking: boolean;
  readonly onOpen: () => void;
  readonly onUnlink: () => void;
}) {
  const title = threadDisplayTitle(card.thread);
  const prView = card.pullRequest ? pullRequestPresentation(card.pullRequest) : null;
  const relTime = relativeTimeLabel(card.thread.updatedAt, now);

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

  return (
    <li
      data-harbor-space-card={card.thread.id}
      className={cn(
        "group relative flex flex-col gap-1 rounded-md border px-2.5 py-2 transition-colors",
        isCurrent
          ? "border-primary/40 bg-accent/35"
          : "border-border/80 bg-background hover:border-border hover:bg-muted/25",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:underline"
        >
          {statusIcon}
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {title}
          </span>
          {isCurrent ? (
            <span className="shrink-0 rounded bg-primary/15 px-1 py-0.5 text-[10px] font-medium text-primary">
              Current
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
          {relTime ? <span className="tabular-nums">{relTime}</span> : null}
          {card.isLinked ? (
            <button
              type="button"
              disabled={unlinking}
              title="Unlink from feature (keeps thread in project)"
              aria-label="Unlink from feature"
              onClick={onUnlink}
              className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-50"
            >
              <Icon name="CircleX" className="size-3" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      {/* Live semantic subtitle (question / approval / step / assistant takeaway) */}
      {summary !== null ? (
        <div
          className={cn(
            "line-clamp-1 pl-5 text-2xs",
            summary.kind === "question" || summary.kind === "approval"
              ? "harbor-text-warning font-medium"
              : "text-muted-foreground",
          )}
          title={summary.text}
        >
          {summary.text}
        </div>
      ) : null}

      {/* Metadata footer */}
      <div className="flex flex-wrap items-center gap-1.5 pl-5 text-[10px] text-muted-foreground">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium",
            card.isLinked
              ? "bg-primary/10 text-primary"
              : "bg-muted text-foreground/80",
          )}
        >
          <Icon
            name={
              card.isLinked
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
          <span className="inline-flex max-w-[7rem] items-center gap-0.5 truncate font-mono">
            <Icon name="GitBranch" className="size-2.5 shrink-0 opacity-70" aria-hidden />
            <span className="truncate">{card.branchName}</span>
          </span>
        ) : null}

        {card.changes && (card.changes.insertions > 0 || card.changes.deletions > 0) ? (
          <span className="font-mono tabular-nums">
            <span className="harbor-text-success">+{card.changes.insertions}</span>{" "}
            <span className="text-destructive">-{card.changes.deletions}</span>
          </span>
        ) : null}

        {card.pullRequest && prView ? (
          <a
            href={card.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            title={card.pullRequest.title}
            className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-foreground hover:bg-accent"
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
      </div>
    </li>
  );
}

export function DeliveryPulseBar({
  board,
  onOpenChanges,
}: {
  readonly board: FeatureSpaceBoardModel;
  readonly onOpenChanges: () => void;
}) {
  const { pulse } = board;
  const total = Math.max(pulse.total, 1);
  const pct = (value: number) => `${Math.round((value / total) * 100)}%`;

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-muted/15 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <span className="font-medium text-foreground">Pulse</span>
          {pulse.blocked > 0 ? (
            <span className="harbor-text-warning font-medium">
              {pulse.blocked} blocked
            </span>
          ) : null}
          {pulse.working > 0 ? (
            <span className="text-primary font-medium">{pulse.working} working</span>
          ) : null}
          <span>{pulse.ready} ready</span>
          {pulse.shipped > 0 ? (
            <span className="harbor-text-success font-medium">
              {pulse.shipped} shipped
            </span>
          ) : null}
          {pulse.archived > 0 ? <span>{pulse.archived} settled</span> : null}
        </div>
        <button
          type="button"
          onClick={onOpenChanges}
          className="inline-flex items-center gap-0.5 text-[10px] font-medium text-foreground/80 hover:text-foreground"
        >
          <span>Delivery Matrix</span>
          <Icon name="ArrowRight" className="size-2.5" aria-hidden />
        </button>
      </div>
      {pulse.total > 0 ? (
        <div
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
          aria-hidden="true"
        >
          {pulse.blocked > 0 ? (
            <span className="bg-amber-500" style={{ width: pct(pulse.blocked) }} />
          ) : null}
          {pulse.working > 0 ? (
            <span className="bg-primary" style={{ width: pct(pulse.working) }} />
          ) : null}
          {pulse.ready > 0 ? (
            <span className="bg-muted-foreground/35" style={{ width: pct(pulse.ready) }} />
          ) : null}
          {pulse.shipped > 0 ? (
            <span className="bg-emerald-500" style={{ width: pct(pulse.shipped) }} />
          ) : null}
          {pulse.archived > 0 ? (
            <span className="bg-muted-foreground/20" style={{ width: pct(pulse.archived) }} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
