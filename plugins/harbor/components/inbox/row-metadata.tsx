import { UrlLink, experimental_Icon as HostIcon } from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb-ui/icon";
import { HarborTooltip } from "@/components/ui/tooltip";
import { semanticStateToneClass } from "@/lib/domain/attention-state";
import {
  classifyHostDeviceKind,
  shortHostLabel,
  type HostDeviceKind,
  type HostSummary,
} from "@/lib/domain/host-identity";
import type { DiffDisplayMode } from "@/lib/domain/constants";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import {
  describeDiffDisplay,
  type WorkspaceChangeCount,
} from "@/lib/domain/workspace";
import { cn } from "@/lib/ui/utils";

export function PullRequestMetadata({
  pullRequest,
  interactive = true,
}: {
  pullRequest: WorkspacePullRequest;
  interactive?: boolean;
}) {
  const presentation = pullRequestPresentation(pullRequest);
  const semanticColor = `var(--harbor-pr-${presentation.colorRole}, currentColor)`;
  const label = `${presentation.label} pull request ${pullRequest.number}: ${pullRequest.title}`;
  const content = (
    <>
      <span className="shrink-0 font-mono text-muted-foreground/80">
        #{pullRequest.number}
      </span>
      <span
        data-harbor-pr-state={presentation.colorRole}
        className={`inline-flex size-4 shrink-0 items-center justify-center rounded ${semanticStateToneClass(presentation.tone)}`}
        style={{
          color: semanticColor,
          backgroundColor: `color-mix(in srgb, ${semanticColor} 24%, transparent)`,
        }}
      >
        <Icon name={presentation.icon} className="size-3" aria-hidden />
      </span>
    </>
  );

  if (!interactive) {
    return (
      <span
        className="pointer-events-none relative flex h-4 min-w-0 items-center gap-1.5 text-2xs text-muted-foreground"
        title={`${presentation.label}: ${pullRequest.title}`}
      >
        <span className="sr-only">{label}</span>
        <span aria-hidden className="contents">
          {content}
        </span>
      </span>
    );
  }

  // Number first; the semantic PR icon deliberately owns the far-right edge.
  return (
    <HarborTooltip
      content={
        <>
          <span className="block font-semibold">
            {presentation.label} · #{pullRequest.number}
          </span>
          <span className="mt-0.5 block max-w-52 whitespace-normal break-words text-muted-foreground">
            {pullRequest.title}
          </span>
        </>
      }
      className="max-w-56"
    >
      <UrlLink
        href={pullRequest.url}
        onClick={(event) => event.stopPropagation()}
        className="pointer-events-auto relative flex h-4 min-w-0 items-center gap-1.5 text-2xs text-muted-foreground hover:text-foreground"
        aria-label={label}
      >
        {content}
      </UrlLink>
    </HarborTooltip>
  );
}

/**
 * In-turn subagents: activity on this thread rather than threads under it.
 *
 * bb's own documentation draws the line explicitly. A fork or a side chat is a
 * **child thread**; a subagent the agent spawns inside a turn is
 * `activity.backgroundAgents` on its parent. The two overlap — an agent that
 * forks a thread and then waits on it shows both — but they are not the same
 * thing, so they get separate badges instead of one merged number. A single
 * figure would tell the user a thread has four children when it has one child
 * and three helpers.
 *
 * The glyph is a stand-in: the icon set this sidebar vendors has no agent mark,
 * so the count and the label carry the meaning and the glyph only says "this is
 * a count of work", the way the child disclosure's chevron says "this opens".
 */
export function SubagentBadge({ count }: { count: number }) {
  const label = `${count} subagent${count === 1 ? "" : "s"} running`;
  return (
    <span
      title={label}
      className="pointer-events-none flex h-4 shrink-0 items-center gap-0.5 rounded bg-muted px-1 text-2xs tabular-nums text-muted-foreground"
    >
      <Icon name="Workflow" className="size-3" aria-hidden />
      <span className="sr-only">{label}</span>
      <span aria-hidden>{count}</span>
    </span>
  );
}

/** Crisp 12px inline device glyph immune to host icon registry omissions. */
export function HostDeviceIcon({
  kind,
  className,
}: {
  readonly kind: HostDeviceKind;
  readonly className?: string;
}) {
  const shared = cn("size-3 shrink-0", className);
  if (kind === "laptop") {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={shared}
      >
        <rect x="2.5" y="3" width="11" height="7.5" rx="1.2" />
        <path d="M1.2 12.5h13.6" />
      </svg>
    );
  }
  if (kind === "desktop") {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={shared}
      >
        <rect x="2" y="2.5" width="12" height="8.5" rx="1.2" />
        <path d="M8 11v2.5M5.5 13.5h5" />
      </svg>
    );
  }
  if (kind === "cloud") {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={shared}
      >
        <path d="M4.5 12.5h7.2a2.6 2.6 0 0 0 .3-5.18A3.8 3.8 0 0 0 4.6 6.2 2.9 2.9 0 0 0 4.5 12.5Z" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={shared}
    >
      <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
      <rect x="2" y="9" width="12" height="4.5" rx="1" />
      <circle cx="4.5" cy="4.75" r="0.6" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="11.25" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Compact machine indicator pill showing OS+device icon and optional short hostname. */
export function HostDeviceBadge({
  hostName,
  hostMeta,
  hostIcon,
  remote = false,
  compact = false,
  className,
}: {
  readonly hostName: string;
  readonly hostMeta?: HostSummary | null;
  readonly hostIcon?: string | null;
  readonly remote?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const kind = classifyHostDeviceKind({ name: hostName, hostMeta });
  const resolvedIcon =
    hostIcon !== undefined && hostIcon !== null && hostIcon.length > 0
      ? hostIcon
      : hostMeta?.icon !== undefined && hostMeta.icon.length > 0
        ? hostMeta.icon
        : null;
  const disconnected = hostMeta?.status === "disconnected";
  const statusSuffix = disconnected ? " (disconnected)" : "";
  const title = `${remote ? "Remote host" : "Host"}: ${hostName}${statusSuffix}`;

  return (
    <span
      data-harbor-host-badge={remote ? "remote" : "local"}
      title={title}
      className={cn(
        "pointer-events-none inline-flex min-w-0 max-w-full shrink items-center gap-1 overflow-hidden rounded px-1 text-2xs leading-none",
        compact ? "h-4" : "h-4 max-w-[7.5rem]",
        disconnected
          ? "bg-destructive/10 text-destructive"
          : remote
            ? "bg-sidebar-accent/80 text-foreground/85"
            : "bg-muted/70 text-muted-foreground",
        className,
      )}
    >
      {resolvedIcon !== null ? (
        <HostIcon
          name={resolvedIcon}
          className={cn(compact ? "size-3" : "size-2.5", "shrink-0 opacity-85")}
          aria-hidden
        />
      ) : (
        <HostDeviceIcon
          kind={kind}
          className={cn(compact ? "size-3" : "size-2.5", "opacity-85")}
        />
      )}
      {compact ? (
        <span className="sr-only">{title}</span>
      ) : (
        <span className="truncate font-medium">{shortHostLabel(hostName)}</span>
      )}
    </span>
  );
}

/** Uncommitted git additions/deletions badge shared by workspace and thread rows. */
export function ChangeCounts({
  changes,
  mode = "full",
  className,
}: {
  readonly changes: WorkspaceChangeCount | null;
  readonly mode?: DiffDisplayMode;
  readonly className?: string;
}) {
  const desc = describeDiffDisplay(changes, mode);
  if (desc === null) return null;
  if (desc.kind === "dot") {
    return (
      <span
        data-harbor-diff-counts=""
        data-harbor-diff-mode="dot"
        title={desc.tooltip}
        className={cn(
          "pointer-events-none inline-flex shrink-0 items-center justify-center",
          className,
        )}
      >
        <span aria-hidden className="size-1.5 rounded-full bg-amber-500/85" />
        <span className="sr-only">{desc.tooltip}</span>
      </span>
    );
  }
  if (desc.kind === "compact") {
    const toneClass =
      desc.tone === "add"
        ? "text-success-foreground"
        : desc.tone === "del"
          ? "text-destructive"
          : "text-muted-foreground";
    return (
      <span
        data-harbor-diff-counts=""
        data-harbor-diff-mode={mode}
        title={desc.tooltip}
        className={cn(
          "pointer-events-none inline-flex shrink-0 items-center font-mono text-2xs tabular-nums",
          toneClass,
          className,
        )}
      >
        {desc.text}
      </span>
    );
  }
  return (
    <span
      data-harbor-diff-counts=""
      title={desc.tooltip}
      className={cn(
        "pointer-events-none inline-flex shrink-0 items-center gap-0.5 font-mono text-2xs tabular-nums",
        className,
      )}
    >
      {desc.insertionsText !== null ? (
        <span className="text-success-foreground">{desc.insertionsText}</span>
      ) : null}
      {desc.deletionsText !== null ? (
        <span className="text-destructive">{desc.deletionsText}</span>
      ) : null}
    </span>
  );
}

/** Alert marker when two or more active threads target the same workspace checkout. */
export function WorkspaceConflictBadge({
  className,
}: {
  readonly className?: string;
}) {
  const label = "Multiple active threads sharing this workspace";
  return (
    <span
      role="img"
      data-harbor-workspace-conflict=""
      title={label}
      aria-label={label}
      className={cn(
        "pointer-events-none inline-flex size-4 shrink-0 items-center justify-center rounded text-amber-600 dark:text-amber-400",
        className,
      )}
    >
      <Icon name="AlertTriangle" className="size-3" aria-hidden />
    </span>
  );
}

/** Compact project pill for cross-project lists (`Focus`, `Working`, and `Pinned`). */
export function InlineProjectChip({
  name,
  color,
  iconSrc,
}: {
  readonly name: string;
  readonly color: string;
  readonly iconSrc?: string;
}) {
  return (
    <span
      data-harbor-project-chip=""
      title={`Project: ${name}`}
      className="pointer-events-none inline-flex h-4 min-w-0 max-w-[5.25rem] shrink items-center gap-1 rounded bg-muted/65 px-1 text-2xs font-medium text-foreground/80"
    >
      {iconSrc ? (
        <img
          alt=""
          src={iconSrc}
          className="size-2.5 shrink-0 rounded-[2px] object-contain"
        />
      ) : (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
      )}
      <span className="truncate">{name}</span>
    </span>
  );
}
