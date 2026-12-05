import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  computeZoneDropTarget,
  measureZoneGeometry,
  type ZoneDropTarget,
  type ZoneGeometry,
} from "@/components/settings/row-layout-geometry";
import { cn } from "@/lib/ui/utils";

export interface ZoneDragState<Zone extends string> {
  readonly key: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly target: ZoneDropTarget<Zone> | null;
}

export function useZoneBoardDrag<
  Zone extends string,
  Item extends { readonly key: string },
>(input: {
  readonly rootRef: React.RefObject<HTMLDivElement | null>;
  readonly containers: Readonly<Record<Zone, readonly Item[]>>;
  readonly validZones: readonly Zone[];
  readonly zoneSelector: string;
  readonly zoneAttr: string;
  readonly itemSelector: string;
  readonly itemAttr: string;
  readonly allowZone?: (key: string, zone: Zone) => boolean;
  readonly onDrop: (key: string, target: ZoneDropTarget<Zone>) => void;
  readonly onHoverKey?: (key: string | null) => void;
}) {
  const geometryRef = useRef<ZoneGeometry<Zone> | null>(null);
  const pendingRef = useRef<{
    readonly key: string;
    readonly startX: number;
    readonly startY: number;
  } | null>(null);
  const activeRef = useRef<ZoneDragState<Zone> | null>(null);
  const latestRef = useRef(input);
  latestRef.current = input;

  const [drag, setDrag] = useState<ZoneDragState<Zone> | null>(null);

  useLayoutEffect(() => {
    const cancel = () => {
      pendingRef.current = null;
      geometryRef.current = null;
      activeRef.current = null;
      setDrag(null);
      latestRef.current.onHoverKey?.(null);
    };

    const onPointerMove = (event: PointerEvent) => {
      const cfg = latestRef.current;
      if (pendingRef.current !== null && activeRef.current === null) {
        const dx = event.clientX - pendingRef.current.startX;
        const dy = event.clientY - pendingRef.current.startY;
        if (Math.hypot(dx, dy) < 4) return;
        const root = cfg.rootRef.current;
        if (!root) return;
        const key = pendingRef.current.key;
        pendingRef.current = null;
        geometryRef.current = measureZoneGeometry<Zone>({
          root,
          originX: event.clientX,
          originY: event.clientY,
          zoneSelector: cfg.zoneSelector,
          zoneAttr: cfg.zoneAttr,
          validZones: cfg.validZones,
          itemSelector: cfg.itemSelector,
          itemAttr: cfg.itemAttr,
        });
        cfg.onHoverKey?.(key);
        const target = computeZoneDropTarget({
          geometry: geometryRef.current,
          containers: cfg.containers,
          draggingKey: key,
          pointerX: event.clientX,
          pointerY: event.clientY,
          allowZone: cfg.allowZone ? (zone) => cfg.allowZone?.(key, zone) ?? true : undefined,
        });
        const next: ZoneDragState<Zone> = {
          key,
          clientX: event.clientX,
          clientY: event.clientY,
          target,
        };
        activeRef.current = next;
        setDrag(next);
        return;
      }

      const active = activeRef.current;
      const geometry = geometryRef.current;
      if (active && geometry) {
        const target = computeZoneDropTarget({
          geometry,
          containers: cfg.containers,
          draggingKey: active.key,
          pointerX: event.clientX,
          pointerY: event.clientY,
          allowZone: cfg.allowZone
            ? (zone) => cfg.allowZone?.(active.key, zone) ?? true
            : undefined,
        });
        const next: ZoneDragState<Zone> = {
          key: active.key,
          clientX: event.clientX,
          clientY: event.clientY,
          target,
        };
        activeRef.current = next;
        setDrag(next);
      }
    };

    const onPointerUp = () => {
      const active = activeRef.current;
      if (active?.target) {
        latestRef.current.onDrop(active.key, active.target);
      }
      cancel();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  useEffect(() => {
    if (!drag) return;
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = prev;
    };
  }, [drag]);

  return {
    drag,
    startDrag: (key: string, startX: number, startY: number) => {
      pendingRef.current = { key, startX, startY };
    },
  };
}

export function ZoneLane<Zone extends string, Item extends { readonly key: string }>({
  dataAttr,
  zone,
  ariaLabel,
  hidden = false,
  insertAt,
  refuses = false,
  labelNode,
  emptyLabel,
  items,
  draggingKey,
  renderItem,
}: {
  readonly dataAttr: "data-layout-line" | "data-section-zone";
  readonly zone: Zone;
  readonly ariaLabel: string;
  readonly hidden?: boolean;
  readonly insertAt: number | null;
  readonly refuses?: boolean;
  readonly labelNode: ReactNode;
  readonly emptyLabel: string;
  readonly items: readonly Item[];
  readonly draggingKey: string | null;
  readonly renderItem: (item: Item, isDragged: boolean) => ReactNode;
}) {
  const nodes: ReactNode[] = [];
  let position = 0;
  const marker = (
    <span key="insertion-mark" aria-hidden className="h-6 w-0.5 shrink-0 rounded-full bg-primary" />
  );

  for (const item of items) {
    const isDragged = item.key === draggingKey;
    if (insertAt === position && !isDragged) nodes.push(marker);
    if (!isDragged) position += 1;
    nodes.push(renderItem(item, isDragged));
  }
  if (insertAt !== null && insertAt >= position) nodes.push(marker);

  const attrProps = { [dataAttr]: zone };

  return (
    <section
      {...attrProps}
      aria-label={ariaLabel}
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 transition-colors",
        hidden
          ? "border border-dashed border-border/80 bg-background/50"
          : "border border-border/55 bg-muted/25",
        insertAt !== null && "border-primary/50 bg-primary/8 ring-1 ring-primary/30",
        refuses && "opacity-45",
      )}
    >
      {labelNode}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {nodes.length > 0 ? (
          nodes
        ) : (
          <span className="text-xs text-muted-foreground/70">{emptyLabel}</span>
        )}
      </div>
    </section>
  );
}

export function DragFloatingPreview({
  drag,
  children,
}: {
  readonly drag: { readonly clientX: number; readonly clientY: number } | null;
  readonly children: ReactNode;
}) {
  if (!drag || typeof document === "undefined") return null;
  return createPortal(
    <div
      aria-hidden
      style={{
        position: "fixed",
        left: drag.clientX + 10,
        top: drag.clientY - 14,
        zIndex: 200,
        pointerEvents: "none",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
