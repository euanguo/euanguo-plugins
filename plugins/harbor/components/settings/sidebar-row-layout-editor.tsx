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
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "@/components/ui/menu";
import {
  type RowLayoutDropTarget,
  type RowLayoutGeometry,
  computeRowDropTarget,
  measureRowLayoutGeometry,
} from "@/components/settings/row-layout-geometry";
import type { SettingsSetter } from "@/components/ui/settings-row";
import {
  findSidebarRowToken,
  insertSidebarRowSpacer,
  isDefaultSidebarRowLayout,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  SIDEBAR_ROW_LINES,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLayout,
  type SidebarRowLine,
  type SidebarRowToken,
  sidebarRowFormLabel,
  sidebarRowItemForms,
  sidebarRowItemMeta,
  storedSidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import { cn } from "@/lib/ui/utils";

const LINE_LABELS: Readonly<Record<SidebarRowLine, string>> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
  hidden: "Hidden",
};

function GripDotsIcon() {
  return (
    <svg
      viewBox="0 0 12 16"
      width="10"
      height="14"
      fill="currentColor"
      aria-hidden
      className="shrink-0 text-muted-foreground/55"
    >
      <circle cx="3.5" cy="4" r="1" />
      <circle cx="8.5" cy="4" r="1" />
      <circle cx="3.5" cy="8" r="1" />
      <circle cx="8.5" cy="8" r="1" />
      <circle cx="3.5" cy="12" r="1" />
      <circle cx="8.5" cy="12" r="1" />
    </svg>
  );
}

function TokenGlyph({ id }: { readonly id: SidebarRowItemId }) {
  switch (id) {
    case "status":
      return (
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-emerald-500"
        />
      );
    case "pin":
      return <Icon name="Pin" className="size-3 shrink-0 text-amber-500" aria-hidden />;
    case "title":
      return <span aria-hidden className="font-serif text-xs font-bold leading-none">T</span>;
    case "time":
      return <Icon name="Clock" className="size-3 shrink-0" aria-hidden />;
    case "project":
      return <Icon name="Folder02" className="size-3 shrink-0 text-blue-500" aria-hidden />;
    case "branch":
      return <Icon name="GitBranch" className="size-3 shrink-0" aria-hidden />;
    case "conflict":
      return <Icon name="AlertTriangle" className="size-3 shrink-0 text-amber-500" aria-hidden />;
    case "host":
      return (
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden className="shrink-0">
          <rect x="2.5" y="3" width="11" height="7.5" rx="1.2" />
          <path d="M1.2 12.5h13.6" />
        </svg>
      );
    case "diff":
      return (
        <span aria-hidden className="font-mono text-2xs font-semibold text-emerald-600 dark:text-emerald-400">
          ±
        </span>
      );
    case "pullRequest":
      return <span aria-hidden className="font-mono text-2xs font-semibold text-purple-500">#</span>;
    case "subagents":
      return <Icon name="Workflow" className="size-3 shrink-0" aria-hidden />;
    case "children":
      return <Icon name="Layers" className="size-3 shrink-0" aria-hidden />;
    case "provider":
      return (
        <span aria-hidden className="rounded bg-muted px-1 font-mono text-2xs font-semibold">
          AI
        </span>
      );
    case "spacer":
      return null;
  }
}

function TokenChipFace({
  token,
  lifted = false,
  joined = false,
}: {
  readonly token: SidebarRowToken;
  readonly lifted?: boolean;
  readonly joined?: boolean;
}) {
  if (token.id === "spacer") {
    return (
      <span
        className={cn(
          "flex h-7 w-full min-w-14 items-center justify-center rounded-md border border-dashed border-muted-foreground/40 bg-background/50 px-2.5 text-2xs font-medium text-muted-foreground",
          lifted && "bg-background shadow-md",
        )}
      >
        space
      </span>
    );
  }
  const meta = sidebarRowItemMeta(token.id);
  const compactFormHint =
    token.form !== null ? sidebarRowFormLabel(token.id, token.form) : null;
  return (
    <span
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-border/80 bg-background pl-1.5 pr-2 text-xs text-foreground select-none",
        lifted && "shadow-lg ring-1 ring-primary/40",
        joined && "border-0 bg-transparent pr-1",
      )}
    >
      <GripDotsIcon />
      <TokenGlyph id={token.id} />
      <span className="font-medium whitespace-nowrap">{meta.shortLabel}</span>
      {compactFormHint && (token.form === "icon" || token.form === "compact" || token.form === "wrap" || token.form === "always" || token.form === "chip" || token.form === "time-only") ? (
        <span className="rounded bg-muted px-1 py-px text-2xs text-muted-foreground whitespace-nowrap">
          {compactFormHint === "Icon only (hide hostname)"
            ? "Icon"
            : compactFormHint === "Wrap two lines"
              ? "2 lines"
              : compactFormHint === "Count pill only"
                ? "Count"
                : compactFormHint === "Time / duration only"
                  ? "Age"
                  : compactFormHint}
        </span>
      ) : null}
    </span>
  );
}

function DraggableTokenChip({
  token,
  line,
  layout,
  dragging,
  onPointerStart,
  onKeyMove,
  onSave,
}: {
  readonly token: SidebarRowToken;
  readonly line: SidebarRowLine;
  readonly layout: SidebarRowLayout;
  readonly dragging: boolean;
  readonly onPointerStart: (
    tokenKey: string,
    clientX: number,
    clientY: number,
  ) => void;
  readonly onKeyMove: (key: string, event: ReactKeyboardEvent) => void;
  readonly onSave: (next: SidebarRowLayout) => void;
}) {
  const meta = sidebarRowItemMeta(token.id);
  const forms = sidebarRowItemForms(token.id);
  const hasMenu = token.id !== "spacer";

  const chipBody = (
    <button
      type="button"
      data-layout-key={token.key}
      data-layout-item-line={line}
      title={`${meta.label}: ${meta.description} Drag or use arrow keys to move.`}
      aria-label={`Move ${meta.label}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        onPointerStart(token.key, event.clientX, event.clientY);
      }}
      onKeyDown={(event) => onKeyMove(token.key, event)}
      className={cn(
        "inline-flex cursor-grab touch-none items-center rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
        token.id === "spacer" && "min-w-14 flex-1",
        dragging && !hasMenu && "opacity-35",
      )}
    >
      <TokenChipFace token={token} joined={hasMenu} />
    </button>
  );

  if (!hasMenu) {
    return chipBody;
  }

  return (
    <span
      className={cn(
        "inline-flex h-7 items-center rounded-md border border-border/80 bg-background transition-opacity",
        dragging && "opacity-35",
      )}
    >
      {chipBody}
      <Menu
        label={`Options for ${meta.label}`}
        trigger={
          <button
            type="button"
            aria-label={`Configure ${meta.label}`}
            className="flex h-full items-center justify-center rounded-r-md border-l border-border/60 px-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="ChevronDown" className="size-3" aria-hidden />
          </button>
        }
      >
        <MenuLabel>{meta.label}</MenuLabel>
        {forms.length > 0 && token.form !== null ? (
          <>
            <MenuRadioGroup
              value={token.form}
              onValueChange={(nextForm) =>
                onSave(
                  setSidebarRowTokenForm(
                    layout,
                    token.key,
                    nextForm as SidebarRowItemForm,
                  ),
                )
              }
            >
              {forms.map((form) => (
                <MenuRadioItem
                  key={form}
                  value={form}
                  label={sidebarRowFormLabel(token.id, form)}
                />
              ))}
            </MenuRadioGroup>
            <MenuSeparator />
          </>
        ) : null}
        {(["top", "middle", "bottom"] as const)
          .filter((targetLine) => targetLine !== line)
          .map((targetLine) => (
            <MenuItem
              key={targetLine}
              label={`Move to ${LINE_LABELS[targetLine]}`}
              onSelect={() =>
                onSave(
                  moveSidebarRowToken(
                    layout,
                    token.key,
                    targetLine,
                    Number.POSITIVE_INFINITY,
                  ),
                )
              }
            />
          ))}
        {token.id !== "title" && line !== "hidden" ? (
          <MenuItem
            label="Hide block"
            onSelect={() =>
              onSave(
                moveSidebarRowToken(
                  layout,
                  token.key,
                  "hidden",
                  Number.POSITIVE_INFINITY,
                ),
              )
            }
          />
        ) : null}
      </Menu>
    </span>
  );
}

const SKETCH_ROWS = [
  { key: "full", widths: ["w-3/5", "w-full", "w-4/5"] },
  { key: "title-only", widths: [null, "w-4/5", null] },
  { key: "two-line", widths: ["w-2/3", "w-11/12", null] },
] as const;

function HeightSketch({ sameHeight }: { readonly sameHeight: boolean }) {
  return (
    <span
      aria-hidden
      className="flex w-12 shrink-0 flex-col gap-1 rounded border border-border/70 bg-background p-1.5"
    >
      {SKETCH_ROWS.map((row) => (
        <span key={row.key} className="flex flex-col gap-0.5 rounded bg-muted/40 p-0.5">
          {row.widths.map((w, index) => {
            if (w === null && !sameHeight) return null;
            return (
              <span
                key={`${row.key}-${index}`}
                className={cn(
                  "h-1 rounded-full",
                  w === null ? "w-0 bg-transparent" : `${w} bg-muted-foreground/45`,
                )}
              />
            );
          })}
        </span>
      ))}
    </span>
  );
}

interface ActiveDragState {
  readonly key: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly target: RowLayoutDropTarget | null;
}

/**
 * T3-Code-inspired 4-lane drag-and-drop row composer (`Top` / `Middle` / `Bottom` / `Hidden`)
 * with repeatable `+ Spacer`, token-inline `▾` form menus, keyboard navigation,
 * and visual `Fit each thread` vs `Same height` alignment sketches.
 */
export function SidebarRowLayoutEditor({
  layout,
  setAppearance,
}: {
  readonly layout: SidebarRowLayout;
  readonly setAppearance: SettingsSetter;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const geometryRef = useRef<RowLayoutGeometry | null>(null);
  const pendingRef = useRef<{
    readonly key: string;
    readonly startX: number;
    readonly startY: number;
  } | null>(null);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const focusKeyRef = useRef<string | null>(null);
  const [drag, setDrag] = useState<ActiveDragState | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const saveLayout = (next: SidebarRowLayout) => {
    setAppearance({ sidebarRowLayout: storedSidebarRowLayout(next) });
  };

  useEffect(() => {
    const cancelDrag = () => {
      pendingRef.current = null;
      geometryRef.current = null;
      activeDragRef.current = null;
      setDrag(null);
    };

    const onPointerMove = (event: PointerEvent) => {
      const currentLayout = layoutRef.current;
      if (pendingRef.current !== null && activeDragRef.current === null) {
        const dx = event.clientX - pendingRef.current.startX;
        const dy = event.clientY - pendingRef.current.startY;
        if (Math.hypot(dx, dy) < 4) return;
        const root = rootRef.current;
        if (!root) return;
        geometryRef.current = measureRowLayoutGeometry(
          root,
          pendingRef.current.startX,
          pendingRef.current.startY,
        );
        const key = pendingRef.current.key;
        const target = computeRowDropTarget({
          geometry: geometryRef.current,
          layout: currentLayout,
          draggingKey: key,
          pointerX: event.clientX,
          pointerY: event.clientY,
        });
        const nextState: ActiveDragState = {
          key,
          clientX: event.clientX,
          clientY: event.clientY,
          target,
        };
        activeDragRef.current = nextState;
        setDrag(nextState);
        return;
      }

      if (activeDragRef.current !== null && geometryRef.current !== null) {
        const target = computeRowDropTarget({
          geometry: geometryRef.current,
          layout: currentLayout,
          draggingKey: activeDragRef.current.key,
          pointerX: event.clientX,
          pointerY: event.clientY,
        });
        const nextState: ActiveDragState = {
          key: activeDragRef.current.key,
          clientX: event.clientX,
          clientY: event.clientY,
          target,
        };
        activeDragRef.current = nextState;
        setDrag(nextState);
      }
    };

    const onPointerUp = () => {
      const currentDrag = activeDragRef.current;
      if (currentDrag !== null && currentDrag.target !== null) {
        const next = moveSidebarRowToken(
          layoutRef.current,
          currentDrag.key,
          currentDrag.target.line,
          currentDrag.target.index,
        );
        setAppearance({ sidebarRowLayout: storedSidebarRowLayout(next) });
      }
      cancelDrag();
    };

    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeDragRef.current !== null) {
        event.preventDefault();
        event.stopPropagation();
        cancelDrag();
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", cancelDrag);
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", cancelDrag);
      window.removeEventListener("keydown", onKeyDownCapture, true);
    };
  }, [setAppearance]);

  useLayoutEffect(() => {
    const key = focusKeyRef.current;
    if (key === null) return;
    const element = rootRef.current?.querySelector<HTMLElement>(
      `[data-layout-key="${CSS.escape(key)}"]`,
    );
    focusKeyRef.current = null;
    element?.focus({ preventScroll: true });
  });

  const handleKeyboardMove = (key: string, event: ReactKeyboardEvent) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "ArrowUp" &&
      event.key !== "ArrowDown"
    ) {
      return;
    }
    const found = findSidebarRowToken(layout, key);
    if (!found) return;
    const lineIndex = SIDEBAR_ROW_LINES.indexOf(found.line);
    const target: RowLayoutDropTarget | null =
      event.key === "ArrowLeft"
        ? found.index > 0
          ? { line: found.line, index: found.index - 1 }
          : null
        : event.key === "ArrowRight"
          ? found.index < layout[found.line].length - 1
            ? { line: found.line, index: found.index + 1 }
            : null
          : (() => {
              const nextLine =
                SIDEBAR_ROW_LINES[
                  lineIndex + (event.key === "ArrowUp" ? -1 : 1)
                ];
              if (
                !nextLine ||
                (nextLine === "hidden" && found.token.id === "title")
              ) {
                return null;
              }
              return {
                line: nextLine,
                index: Math.min(found.index, layout[nextLine].length),
              };
            })();

    event.preventDefault();
    if (target === null) return;
    const next = moveSidebarRowToken(layout, key, target.line, target.index);
    const meta = sidebarRowItemMeta(found.token.id);
    if (findSidebarRowToken(next, key) === null) {
      const sibling =
        resolveSidebarRowLayout(storedSidebarRowLayout(next))[found.line][
          found.index
        ] ??
        resolveSidebarRowLayout(storedSidebarRowLayout(next))[found.line][
          found.index - 1
        ];
      focusKeyRef.current = sibling?.key ?? null;
      setAnnouncement(`Removed ${meta.label}.`);
    } else {
      focusKeyRef.current = key;
      setAnnouncement(
        `${meta.label} moved to ${LINE_LABELS[target.line]}.`,
      );
    }
    saveLayout(next);
  };

  const draggedToken = drag ? findSidebarRowToken(layout, drag.key)?.token : null;
  const isDefault = isDefaultSidebarRowLayout(layout);
  const sameHeight = layout.keepLines.length > 0;

  return (
    <div ref={rootRef} className="space-y-4">
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Thread Row Composer
          </h3>
          <p className="text-xs text-muted-foreground">
            Drag blocks across Top, Middle, Bottom, or Hidden — or click ▾ to switch display style.
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1 px-2.5 text-xs"
            onClick={() =>
              saveLayout(
                insertSidebarRowSpacer(layout, "bottom", Number.POSITIVE_INFINITY)
                  .layout,
              )
            }
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
            <span>Spacer</span>
          </Button>
          {!isDefault ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setAppearance({ sidebarRowLayout: {} })}
            >
              <Icon name="ArrowTurnBackward" className="size-3.5" aria-hidden />
              <span>Reset row</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="space-y-2">
        {SIDEBAR_ROW_LINES.map((line) => {
          const isHiddenLane = line === "hidden";
          const tokens = layout[line];
          const insertAt = drag?.target?.line === line ? drag.target.index : null;
          const refuses =
            isHiddenLane && draggedToken?.id === "title";

          const nodes: React.ReactNode[] = [];
          let position = 0;
          const insertionMarker = (
            <span
              key="insertion-mark"
              aria-hidden
              className="h-6 w-0.5 shrink-0 rounded-full bg-primary"
            />
          );
          for (const token of tokens) {
            const isDragged = token.key === drag?.key;
            if (insertAt === position && !isDragged) {
              nodes.push(insertionMarker);
            }
            if (!isDragged) {
              position += 1;
            }
            nodes.push(
              <DraggableTokenChip
                key={token.key}
                token={token}
                line={line}
                layout={layout}
                dragging={isDragged}
                onPointerStart={(tokenKey, clientX, clientY) => {
                  pendingRef.current = {
                    key: tokenKey,
                    startX: clientX,
                    startY: clientY,
                  };
                }}
                onKeyMove={handleKeyboardMove}
                onSave={saveLayout}
              />,
            );
          }
          if (insertAt !== null && insertAt >= position) {
            nodes.push(insertionMarker);
          }

          return (
            <section
              key={line}
              data-layout-line={line}
              aria-label={`${LINE_LABELS[line]} row line`}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 transition-colors",
                isHiddenLane
                  ? "border border-dashed border-border/80 bg-background/50"
                  : "border border-border/50 bg-muted/30",
                insertAt !== null && "border-primary/50 bg-primary/8 ring-1 ring-primary/30",
                refuses && "opacity-45",
              )}
            >
              <span className="w-14 shrink-0 text-xs font-medium text-muted-foreground">
                {LINE_LABELS[line]}
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {nodes.length > 0 ? (
                  nodes
                ) : (
                  <span className="text-xs text-muted-foreground/70">
                    {isHiddenLane
                      ? "Drag blocks here to hide them (Title stays visible)"
                      : "Empty line — collapses unless Same height is active"}
                  </span>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">
        Time & status shares one slot: placing it at the end of Top anchors status/duration on the top corner; moving Time to Hidden falls back to minimal corner status.
      </p>

      <div className="space-y-2">
        <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Row height
        </span>
        <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
          {(
            [
              {
                key: "fit",
                label: "Fit each thread",
                hint: "Collapse unused lines so short threads stay compact.",
                fixed: false,
              },
              {
                key: "same",
                label: "Same height",
                hint: "Reserve configured Middle/Bottom lines so all cards align.",
                fixed: true,
              },
            ] as const
          ).map((option) => {
            const active = sameHeight === option.fixed;
            return (
              <button
                key={option.key}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  saveLayout(
                    setSidebarRowLineKept(
                      setSidebarRowLineKept(layout, "middle", option.fixed),
                      "bottom",
                      option.fixed,
                    ),
                  )
                }
                className={cn(
                  "flex items-center gap-3 rounded-xl border p-3 text-left transition-colors",
                  active
                    ? "border-primary bg-primary/8"
                    : "border-border/70 bg-muted/15 hover:border-border hover:bg-muted/25",
                )}
              >
                <HeightSketch sameHeight={option.fixed} />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {option.label}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {option.hint}
                  </div>
                </div>
              </button>
            );
          })}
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
              <TokenChipFace token={draggedToken} lifted />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
