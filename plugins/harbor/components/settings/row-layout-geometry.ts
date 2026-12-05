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

/** Snapshot zone and chip bounds at drag start so insertion markers never shift targets. */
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
  const { root, originX, originY, zoneSelector, zoneAttr, validZones, itemSelector, itemAttr } =
    input;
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

/** Resolve nearest zone and insertion index at `(pointerX, pointerY)`. */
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
  const { geometry, containers, draggingKey, pointerX, pointerY, allowZone } = input;
  let nearest: { zone: Zone; distance: number } | null = null;
  for (const [zone, rect] of geometry.zones) {
    const distance = Math.max(0, rect.top - pointerY, pointerY - rect.bottom);
    if (nearest === null || distance < nearest.distance) nearest = { zone, distance };
  }
  if (nearest === null || nearest.distance > DROP_SLOP_PX) return null;
  const targetZone = nearest.zone;
  if (allowZone && !allowZone(targetZone)) return null;

  let insertIndex = 0;
  for (const item of containers[targetZone]) {
    if (item.key === draggingKey) continue;
    const rect = geometry.chips.get(item.key);
    if (!rect) continue;
    const centerX = rect.left + rect.width / 2;
    if (rect.bottom <= pointerY || (pointerY >= rect.top - 4 && centerX < pointerX)) {
      insertIndex += 1;
    }
  }
  return { zone: targetZone, index: insertIndex };
}
