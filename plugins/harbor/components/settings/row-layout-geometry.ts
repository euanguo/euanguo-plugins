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

export interface ZoneGeometry<Zone extends string> {
  readonly originX: number;
  readonly originY: number;
  readonly zones: ReadonlyArray<readonly [Zone, RectBox]>;
  readonly chips: ReadonlyMap<string, RectBox>;
}

export interface ZoneDropTarget<Zone extends string> {
  readonly zone: Zone;
  readonly index: number;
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
 * Shared snapshot of container zones and item chips at drag start so rendering
 * an insertion indicator mid-drag never shifts drop hit-targets under the cursor.
 */
export function measureZoneGeometry<Zone extends string>(input: {
  readonly root: HTMLElement;
  readonly originX: number;
  readonly originY: number;
  readonly zoneSelector: string;
  readonly zoneAttr: string;
  readonly validZones: readonly Zone[];
  readonly itemSelector: string;
  readonly itemAttr: string;
}): ZoneGeometry<Zone> {
  const {
    root,
    originX,
    originY,
    zoneSelector,
    zoneAttr,
    validZones,
    itemSelector,
    itemAttr,
  } = input;
  const zoneSet = new Set<string>(validZones);
  const zones: Array<readonly [Zone, RectBox]> = [];
  for (const el of root.querySelectorAll<HTMLElement>(zoneSelector)) {
    const raw = el.getAttribute(zoneAttr);
    if (raw !== null && zoneSet.has(raw)) {
      zones.push([raw as Zone, toRectBox(el.getBoundingClientRect())]);
    }
  }

  const chips = new Map<string, RectBox>();
  for (const el of root.querySelectorAll<HTMLElement>(itemSelector)) {
    const key = el.getAttribute(itemAttr);
    if (key) chips.set(key, toRectBox(el.getBoundingClientRect()));
  }

  return { originX, originY, zones, chips };
}

/**
 * Resolve nearest zone and insertion index inside `containers[zone]` at
 * viewport point `(pointerX, pointerY)`.
 */
export function computeZoneDropTarget<
  Zone extends string,
  Item extends { readonly key: string },
>(input: {
  readonly geometry: ZoneGeometry<Zone>;
  readonly containers: Readonly<Record<Zone, readonly Item[]>>;
  readonly draggingKey: string;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly allowZone?: (zone: Zone) => boolean;
}): ZoneDropTarget<Zone> | null {
  const {
    geometry,
    containers,
    draggingKey,
    pointerX,
    pointerY,
    allowZone,
  } = input;

  let nearest: { zone: Zone; distance: number } | null = null;
  for (const [zone, rect] of geometry.zones) {
    const verticalDistance = Math.max(
      0,
      rect.top - pointerY,
      pointerY - rect.bottom,
    );
    if (nearest === null || verticalDistance < nearest.distance) {
      nearest = { zone, distance: verticalDistance };
    }
  }

  if (nearest === null || nearest.distance > DROP_SLOP_PX) {
    return null;
  }

  const targetZone = nearest.zone;
  if (allowZone && !allowZone(targetZone)) {
    return null;
  }

  const remaining = containers[targetZone].filter(
    (item) => item.key !== draggingKey,
  );
  let insertIndex = 0;
  for (const item of remaining) {
    const rect = geometry.chips.get(item.key);
    if (!rect) continue;
    const centerX = rect.left + rect.width / 2;
    const beforePointer =
      rect.bottom <= pointerY ||
      (pointerY >= rect.top - 4 && centerX < pointerX);
    if (beforePointer) {
      insertIndex += 1;
    }
  }

  return { zone: targetZone, index: insertIndex };
}

/**
 * Snapshot all row swimlanes and token bounds at drag start.
 */
export function measureRowLayoutGeometry(
  root: HTMLElement,
  originX: number,
  originY: number,
): RowLayoutGeometry {
  const measured = measureZoneGeometry<SidebarRowLine>({
    root,
    originX,
    originY,
    zoneSelector: "[data-layout-line]",
    zoneAttr: "data-layout-line",
    validZones: ["top", "middle", "bottom", "hidden"],
    itemSelector: "[data-layout-key]",
    itemAttr: "data-layout-key",
  });
  return {
    originX: measured.originX,
    originY: measured.originY,
    lanes: measured.zones,
    chips: measured.chips,
  };
}

/**
 * Resolve nearest swimlane and insertion slot index for a row layout drag.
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

  const target = computeZoneDropTarget<
    SidebarRowLine,
    { readonly key: string }
  >({
    geometry: {
      originX: geometry.originX,
      originY: geometry.originY,
      zones: geometry.lanes,
      chips: geometry.chips,
    },
    containers: layout,
    draggingKey,
    pointerX,
    pointerY,
    allowZone: (line) => !(line === "hidden" && itemId === "title"),
  });

  return target === null ? null : { line: target.zone, index: target.index };
}
