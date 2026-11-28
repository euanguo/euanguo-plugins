import { useTabShape } from "@/hooks/tab-strip-motion";
import "./workspace-tab-shape.css";

/**
 * The surface behind the selected conversation tab.
 *
 * Rendered as a child of the tab strip, which must be `relative`; the hook finds
 * the strip's `[data-active="true"]` tab and keeps the shape on it. The inner
 * span is the surface itself — it is what stretches — and the outer one only
 * carries the position.
 */
export function WorkspaceTabShape() {
  const ref = useTabShape();
  return (
    <span ref={ref} aria-hidden data-hidden="true" data-ready="false" className="harbor-tab-shape">
      <span />
    </span>
  );
}
