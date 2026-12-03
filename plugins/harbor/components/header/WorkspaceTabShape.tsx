import type { RefObject } from "react";
import { type TabShapeController, useTabShape } from "@/hooks/tab-strip-motion";
import "./workspace-tab-shape.css";

/**
 * The 3-piece browser-tab cutout behind the selected conversation tab.
 *
 * Rendered as a child of the tab strip, which must be `relative`; the hook
 * keeps the cutout aligned with `[data-active="true"]` and drives `cap-start`,
 * `body`, and `cap-end` over compositor transforms so borders and concave
 * fillets stay crisp during slides.
 */
export function WorkspaceTabShape({
  scopeKey = null,
  activeTabId = null,
  controllerRef,
}: {
  readonly scopeKey?: string | null;
  readonly activeTabId?: string | null;
  readonly controllerRef?: RefObject<TabShapeController | null>;
} = {}) {
  const ref = useTabShape({ scopeKey, activeTabId, controllerRef });
  return (
    <span ref={ref} aria-hidden data-hidden="true" data-ready="false" className="harbor-tab-shape">
      <span data-tab-shape-cap="start" className="harbor-tab-shape-cap harbor-tab-shape-cap-start" />
      <span data-tab-shape-body="" className="harbor-tab-shape-body" />
      <span data-tab-shape-cap="end" className="harbor-tab-shape-cap harbor-tab-shape-cap-end" />
    </span>
  );
}
