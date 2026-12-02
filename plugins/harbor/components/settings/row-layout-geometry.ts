import type {
  SidebarRowItemId,
  SidebarRowLayout,
  SidebarRowLine,
} from "@/lib/domain/thread-row-layout";
import { findSidebarRowToken } from "@/lib/domain/thread-row-layout";

export interface RectBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface RowLayoutGeometry {
  readonly originX: number;
  readonly originY: number;
  readonly lanes: ReadonlyArray<readonly [SidebarRowLine, RectBox]>;
  readonly chips: ReadonlyMap<string, RectBox>;
}

export interface RowLayoutDropTarget {
  readonly line: SidebarRowLine;
  readonly index: number;
}

const DROP_SLOP_PX = 44;

function toRectBox(domRect: DOMRect): RectBox {
  return {
    left: domRect.left,
    top: domRect.top,
    right: domRect.right,
    bottom: domRect.bottom,
    width: domRect.width,
    height: domRect.height,
  };
}

/**
 * Snapshot all swimlane and token bounds at drag start so rendering an
 * insertion marker mid-drag never shifts drop hit-targets under the cursor.
 */
export function measureRowLayoutGeometry(
  root: HTMLElement,
  originX: number,
  originY: number,
): RowLayoutGeometry {
  const laneElements = root.querySelectorAll<HTMLElement>("[data-layout-line]");
  const lanes: Array<readonly [SidebarRowLine, RectBox]> = [];
  for (const el of laneElements) {
    const line = el.dataset.layoutLine as SidebarRowLine | undefined;
    if (
      line === "top" ||
      line === "middle" ||
      line === "bottom" ||
      line === "hidden"
    ) {
      lanes.push([line, toRectBox(el.getBoundingClientRect())]);
    }
  }

  const chipElements = root.querySelectorAll<HTMLElement>("[data-layout-key]");
  const chips = new Map<string, RectBox>();
  for (const el of chipElements) {
    const key = el.dataset.layoutKey;
    if (key) chips.set(key, toRectBox(el.getBoundingClientRect()));
  }

  return { originX, originY, lanes, chips };
}

/**
 * Resolve nearest swimlane and insertion slot index (counting tokens in the
 * target lane excluding the dragged token) at viewport point `(x, y)`.
 */
export function computeRowDropTarget(input: {
  readonly geometry: RowLayoutGeometry;
  readonly layout: SidebarRowLayout;
  readonly draggingKey: string;
  readonly pointerX: number;
  readonly pointerY: number;
}): RowLayoutDropTarget | null {
  const { geometry, layout, draggingKey, pointerX, pointerY } = input;
  const found = findSidebarRowToken(layout, draggingKey);
  if (!found) return null;
  const itemId: SidebarRowItemId = found.token.id;

  let nearest: { line: SidebarRowLine; distance: number } | null = null;
  for (const [line, rect] of geometry.lanes) {
    const verticalDistance = Math.max(
      0,
      rect.top - pointerY,
      pointerY - rect.bottom,
    );
    if (nearest === null || verticalDistance < nearest.distance) {
      nearest = { line, distance: verticalDistance };
    }
  }

  if (nearest === null || nearest.distance > DROP_SLOP_PX) {
    return null;
  }

  const targetLine = nearest.line;
  if (targetLine === "hidden" && itemId === "title") {
    return null;
  }

  const remaining = layout[targetLine].filter(
    (token) => token.key !== draggingKey,
  );
  let insertIndex = 0;
  for (const token of remaining) {
    const rect = geometry.chips.get(token.key);
    if (!rect) continue;
    const centerX = rect.left + rect.width / 2;
    const beforePointer =
      rect.bottom <= pointerY ||
      (pointerY >= rect.top - 4 && centerX < pointerX);
    if (beforePointer) {
      insertIndex += 1;
    }
  }

  return { line: targetLine, index: insertIndex };
}
