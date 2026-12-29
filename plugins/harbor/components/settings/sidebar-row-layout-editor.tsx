import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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

const FORM_BADGE_LABELS: Readonly<Record<string, string>> = {
  "Remote · icon only": "Icon",
  "All machines · icon only": "All · Icon",
  "All machines · icon & name": "All",
  "Wrap two lines": "2 lines",
  "Count pill only": "Count",
  "Time / duration only": "Age",
};

const BADGE_VISIBLE_FORMS = new Set([
  "remote-icon",
  "icon",
  "compact",
  "wrap",
  "always",
  "chip",
  "time-only",
]);

const ROW_GLYPHS: Readonly<Record<SidebarRowItemId, ReactNode>> = {
  status: <span aria-hidden className="size-2 shrink-0 rounded-full bg-emerald-500" />,
  pin: <Icon name="Pin" className="size-3 shrink-0 text-amber-500" aria-hidden />,
  title: (
    <span aria-hidden className="font-serif text-xs font-bold leading-none">
      T
    </span>
  ),
  time: <Icon name="Clock" className="size-3 shrink-0" aria-hidden />,
  project: <Icon name="Folder02" className="size-3 shrink-0 text-blue-500" aria-hidden />,
  branch: <Icon name="GitBranch" className="size-3 shrink-0" aria-hidden />,
  conflict: <Icon name="AlertTriangle" className="size-3 shrink-0 text-amber-500" aria-hidden />,
  host: <Icon name="Laptop" className="size-3 shrink-0" aria-hidden />,
  diff: (
    <span
      aria-hidden
      className="font-mono text-2xs font-semibold text-emerald-600 dark:text-emerald-400"
    >
      ±
    </span>
  ),
  pullRequest: (
    <span aria-hidden className="font-mono text-2xs font-semibold text-purple-500">
      #
    </span>
  ),
  subagents: <Icon name="Workflow" className="size-3 shrink-0" aria-hidden />,
  children: <Icon name="Layers" className="size-3 shrink-0" aria-hidden />,
  provider: (
    <span aria-hidden className="rounded bg-muted px-1 font-mono text-2xs font-semibold">
      AI
    </span>
  ),
  spacer: null,
};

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
  const rawForm = token.form !== null ? sidebarRowFormLabel(token.id, token.form) : null;
  const badge =
    rawForm && token.form && BADGE_VISIBLE_FORMS.has(token.form)
      ? (FORM_BADGE_LABELS[rawForm] ?? rawForm)
      : null;

  return (
    <span
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-border/80 bg-background pl-1.5 pr-2 text-xs text-foreground select-none",
        lifted && "shadow-lg ring-1 ring-primary/40",
        joined && "border-0 bg-transparent pr-1",
      )}
    >
      <Icon name="GripVertical" className="size-3 shrink-0 opacity-45" aria-hidden />
      {ROW_GLYPHS[token.id]}
      <span className="font-medium whitespace-nowrap">{meta.shortLabel}</span>
      {badge ? (
        <span className="rounded bg-muted px-1 py-px text-2xs text-muted-foreground whitespace-nowrap">
          {badge}
        </span>
      ) : null}
    </span>
  );
}

const HEIGHT_OPTIONS = [
  {
    key: "fit",
    label: "Fit each thread",
    hint: "Collapse unused lines so short threads stay compact.",
    fixed: false,
    widths: ["w-2/3", "w-11/12", null],
  },
  {
    key: "same",
    label: "Same height",
    hint: "Reserve configured Middle/Bottom lines so all cards align.",
    fixed: true,
    widths: ["w-3/5", "w-full", "w-4/5"],
  },
] as const;

/** Drag-and-drop 4-lane row composer (`Top` / `Middle` / `Bottom` / `Hidden`). */
export function SidebarRowLayoutEditor({
  layout,
  setAppearance,
}: {
  readonly layout: SidebarRowLayout;
  readonly setAppearance: SettingsSetter;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const focusKeyRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const saveLayout = (next: SidebarRowLayout) => {
    setAppearance({ sidebarRowLayout: storedSidebarRowLayout(next) });
  };

  const { drag, startDrag } = useZoneBoardDrag<SidebarRowLine, SidebarRowToken>({
    rootRef,
    containers: layout,
    validZones: SIDEBAR_ROW_LINES,
    zoneSelector: "[data-layout-line]",
    zoneAttr: "data-layout-line",
    itemSelector: "[data-layout-key]",
    itemAttr: "data-layout-key",
    allowZone: (key, line) =>
      !(line === "hidden" && findSidebarRowToken(layout, key)?.token.id === "title"),
    onDrop: (key, target) => {
      saveLayout(moveSidebarRowToken(layout, key, target.zone, target.index));
    },
  });

  useLayoutEffect(() => {
    const key = focusKeyRef.current;
    if (key === null) return;
    focusKeyRef.current = null;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-layout-key="${CSS.escape(key)}"]`)
      ?.focus({ preventScroll: true });
  });

  const handleKeyboardMove = (key: string, event: ReactKeyboardEvent) => {
    const dirs = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 } as const;
    if (!(event.key in dirs)) return;
    const found = findSidebarRowToken(layout, key);
    if (!found) return;
    event.preventDefault();

    let target: { line: SidebarRowLine; index: number } | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const idx = found.index + dirs[event.key];
      if (idx >= 0 && idx < layout[found.line].length) target = { line: found.line, index: idx };
    } else {
      const nextLine =
        SIDEBAR_ROW_LINES[
          SIDEBAR_ROW_LINES.indexOf(found.line) + dirs[event.key as "ArrowUp" | "ArrowDown"]
        ];
      if (nextLine && !(nextLine === "hidden" && found.token.id === "title")) {
        target = { line: nextLine, index: Math.min(found.index, layout[nextLine].length) };
      }
    }
    if (!target) return;
    const next = moveSidebarRowToken(layout, key, target.line, target.index);
    const meta = sidebarRowItemMeta(found.token.id);
    if (findSidebarRowToken(next, key) === null) {
      const resolved = resolveSidebarRowLayout(storedSidebarRowLayout(next))[found.line];
      focusKeyRef.current = (resolved[found.index] ?? resolved[found.index - 1])?.key ?? null;
      setAnnouncement(`Removed ${meta.label}.`);
    } else {
      focusKeyRef.current = key;
      setAnnouncement(`${meta.label} moved to ${LINE_LABELS[target.line]}.`);
    }
    saveLayout(next);
  };

  const draggedToken = drag ? findSidebarRowToken(layout, drag.key)?.token : null;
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
              saveLayout(insertSidebarRowSpacer(layout, "bottom", Number.POSITIVE_INFINITY).layout)
            }
          >
            <Icon name="Plus" className="size-3.5" aria-hidden />
            <span>Spacer</span>
          </Button>
          {!isDefaultSidebarRowLayout(layout) ? (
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
        {SIDEBAR_ROW_LINES.map((line) => (
          <ZoneLane
            key={line}
            dataAttr="data-layout-line"
            zone={line}
            ariaLabel={`${LINE_LABELS[line]} row line`}
            hidden={line === "hidden"}
            insertAt={drag?.target?.zone === line ? drag.target.index : null}
            refuses={line === "hidden" && draggedToken?.id === "title"}
            labelNode={
              <span className="w-14 shrink-0 text-xs font-medium text-muted-foreground">
                {LINE_LABELS[line]}
              </span>
            }
            emptyLabel={
              line === "hidden"
                ? "Drag blocks here to hide them (Title stays visible)"
                : "Empty line — collapses unless Same height is active"
            }
            items={layout[line]}
            draggingKey={drag?.key ?? null}
            renderItem={(token, isDragged) => {
              const meta = sidebarRowItemMeta(token.id);
              const forms = sidebarRowItemForms(token.id);
              const hasMenu = token.id !== "spacer";
              const button = (
                <button
                  key={token.key}
                  type="button"
                  data-layout-key={token.key}
                  data-layout-item-line={line}
                  title={`${meta.label}: ${meta.description} Drag or use arrow keys to move.`}
                  aria-label={`Move ${meta.label}`}
                  onPointerDown={(e) => {
                    if (e.button === 0) startDrag(token.key, e.clientX, e.clientY);
                  }}
                  onKeyDown={(e) => handleKeyboardMove(token.key, e)}
                  className={cn(
                    "inline-flex cursor-grab touch-none items-center rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
                    token.id === "spacer" && "min-w-14 flex-1",
                    isDragged && !hasMenu && "opacity-35",
                  )}
                >
                  <TokenChipFace token={token} joined={hasMenu} />
                </button>
              );
              if (!hasMenu) return button;
              return (
                <span
                  key={token.key}
                  className={cn(
                    "inline-flex h-7 items-center rounded-md border border-border/80 bg-background transition-opacity",
                    isDragged && "opacity-35",
                  )}
                >
                  {button}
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
                            saveLayout(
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
                            saveLayout(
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
                          saveLayout(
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
            }}
          />
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        Time & status shares one slot: placing it at the end of Top anchors status/duration on the
        top corner; moving Time to Hidden falls back to minimal corner status.
      </p>

      <div className="space-y-2">
        <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Row height
        </span>
        <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
          {HEIGHT_OPTIONS.map((option) => {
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
                <span
                  aria-hidden
                  className={cn(
                    "flex w-12 shrink-0 flex-col justify-center gap-1 rounded border border-border/60 bg-background/80 p-1.5",
                    option.fixed ? "h-9" : "h-7",
                  )}
                >
                  {option.widths.map((w, idx) =>
                    w === null ? (
                      option.fixed ? (
                        <span key={idx} className="h-1 w-0" />
                      ) : null
                    ) : (
                      <span
                        key={idx}
                        className={cn("block h-1 rounded-full bg-muted-foreground/45", w)}
                      />
                    ),
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">{option.label}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{option.hint}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <DragFloatingPreview drag={drag}>
        {draggedToken ? <TokenChipFace token={draggedToken} lifted /> : null}
      </DragFloatingPreview>
    </div>
  );
}
