import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/ui/utils";
import { semanticStateToneClass } from "@/lib/domain/attention-state";
import { resolveStatusSlot, threadStatus } from "@/lib/domain/status-slot";
import type {
  RowStatusLabelMode,
  StatusDisplay,
} from "@/lib/schemas/settings";
import { useWorkingSinceContext } from "@/hooks/use-working-since";

export { threadStatus, type ThreadStatus } from "@/lib/domain/status-slot";

/**
 * The row's trailing slot for content that is actually rendered.
 *
 * Hover-only actions use an overlay instead. Keeping this slot intrinsic means
 * a row with one status glyph or one age label does not reserve the width of a
 * hypothetical action cluster.
 */
export const STATUS_SLOT_CLASS = "flex shrink-0 items-center justify-end";

/**
 * The box every trailing glyph sits in, whatever its artwork measures.
 *
 * The status glyph, the provider glyph and a shelf's chevron all end a line at
 * the same inset, but they are drawn at different sizes. A shared box centres
 * each one on the same vertical axis, so right-aligning the boxes lines the
 * icons up instead of leaving them one or two pixels apart.
 */
export const TRAILING_GLYPH_BOX_CLASS =
  "flex size-3.5 shrink-0 items-center justify-center";

const WAITING_AGE_CLASS =
  "tabular-nums text-2xs font-medium text-[color:var(--harbor-status-waiting,var(--warning-text,var(--warning)))] opacity-90";
const FAILED_AGE_CLASS =
  "tabular-nums text-2xs font-medium text-destructive/90";
const WARNING_BADGE_CLASS =
  "bg-amber-500/12 text-[color:var(--harbor-status-waiting,var(--warning-text,var(--warning)))]";

/**
 * Orthogonal trailing status / duration / relative-age slot.
 *
 * When a left status indicator (`dot` | `icon`) is already visible and
 * `rowStatusLabel === "smart"`, avoids duplicating `Unread` / `Working` text:
 * unread renders relative age (`12m`), live runs render a compact elapsed
 * timer (`<1m`, `5m`), and blocking runs render severity-tinted relative age.
 */
export function StatusOrTime({
  thread,
  now,
  statusDisplay = "dot",
  rowStatusLabel = "smart",
}: {
  thread: PluginSidebarThread;
  /** Quantized clock, shared by every row in one render. */
  now: number;
  /** Left status marker visibility, used by `smart` mode to avoid repeating dots. */
  statusDisplay?: StatusDisplay;
  /** Explicit status label display mode (`smart` | `always` | `off`). */
  rowStatusLabel?: RowStatusLabelMode;
}) {
  const workingSince = useWorkingSinceContext();
  const resolved = resolveStatusSlot({
    thread,
    now,
    workingStartedAt: workingSince.get(thread.id),
    statusDisplay,
    rowStatusLabel,
  });

  if (resolved.kind === "duration") {
    return (
      <span
        title={resolved.tooltip ?? undefined}
        className="max-w-full truncate rounded bg-primary/10 px-1 text-2xs font-medium tabular-nums text-primary"
      >
        {resolved.ariaLabel ? (
          <>
            <span className="sr-only">{resolved.ariaLabel}</span>
            <span aria-hidden>{resolved.text}</span>
          </>
        ) : (
          resolved.text
        )}
      </span>
    );
  }

  if (resolved.kind === "badge") {
    const toneClass =
      resolved.tone === "destructive"
        ? semanticStateToneClass("destructive")
        : resolved.tone === "warning"
          ? WARNING_BADGE_CLASS
          : resolved.tone === "muted"
            ? semanticStateToneClass("muted")
            : semanticStateToneClass("primary");
    return (
      <span
        title={resolved.tooltip ?? undefined}
        className={cn(
          "max-w-full truncate rounded px-1 text-2xs font-semibold",
          threadStatus(thread)?.showsDuration && "tabular-nums",
          toneClass,
        )}
      >
        {resolved.ariaLabel ? (
          <>
            <span className="sr-only">{resolved.ariaLabel}</span>
            <span aria-hidden>{resolved.text}</span>
          </>
        ) : (
          resolved.text
        )}
      </span>
    );
  }

  const ageClass =
    resolved.tone === "waiting-age"
      ? WAITING_AGE_CLASS
      : resolved.tone === "failed-age"
        ? FAILED_AGE_CLASS
        : "tabular-nums text-2xs text-muted-foreground";

  return (
    <span title={resolved.tooltip ?? undefined} className={ageClass}>
      {resolved.ariaLabel ? (
        <>
          <span className="sr-only">{resolved.ariaLabel}</span>
          <span aria-hidden>{resolved.text}</span>
        </>
      ) : (
        resolved.text
      )}
    </span>
  );
}
