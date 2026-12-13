import { type RefObject, useEffect, useState } from "react";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { useMediaQuery } from "@bb-ui/hooks/use-media-query";
import {
  CONCIERGE_LIVE_DESK_MIN_PX,
  CONCIERGE_NARROW_PANE_MAX_PX,
  CONCIERGE_WIDE_DESKTOP_QUERY,
  type PaneLayoutState,
  derivePaneLayout,
} from "../lib/ui/pane-layout.ts";

export {
  CONCIERGE_LIVE_DESK_MIN_PX,
  CONCIERGE_NARROW_PANE_MAX_PX,
  CONCIERGE_WIDE_DESKTOP_QUERY,
  derivePaneLayout,
  type PaneLayoutState,
};

/**
 * Tracks a container element's measured border-box width via ResizeObserver.
 */
export function useContainerWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const readWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      setWidth((prev) => (prev === next ? prev : next));
    };

    readWidth();

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const measured = entry
        ? Math.round(entry.contentRect.width)
        : Math.round(el.getBoundingClientRect().width);
      setWidth((prev) => (prev === measured ? prev : measured));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

/**
 * True when viewport can comfortably host side-by-side Live Desk / Channel task rails.
 */
export function useWideDesktop(): boolean {
  return useMediaQuery(CONCIERGE_WIDE_DESKTOP_QUERY);
}

/**
 * Unified responsive layout flags shared across Concierge workspace views.
 */
export function useConciergeLayout(): {
  readonly isCompact: boolean;
  readonly isWideDesktop: boolean;
} {
  const isCompact = useIsCompactViewport();
  const isWideDesktop = useWideDesktop();
  return { isCompact, isWideDesktop };
}
