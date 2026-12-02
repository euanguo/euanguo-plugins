import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import {
  computeZoneDropTarget,
  measureZoneGeometry,
  type ZoneDropTarget,
  type ZoneGeometry,
} from "@/components/settings/row-layout-geometry";
import {
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui/menu";
import type { SettingsSetter } from "@/components/ui/settings-row";
import {
  SIDEBAR_MODE_LABELS,
  SIDEBAR_MODES,
  type SidebarMode,
} from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  findSidebarSectionPlacement,
  isDefaultSidebarSectionLayout,
  isSidebarSectionVisible,
  moveSidebarSection,
  setSidebarSectionForm,
  setSidebarSectionVisible,
  SIDEBAR_SECTION_ZONES,
  type SidebarSectionForm,
  type SidebarSectionId,
  type SidebarSectionLayout,
  type SidebarSectionToken,
  type SidebarSectionZone,
  sidebarSectionFormLabel,
  sidebarSectionForms,
  sidebarSectionMeta,
  storedSidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import { cn } from "@/lib/ui/utils";

const ZONE_META: Readonly<
  Record<SidebarSectionZone, { readonly label: string; readonly hint: string }>
> = {
  top: {
    label: "Fixed Top",
    hint: "Pinned above scroll",
  },
  before: {
    label: "Before List",
    hint: "Scrolls above main items",
  },
  after: {
    label: "After List",
    hint: "Scrolls below main items",
  },
  bottom: {
    label: "Fixed Bottom",
    hint: "Pinned to bottom edge",
  },
  hidden: {
    label: "Hidden",
    hint: "Disabled blocks (drag back anytime)",
  },
};

function SectionGlyph({ id }: { readonly id: SidebarSectionId }) {
  switch (id) {
    case "featuresSwitch":
      return <Icon name="Puzzle" className="size-3.5 shrink-0 text-violet-500" aria-hidden />;
    case "pinned":
      return <Icon name="Pin" className="size-3.5 shrink-0 text-amber-500" aria-hidden />;
    case "groupTabs":
      return <Icon name="Folder" className="size-3.5 shrink-0 text-blue-500" aria-hidden />;
    case "working":
      return <span aria-hidden className="size-2 shrink-0 rounded-full bg-emerald-500" />;
    case "snoozed":
      return <Icon name="Clock" className="size-3.5 shrink-0 text-sky-500" aria-hidden />;
    case "settled":
      return <Icon name="Archive" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "modeSwitcher":
      return <Icon name="Layers" className="size-3.5 shrink-0 text-primary" aria-hidden />;
  }
}

function shortFormTag(
  id: SidebarSectionId,
  form: SidebarSectionForm | null,
): string | null {
  if (form === null) return null;
  if (id === "pinned") {
    return form === "active-group" ? "Tab" : "All";
  }
  if (id === "featuresSwitch") {
    return form === "auto" ? "Auto" : "Always";
  }
  if (id === "groupTabs") {
    return form === "with-groups" ? "With groups" : "Always";
  }
  if (id === "modeSwitcher") {
    return form === "compact" ? "Compact" : "Full";
  }
  return form;
}

function SectionChipFace({
  token,
  hidden = false,
  lifted = false,
  hasMenu = false,
}: {
  readonly token: SidebarSectionToken;
  readonly hidden?: boolean;
  readonly lifted?: boolean;
  readonly hasMenu?: boolean;
}) {
  const meta = sidebarSectionMeta(token.id);
  const formTag = shortFormTag(token.id, token.form);

  return (
    <span
      className={cn(
        "inline-flex select-none items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium",
        lifted
          ? "border-primary bg-background text-foreground shadow-md ring-1 ring-primary/40"
          : hidden
            ? "border-border/60 bg-background/80 text-muted-foreground hover:border-border hover:text-foreground"
            : "border-border/80 bg-background text-foreground shadow-2xs hover:border-border",
      )}
    >
      <Icon name="GripVertical" className="size-3 shrink-0 opacity-45" aria-hidden />
      <SectionGlyph id={token.id} />
      <span>{meta.shortLabel}</span>
      {formTag ? (
        <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-normal text-muted-foreground">
          {formTag}
        </span>
      ) : null}
      {hasMenu ? (
        <Icon name="ChevronDown" className="size-3 opacity-55" aria-hidden />
      ) : null}
    </span>
  );
}

const DRAG_THRESHOLD_PX = 4;

interface DragSession {
  readonly id: SidebarSectionId;
  readonly geometry: ZoneGeometry<SidebarSectionZone>;
  readonly clientX: number;
  readonly clientY: number;
  readonly target: ZoneDropTarget<SidebarSectionZone> | null;
}

function SectionChipButton({
  token,
  zone,
  layout,
  dragging,
  onPointerStart,
  onKeyMove,
  onHover,
  onSave,
}: {
  readonly token: SidebarSectionToken;
  readonly zone: SidebarSectionZone;
  readonly layout: SidebarSectionLayout;
  readonly dragging: boolean;
  readonly onPointerStart: (
    id: SidebarSectionId,
    clientX: number,
    clientY: number,
  ) => void;
  readonly onKeyMove: (
    id: SidebarSectionId,
    direction: "left" | "right" | "up" | "down",
  ) => void;
  readonly onHover: (id: SidebarSectionId | null) => void;
  readonly onSave: (next: SidebarSectionLayout) => void;
}) {
  const meta = sidebarSectionMeta(token.id);
  const forms = sidebarSectionForms(token.id);
  const blockDrag = useRef(false);
  const hidden = zone === "hidden";

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!event.altKey) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onKeyMove(token.id, "left");
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onKeyMove(token.id, "right");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      onKeyMove(token.id, "up");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      onKeyMove(token.id, "down");
    }
  };

  return (
    <div
      data-section-id={token.id}
      className={cn(
        "group/chip relative inline-flex items-center transition-opacity",
        dragging && "opacity-25",
      )}
    >
      <Menu
        label={`Configure ${meta.label}`}
        trigger={
          <button
            type="button"
            aria-label={`${meta.label} in ${ZONE_META[zone].label}${meta.scopeTag ? ` (${meta.scopeTag})` : ""}. Drag to reposition, Alt+Arrows to reorder, or click for variants.`}
            title={`${meta.description} (Alt+Arrows reorder)`}
            onMouseEnter={() => onHover(token.id)}
            onMouseLeave={() => onHover(null)}
            onPointerDown={(event) => {
              if (event.button !== 0 || blockDrag.current) return;
              onPointerStart(token.id, event.clientX, event.clientY);
            }}
            onKeyDown={handleKeyDown}
            className="cursor-grab rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring active:cursor-grabbing"
          >
            <SectionChipFace token={token} hidden={hidden} hasMenu />
          </button>
        }
      >
        <MenuLabel>{meta.label}</MenuLabel>
        <div className="px-2 pb-1.5 text-2xs leading-snug text-muted-foreground">
          {meta.description}
        </div>
        {forms.length > 0 && token.form ? (
          <>
            <MenuSeparator />
            <MenuLabel>Behavior / Variant</MenuLabel>
            <MenuRadioGroup
              value={token.form}
              onValueChange={(nextForm) =>
                onSave(
                  setSidebarSectionForm(
                    layout,
                    token.id,
                    nextForm as SidebarSectionForm,
                  ),
                )
              }
            >
              {forms.map((form) => (
                <MenuRadioItem
                  key={form}
                  value={form}
                  label={sidebarSectionFormLabel(token.id, form)}
                />
              ))}
            </MenuRadioGroup>
          </>
        ) : null}
        <MenuSeparator />
        <MenuLabel>Move to zone</MenuLabel>
        {SIDEBAR_SECTION_ZONES.map((targetZone) => (
          <MenuItem
            key={targetZone}
            icon={targetZone === zone ? "Check" : undefined}
            label={`${ZONE_META[targetZone].label} (${ZONE_META[targetZone].hint})`}
            disabled={targetZone === zone}
            onSelect={() =>
              onSave(
                moveSidebarSection(
                  layout,
                  token.id,
                  targetZone,
                  Number.POSITIVE_INFINITY,
                ),
              )
            }
          />
        ))}
      </Menu>

      <button
        type="button"
        aria-label={hidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
        title={hidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          blockDrag.current = true;
        }}
        onPointerUp={() => {
          blockDrag.current = false;
        }}
        onClick={(event) => {
          event.stopPropagation();
          onSave(setSidebarSectionVisible(layout, token.id, hidden));
        }}
        className={cn(
          "-ml-2 z-10 flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-2xs transition-opacity hover:border-primary hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          hidden
            ? "opacity-90 text-primary"
            : "opacity-0 group-hover/chip:opacity-100",
        )}
      >
        <Icon name={hidden ? "Eye" : "X"} className="size-2.5" aria-hidden />
      </button>
    </div>
  );
}

/**
 * Interactive Macro Sidebar Composer: drag or click any section across
 * `Fixed Top` / `Before List` / `🔒 Main List` / `After List` / `Fixed Bottom` / `Hidden`.
 */
export function SidebarSectionLayoutEditor({
  preferences,
  sidebarMode,
  setSidebarMode,
  setAppearance,
  onHighlightSection,
}: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly setSidebarMode: (mode: SidebarMode) => void;
  readonly setAppearance: SettingsSetter;
  readonly onHighlightSection?: (id: SidebarSectionId | null) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const layout = preferences.sidebarSectionLayout;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const isDefault = isDefaultSidebarSectionLayout(layout);
  const groupTabsVisible = isSidebarSectionVisible(layout, "groupTabs");

  const [drag, setDrag] = useState<DragSession | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  dragRef.current = drag;

  const pendingRef = useRef<{
    readonly id: SidebarSectionId;
    readonly startX: number;
    readonly startY: number;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const saveLayout = (next: SidebarSectionLayout) => {
    setAppearance({ sidebarSectionLayout: storedSidebarSectionLayout(next) });
  };
  const saveRef = useRef(saveLayout);
  saveRef.current = saveLayout;

  useLayoutEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const active = dragRef.current;
      if (active) {
        const containerTokens = {
          top: layoutRef.current.top.map((t) => ({ ...t, key: t.id })),
          before: layoutRef.current.before.map((t) => ({ ...t, key: t.id })),
          after: layoutRef.current.after.map((t) => ({ ...t, key: t.id })),
          bottom: layoutRef.current.bottom.map((t) => ({ ...t, key: t.id })),
          hidden: layoutRef.current.hidden.map((t) => ({ ...t, key: t.id })),
        };
        const target = computeZoneDropTarget({
          geometry: active.geometry,
          containers: containerTokens,
          draggingKey: active.id,
          pointerX: event.clientX,
          pointerY: event.clientY,
        });
        setDrag((prev) =>
          prev
            ? { ...prev, clientX: event.clientX, clientY: event.clientY, target }
            : null,
        );
        return;
      }

      const pending = pendingRef.current;
      const root = rootRef.current;
      if (!pending || !root) return;
      const dx = event.clientX - pending.startX;
      const dy = event.clientY - pending.startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      const geometry = measureZoneGeometry<SidebarSectionZone>({
        root,
        originX: pending.startX,
        originY: pending.startY,
        zoneSelector: "[data-section-zone]",
        zoneAttr: "data-section-zone",
        validZones: SIDEBAR_SECTION_ZONES,
        itemSelector: "[data-section-id]",
        itemAttr: "data-section-id",
      });
      pendingRef.current = null;
      setDrag({
        id: pending.id,
        geometry,
        clientX: event.clientX,
        clientY: event.clientY,
        target: null,
      });
      onHighlightSection?.(pending.id);
    };

    const finishDrag = () => {
      pendingRef.current = null;
      const active = dragRef.current;
      if (!active) return;
      setDrag(null);
      onHighlightSection?.(null);
      if (active.target) {
        const next = moveSidebarSection(
          layoutRef.current,
          active.id,
          active.target.zone,
          active.target.index,
        );
        saveRef.current(next);
        setAnnouncement(
          `Moved ${sidebarSectionMeta(active.id).label} to ${ZONE_META[active.target.zone].label}.`,
        );
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
    };
  }, [onHighlightSection]);

  const handleKeyboardMove = (
    id: SidebarSectionId,
    direction: "left" | "right" | "up" | "down",
  ) => {
    const current = findSidebarSectionPlacement(layout, id);
    const zoneOrder = SIDEBAR_SECTION_ZONES;
    if (direction === "left" || direction === "right") {
      const targetIndex = current.index + (direction === "right" ? 1 : -1);
      if (targetIndex < 0 || targetIndex >= layout[current.zone].length) return;
      saveLayout(moveSidebarSection(layout, id, current.zone, targetIndex));
      return;
    }
    const zIdx = zoneOrder.indexOf(current.zone);
    const nextZone = zoneOrder[zIdx + (direction === "down" ? 1 : -1)];
    if (nextZone === undefined) return;
    saveLayout(moveSidebarSection(layout, id, nextZone, layout[nextZone].length));
  };

  useEffect(() => {
    if (!drag) return;
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = prev;
    };
  }, [drag]);

  const draggedToken = drag
    ? findSidebarSectionPlacement(layout, drag.id).token
    : null;

  const renderZone = (zone: SidebarSectionZone) => {
    const isHidden = zone === "hidden";
    const tokens = layout[zone];
    const insertAt = drag?.target?.zone === zone ? drag.target.index : null;
    const insertionMarker = (
      <span
        key="section-insert"
        aria-hidden
        className="h-6 w-0.5 shrink-0 rounded-full bg-primary"
      />
    );
    const chips: React.ReactNode[] = [];
    let pos = 0;
    for (const token of tokens) {
      const isDragged = token.id === drag?.id;
      if (insertAt === pos && !isDragged) chips.push(insertionMarker);
      if (!isDragged) pos += 1;
      chips.push(
        <SectionChipButton
          key={token.id}
          token={token}
          zone={zone}
          layout={layout}
          dragging={isDragged}
          onPointerStart={(id, clientX, clientY) => {
            pendingRef.current = { id, startX: clientX, startY: clientY };
          }}
          onKeyMove={handleKeyboardMove}
          onHover={(hoveredId) => onHighlightSection?.(hoveredId)}
          onSave={saveLayout}
        />,
      );
    }
    if (insertAt !== null && insertAt >= pos) {
      chips.push(insertionMarker);
    }

    return (
      <section
        key={zone}
        data-section-zone={zone}
        aria-label={`${ZONE_META[zone].label} sidebar zone`}
        className={cn(
          "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 transition-colors",
          isHidden
            ? "border border-dashed border-border/80 bg-background/50"
            : "border border-border/60 bg-muted/25",
          insertAt !== null && "border-primary/50 bg-primary/8 ring-1 ring-primary/30",
        )}
      >
        <div className="w-24 shrink-0">
          <div className="text-xs font-medium text-foreground">
            {ZONE_META[zone].label}
          </div>
          <div className="text-2xs text-muted-foreground/80">
            {ZONE_META[zone].hint}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {chips.length > 0 ? (
            chips
          ) : (
            <span className="text-xs text-muted-foreground/70">
              {isHidden
                ? "Drop blocks here to hide them from the sidebar"
                : "Empty zone — collapses automatically"}
            </span>
          )}
        </div>
      </section>
    );
  };

  return (
    <div ref={rootRef} className="space-y-4">
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Sidebar Structure Composer
          </h3>
          <p className="text-xs text-muted-foreground">
            Drag whole sections across fixed docks, scroll stream, or Hidden — click any chip to swap variant (e.g. Pinned All vs Current tab).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-border/70 bg-muted/40 p-0.5">
            {SIDEBAR_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={sidebarMode === mode}
                onClick={() => setSidebarMode(mode)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  sidebarMode === mode
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {SIDEBAR_MODE_LABELS[mode]}
              </button>
            ))}
          </div>

          {!isDefault ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setAppearance({ sidebarSectionLayout: {} })}
            >
              <Icon name="ArrowTurnBackward" className="size-3.5" aria-hidden />
              <span>Reset structure</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="space-y-2">
        {renderZone("top")}
        {renderZone("before")}
        <section
          aria-label="Protected main list anchor"
          className="flex items-center gap-2 rounded-lg border border-border/50 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
        >
          <Icon name="Lock" className="size-3.5 shrink-0 text-primary/75" aria-hidden />
          <span className="font-medium text-foreground">
            Main List ({SIDEBAR_MODE_LABELS[sidebarMode]})
          </span>
          <span className="text-2xs">
            Always visible between Before List and After List
          </span>
        </section>
        {renderZone("after")}
        {renderZone("bottom")}
        {renderZone("hidden")}
      </div>

      <div className="space-y-2 border-t border-border/50 pt-3">
        <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Toolbar Utilities
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={preferences.showBulkSelectButton}
            onClick={() =>
              setAppearance({
                showBulkSelectButton: !preferences.showBulkSelectButton,
              })
            }
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
              preferences.showBulkSelectButton
                ? "border-primary/45 bg-primary/8 text-foreground"
                : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon name="ListTodo" className="size-3.5" aria-hidden />
            <span>Bulk select icon</span>
          </button>

          <button
            type="button"
            disabled={!groupTabsVisible}
            aria-pressed={preferences.showGroupManageButton}
            onClick={() =>
              setAppearance({
                showGroupManageButton: !preferences.showGroupManageButton,
              })
            }
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55",
              preferences.showGroupManageButton && groupTabsVisible
                ? "border-primary/45 bg-primary/8 text-foreground"
                : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon name="Folder" className="size-3.5" aria-hidden />
            <span>Group manager icon</span>
          </button>

          <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/50 bg-muted/30 px-2.5 text-2xs text-muted-foreground">
            <Icon name="Lock" className="size-3 text-primary/70" aria-hidden />
            <span>View options icon always stays accessible</span>
          </span>
        </div>
      </div>

      {drag && draggedToken && typeof document !== "undefined"
        ? createPortal(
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
              <SectionChipFace token={draggedToken} lifted />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
