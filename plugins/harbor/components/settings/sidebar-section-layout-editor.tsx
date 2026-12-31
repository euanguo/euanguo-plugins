import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import {
  DragFloatingPreview,
  useZoneBoardDrag,
  ZoneLane,
} from "@/components/settings/layout-zone-board";
import {
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui/menu";
import type { SettingsSetter } from "@/components/ui/settings-row";
import { SIDEBAR_MODE_LABELS, SIDEBAR_MODES, type SidebarMode } from "@/lib/domain/organization";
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
  top: { label: "Fixed Top", hint: "Pinned above scroll" },
  before: { label: "Before List", hint: "Scrolls above main items" },
  after: { label: "After List", hint: "Scrolls below main items" },
  bottom: { label: "Fixed Bottom", hint: "Pinned to bottom edge" },
  hidden: { label: "Hidden", hint: "Disabled blocks (drag back anytime)" },
};

const SECTION_GLYPHS: Readonly<Record<SidebarSectionId, ReactNode>> = {
  featuresSwitch: <Icon name="Puzzle" className="size-3.5 shrink-0 text-violet-500" aria-hidden />,
  pinned: <Icon name="Pin" className="size-3.5 shrink-0 text-amber-500" aria-hidden />,
  groupTabs: <Icon name="Folder" className="size-3.5 shrink-0 text-blue-500" aria-hidden />,
  bots: <Icon name="Bot" className="size-3.5 shrink-0 text-teal-500" aria-hidden />,
  working: <span aria-hidden className="size-2 shrink-0 rounded-full bg-emerald-500" />,
  snoozed: <Icon name="Clock" className="size-3.5 shrink-0 text-sky-500" aria-hidden />,
  settled: <Icon name="Archive" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />,
  modeSwitcher: <Icon name="Layers" className="size-3.5 shrink-0 text-primary" aria-hidden />,
};

const SHORT_FORM_TAGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pinned: { "active-group": "Tab", "all-groups": "All" },
  bots: { "active-group": "Tab", "all-groups": "All" },
  featuresSwitch: { auto: "Auto", always: "Always" },
  groupTabs: { "with-groups": "With groups", always: "Always" },
  modeSwitcher: { compact: "Compact", full: "Full" },
};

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
  const formTag = token.form ? (SHORT_FORM_TAGS[token.id]?.[token.form] ?? token.form) : null;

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
      {SECTION_GLYPHS[token.id]}
      <span>{meta.shortLabel}</span>
      {formTag ? (
        <span className="rounded bg-muted px-1.5 py-0.5 text-2xs font-normal text-muted-foreground">
          {formTag}
        </span>
      ) : null}
      {hasMenu ? <Icon name="ChevronDown" className="size-3 opacity-55" aria-hidden /> : null}
    </span>
  );
}

/** Interactive Macro Sidebar Composer (`Fixed Top` .. `Hidden`). */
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
  const blockDragRef = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  const layout = preferences.sidebarSectionLayout;

  const saveLayout = (next: SidebarSectionLayout) => {
    setAppearance({ sidebarSectionLayout: storedSidebarSectionLayout(next) });
  };

  const containers = {
    top: layout.top.map((t) => ({ ...t, key: t.id })),
    before: layout.before.map((t) => ({ ...t, key: t.id })),
    after: layout.after.map((t) => ({ ...t, key: t.id })),
    bottom: layout.bottom.map((t) => ({ ...t, key: t.id })),
    hidden: layout.hidden.map((t) => ({ ...t, key: t.id })),
  };

  const { drag, startDrag } = useZoneBoardDrag<
    SidebarSectionZone,
    SidebarSectionToken & { readonly key: string }
  >({
    rootRef,
    containers,
    validZones: SIDEBAR_SECTION_ZONES,
    zoneSelector: "[data-section-zone]",
    zoneAttr: "data-section-zone",
    itemSelector: "[data-section-id]",
    itemAttr: "data-section-id",
    onHoverKey: (key) => onHighlightSection?.(key as SidebarSectionId | null),
    onDrop: (key, target) => {
      const id = key as SidebarSectionId;
      saveLayout(moveSidebarSection(layout, id, target.zone, target.index));
      setAnnouncement(`Moved ${sidebarSectionMeta(id).label} to ${ZONE_META[target.zone].label}.`);
    },
  });

  const handleKeyboardMove = (id: SidebarSectionId, e: ReactKeyboardEvent) => {
    if (!e.altKey) return;
    const current = findSidebarSectionPlacement(layout, id);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const idx = current.index + (e.key === "ArrowRight" ? 1 : -1);
      if (idx >= 0 && idx < layout[current.zone].length)
        saveLayout(moveSidebarSection(layout, id, current.zone, idx));
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const nextZone =
        SIDEBAR_SECTION_ZONES[
          SIDEBAR_SECTION_ZONES.indexOf(current.zone) + (e.key === "ArrowDown" ? 1 : -1)
        ];
      if (nextZone) saveLayout(moveSidebarSection(layout, id, nextZone, layout[nextZone].length));
    }
  };

  const draggedToken = drag
    ? findSidebarSectionPlacement(layout, drag.key as SidebarSectionId).token
    : null;
  const groupTabsVisible = isSidebarSectionVisible(layout, "groupTabs");

  const renderZone = (zone: SidebarSectionZone) => (
    <ZoneLane
      key={zone}
      dataAttr="data-section-zone"
      zone={zone}
      ariaLabel={`${ZONE_META[zone].label} sidebar zone`}
      hidden={zone === "hidden"}
      insertAt={drag?.target?.zone === zone ? drag.target.index : null}
      labelNode={
        <div className="w-24 shrink-0">
          <div className="text-xs font-medium text-foreground">{ZONE_META[zone].label}</div>
          <div className="text-2xs text-muted-foreground/80">{ZONE_META[zone].hint}</div>
        </div>
      }
      emptyLabel={
        zone === "hidden"
          ? "Drop blocks here to hide them from the sidebar"
          : "Empty zone — collapses automatically"
      }
      items={containers[zone]}
      draggingKey={drag?.key ?? null}
      renderItem={(token, isDragged) => {
        const meta = sidebarSectionMeta(token.id);
        const forms = sidebarSectionForms(token.id);
        const hidden = zone === "hidden";
        return (
          <div
            key={token.id}
            data-section-id={token.id}
            className={cn(
              "group/chip relative inline-flex items-center transition-opacity",
              isDragged && "opacity-25",
            )}
          >
            <Menu
              label={`Configure ${meta.label}`}
              trigger={
                <button
                  type="button"
                  aria-label={`${meta.label} in ${ZONE_META[zone].label}${meta.scopeTag ? ` (${meta.scopeTag})` : ""}. Drag to reposition, Alt+Arrows to reorder, or click for variants.`}
                  title={`${meta.description} (Alt+Arrows reorder)`}
                  onMouseEnter={() => onHighlightSection?.(token.id)}
                  onMouseLeave={() => onHighlightSection?.(null)}
                  onPointerDown={(e) => {
                    if (e.button === 0 && !blockDragRef.current)
                      startDrag(token.id, e.clientX, e.clientY);
                  }}
                  onKeyDown={(e) => handleKeyboardMove(token.id, e)}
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
                      saveLayout(
                        setSidebarSectionForm(layout, token.id, nextForm as SidebarSectionForm),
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
              {SIDEBAR_SECTION_ZONES.map((tz) => (
                <MenuItem
                  key={tz}
                  icon={tz === zone ? "Check" : undefined}
                  label={`${ZONE_META[tz].label} (${ZONE_META[tz].hint})`}
                  disabled={tz === zone}
                  onSelect={() =>
                    saveLayout(moveSidebarSection(layout, token.id, tz, Number.POSITIVE_INFINITY))
                  }
                />
              ))}
            </Menu>
            <button
              type="button"
              aria-label={hidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
              title={hidden ? `Show ${meta.label}` : `Hide ${meta.label}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                blockDragRef.current = true;
              }}
              onPointerUp={() => {
                blockDragRef.current = false;
              }}
              onClick={(e) => {
                e.stopPropagation();
                saveLayout(setSidebarSectionVisible(layout, token.id, hidden));
              }}
              className={cn(
                "-ml-2 z-10 flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-2xs transition-opacity hover:border-primary hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                hidden ? "opacity-90 text-primary" : "opacity-0 group-hover/chip:opacity-100",
              )}
            >
              <Icon name={hidden ? "Eye" : "X"} className="size-2.5" aria-hidden />
            </button>
          </div>
        );
      }}
    />
  );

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
            Drag whole sections across fixed docks, scroll stream, or Hidden — click any chip to
            swap variant (e.g. Pinned All vs Current tab).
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
          {!isDefaultSidebarSectionLayout(layout) ? (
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
          <span className="text-2xs">Always visible between Before List and After List</span>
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
          {[
            {
              key: "bulk",
              icon: "ListTodo" as const,
              label: "Bulk select icon",
              active: preferences.showBulkSelectButton,
              disabled: false,
              onToggle: () =>
                setAppearance({ showBulkSelectButton: !preferences.showBulkSelectButton }),
            },
            {
              key: "groups",
              icon: "Folder" as const,
              label: "Group manager icon",
              active: preferences.showGroupManageButton && groupTabsVisible,
              disabled: !groupTabsVisible,
              onToggle: () =>
                setAppearance({ showGroupManageButton: !preferences.showGroupManageButton }),
            },
          ].map((btn) => (
            <button
              key={btn.key}
              type="button"
              disabled={btn.disabled}
              aria-pressed={btn.active}
              onClick={btn.onToggle}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55",
                btn.active
                  ? "border-primary/45 bg-primary/8 text-foreground"
                  : "border-border/60 bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon name={btn.icon} className="size-3.5" aria-hidden />
              <span>{btn.label}</span>
            </button>
          ))}
          <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/50 bg-muted/30 px-2.5 text-2xs text-muted-foreground">
            <Icon name="Lock" className="size-3 text-primary/70" aria-hidden />
            <span>View options icon always stays accessible</span>
          </span>
        </div>
      </div>

      <DragFloatingPreview drag={drag}>
        {draggedToken ? <SectionChipFace token={draggedToken} lifted /> : null}
      </DragFloatingPreview>
    </div>
  );
}
