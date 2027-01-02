import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { useMemo } from "react";
import { useNarrowPane } from "@/hooks/use-narrow-pane";

/**
 * Three-axis responsive & input-mode layout state for Harbor's workspace header:
 * - `isCompactViewport` (`<= 767px`): single-sheet drawer, H3 2-button mobile trailing bar, sheet `+ New chat`.
 * - `isNarrowPane` (`520/560px` container hysteresis): collapses tab strip into compact switcher pill even on wide desktop split panes.
 * - `isCoarsePointer` (`(pointer: coarse)`): touch hit geometry (`36x36` buttons, `8px` gaps, non-overlapping tab status/close) across all coarse widths including iPad.
 */
export interface WorkspaceHeaderLayout {
  readonly ref: (node: HTMLDivElement | null) => void;
  readonly isCompactViewport: boolean;
  readonly isNarrowPane: boolean;
  readonly isCompactBar: boolean;
  readonly isCoarsePointer: boolean;
  readonly useTouchChrome: boolean;
}

export function useWorkspaceHeaderLayout(): WorkspaceHeaderLayout {
  const isCompactViewport = useIsCompactViewport();
  const isCoarsePointer = usePointerCoarse();
  const { ref, narrow: isNarrowPane } = useNarrowPane();

  return useMemo(() => {
    const isCompactBar = isCompactViewport || isNarrowPane;
    const useTouchChrome = isCompactViewport || isCoarsePointer;
    return {
      ref,
      isCompactViewport,
      isNarrowPane,
      isCompactBar,
      isCoarsePointer,
      useTouchChrome,
    };
  }, [isCoarsePointer, isCompactViewport, isNarrowPane, ref]);
}
