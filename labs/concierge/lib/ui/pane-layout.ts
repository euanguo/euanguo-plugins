export const CONCIERGE_WIDE_DESKTOP_QUERY = "(min-width: 1180px)";
export const CONCIERGE_NARROW_PANE_MAX_PX = 660;
export const CONCIERGE_LIVE_DESK_MIN_PX = 900;

export interface PaneLayoutState {
  readonly isNarrowPane: boolean;
  readonly canDockLiveDesk: boolean;
}

/**
 * Pure container-width layout classifier shared by AgentChatView & ChannelView.
 * Ensures narrow split panes (e.g. 768px / 960px with BB sidebar open)
 * switch to compact headers even when the outer window is >767px.
 */
export function derivePaneLayout(
  isCompactViewport: boolean,
  isWideDesktop: boolean,
  paneWidth: number,
): PaneLayoutState {
  const isNarrowPane =
    isCompactViewport ||
    (paneWidth > 0 && paneWidth < CONCIERGE_NARROW_PANE_MAX_PX);
  const canDockLiveDesk =
    !isCompactViewport &&
    (paneWidth > 0 ? paneWidth >= CONCIERGE_LIVE_DESK_MIN_PX : isWideDesktop);
  return { isNarrowPane, canDockLiveDesk };
}
