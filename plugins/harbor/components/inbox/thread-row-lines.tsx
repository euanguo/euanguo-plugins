import type { ReactNode } from "react";
import type {
  SidebarRowLayout,
  SidebarRowToken,
} from "@/lib/domain/thread-row-layout";
import { cn } from "@/lib/ui/utils";

export interface ThreadRowTokenSlots {
  readonly status?: ReactNode;
  readonly pin?: ReactNode;
  readonly title: ReactNode;
  readonly time?: ReactNode;
  readonly project?: ReactNode;
  readonly branch?: ReactNode;
  readonly conflict?: ReactNode;
  readonly host?: ReactNode;
  readonly diff?: ReactNode;
  readonly pullRequest?: ReactNode;
  readonly subagents?: ReactNode;
  readonly children?: ReactNode;
  readonly provider?: ReactNode;
}

function renderSlotForToken(
  token: SidebarRowToken,
  slots: ThreadRowTokenSlots,
  actionsOverlay?: ReactNode,
  replaceTimeWithActions = false,
): ReactNode {
  if (token.id === "spacer") {
    return <span key={token.key} aria-hidden className="min-w-1 flex-1" />;
  }
  if (token.id === "time") {
    if (replaceTimeWithActions && actionsOverlay !== undefined && actionsOverlay !== null) {
      return (
        <span key={token.key} className="shrink-0">
          {actionsOverlay}
        </span>
      );
    }
    return slots.time ?? null;
  }
  return slots[token.id] ?? null;
}

/**
 * Shared lane-based renderer (`top` / `middle` / `bottom`) powering both live
 * sidebar `ThreadCard` rows and the Studio live preview so they never drift.
 */
export function ThreadRowLines({
  layout,
  slots,
  leadingSlot,
  actionsOverlay,
  hoverActionsRevealed = false,
  receded = false,
}: {
  readonly layout: SidebarRowLayout;
  readonly slots: ThreadRowTokenSlots;
  /** Prepended on the top row when bulk selection checkboxes replace leading icons. */
  readonly leadingSlot?: ReactNode;
  /** Quick-pin / snooze / settle action strip revealed on row hover. */
  readonly actionsOverlay?: ReactNode;
  readonly hoverActionsRevealed?: boolean;
  readonly receded?: boolean;
}) {
  const topHasTime = layout.top.some((token) => token.id === "time");
  const statusOnTopLeft =
    !leadingSlot &&
    layout.top[0]?.id === "status" &&
    slots.status !== null &&
    slots.status !== undefined &&
    slots.status !== false;
  const secondaryLeftInset = leadingSlot
    ? "pl-5"
    : statusOnTopLeft
      ? "pl-5"
      : "pl-0";

  const renderLine = (line: "top" | "middle" | "bottom") => {
    const tokens = layout[line];
    const items = tokens.map((token) => ({
      token,
      node: renderSlotForToken(
        token,
        slots,
        actionsOverlay,
        line === "top" && hoverActionsRevealed && topHasTime,
      ),
    }));

    const hasVisibleItem = items.some(
      (entry) =>
        entry.token.id !== "spacer" &&
        entry.node !== null &&
        entry.node !== undefined &&
        entry.node !== false,
    );

    if (line !== "top" && !hasVisibleItem) {
      const keepLine =
        tokens.length > 0 && layout.keepLines.includes(line);
      if (!keepLine) return null;
      return (
        <div
          key={line}
          aria-hidden="true"
          data-harbor-row-line={line}
          className="min-h-4"
        />
      );
    }

    const isSecondary = line !== "top";
    const lineHasTitle = tokens.some((token) => token.id === "title");
    const lineHasSpacer = tokens.some((token) => token.id === "spacer");

    return (
      <div
        key={line}
        data-harbor-row-line={line}
        data-harbor-root-title-row={line === "top" ? "" : undefined}
        data-harbor-root-detail-row={line === "bottom" ? "" : undefined}
        className={cn(
          "pointer-events-none relative flex min-w-0 items-center gap-1.5",
          line === "top" ? "min-h-5" : "mt-0.5 min-h-4 text-2xs",
          isSecondary && secondaryLeftInset,
          isSecondary &&
            (receded ? "text-muted-foreground/55" : "text-muted-foreground"),
          !lineHasTitle && isSecondary && "overflow-hidden",
        )}
      >
        {line === "top" ? leadingSlot : null}
        {items.map(({ token, node }) => {
          if (node === null || node === undefined || node === false) {
            return null;
          }
          if (token.id === "spacer") return node;
          if (token.id === "title") {
            return (
              <span
                key={token.key}
                className={cn(
                  "overflow-hidden",
                  lineHasSpacer ? "min-w-0 max-w-full shrink" : "min-w-[35%] flex-1",
                )}
              >
                {node}
              </span>
            );
          }
          const shrinkable =
            token.id === "project" ||
            token.id === "branch" ||
            token.id === "host";
          return (
            <span
              key={token.key}
              className={
                shrinkable
                  ? "flex min-w-0 shrink items-center overflow-hidden"
                  : "flex shrink-0 items-center"
              }
            >
              {node}
            </span>
          );
        })}
      </div>
    );
  };

  const renderedMiddle = renderLine("middle");
  const renderedBottom = renderLine("bottom");
  const showFloatingHoverOverlay =
    hoverActionsRevealed &&
    actionsOverlay !== undefined &&
    actionsOverlay !== null &&
    !topHasTime;

  return (
    <div className="pointer-events-none relative flex min-w-0 flex-col">
      {renderLine("top")}
      {renderedMiddle}
      {renderedBottom}
      {showFloatingHoverOverlay ? (
        <div
          data-harbor-floating-actions=""
          className="pointer-events-auto absolute right-0 top-0 z-20 flex items-center rounded bg-sidebar-accent/95 px-0.5 backdrop-blur-xs"
        >
          {actionsOverlay}
        </div>
      ) : null}
    </div>
  );
}
