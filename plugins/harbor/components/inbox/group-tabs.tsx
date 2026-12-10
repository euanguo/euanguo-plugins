import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { Icon } from "@bb-ui/icon";
import { cn } from "@/lib/ui/utils";
import { CHROME_EDGE_CLASS } from "@/components/inbox/inbox-layout";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import { StatusDot } from "@/components/inbox/family-status";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { automaticProjectColor } from "@/lib/domain/project-colors";
import type { ScopeStripMode } from "@/lib/domain/scope-strip";
import { normalizeCompactLabel } from "@/lib/ui/scope-strip-fit";
import { useScopeStripFit } from "@/hooks/use-scope-strip-fit";
import {
  groupScopeKey,
  type GroupScope,
  type GroupTab,
} from "@/lib/domain/groups";

const COMPACT_SINGLE_TAB_CLASS =
  "relative flex size-6 items-center justify-center rounded-md px-px text-2xs";

const COMPACT_PILL_TAB_CLASS =
  "relative flex h-6 min-w-6 max-w-[9rem] items-center justify-center rounded-md px-0.5 text-2xs";

const COMPACT_BADGE_CLASS =
  "harbor-scope-badge pointer-events-none relative flex h-[22px] min-w-[22px] shrink-0 select-none items-center justify-center rounded-md border leading-none transition-colors duration-150 ease-out motion-reduce:transition-none";

const COMPACT_BADGE_TEXT_CLASS =
  "whitespace-nowrap text-[11px] font-medium leading-none";

/**
 * The horizontal scope strip above the tree.
 *
 * It is a scope selector, not a second tree: picking a group narrows what the
 * tree below draws, and projects are still the first level inside it.
 *
 * Every group is one coloured badge. A badge starts as a single-character
 * square tile and grows into a pill showing as much of the name as the strip
 * can hold, so the same identity reads the same way at any sidebar width; the
 * full name stays available on hover and to assistive technology. Asking for
 * names (`scopeStrip`) pins every badge to its whole name and lets the strip
 * scroll instead of shortening them.
 *
 * The strip scrolls sideways rather than wrapping, because with many groups a
 * wrapped strip would push the actual thread list off screen. It hands that
 * scrolling to `ScrollStrip`, which keeps the bar hidden and fades whichever
 * edge still hides a tab, so the strip's height never changes.
 */
export function GroupTabs({
  tabs,
  activeKey,
  panelId,
  onSelect,
  onManage,
  showManageButton = true,
  scopeStrip,
  leading,
  children,
}: {
  tabs: readonly GroupTab[];
  activeKey: string;
  onSelect: (scope: GroupScope) => void;
  onManage: () => void;
  showManageButton?: boolean;
  /** Whether the badges may shorten to fit, or must keep the names whole. */
  scopeStrip: ScopeStripMode;
  /**
   * Trailing controls for the strip. The project count and these actions used
   * to sit on their own "PROJECTS" row below the tabs, which repeated what the
   * tab counts already say; folding them in here gives the thread list that
   * row back.
   */
  /**
   * Drawn before the tabs. The feature view has no scope strip, so this is
   * where its feature selector sits.
   */
  leading?: ReactNode;
  children?: ReactNode;
  /** Id of the element the tabs control — the tree below the strip. */
  panelId: string;
}) {
  const stripBox = useRef<HTMLDivElement>(null);
  const compactProbe = useRef<HTMLDivElement>(null);
  const tabSpecs = useMemo(
    () =>
      tabs.map((tab) => ({
        key: groupScopeKey(tab.scope),
        label: tab.label,
      })),
    [tabs],
  );
  const displays = useScopeStripFit({
    box: stripBox,
    compactProbe,
    tabs: tabSpecs,
    fullNames: scopeStrip === "labels",
  });
  const tabId = (key: string) => `${panelId}-tab-${encodeURIComponent(key)}`;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 py-1",
        CHROME_EDGE_CLASS,
      )}
    >
      {leading}
      <div ref={stripBox} className="relative min-w-0 flex-1">
        <ScrollStrip
          role="tablist"
          aria-label="Project groups"
          className="flex w-full items-center gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const key = groupScopeKey(tab.scope);
            const selected = key === activeKey;
            const display = displays.get(key);
            const singleTile = display?.singleTile ?? true;
            return (
              <span key={key} className="shrink-0">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  // A `role="tab"` without a `tabpanel` to point at is a tab
                  // with no panel: screen readers announce it as an unassociated
                  // control and the arrow-key model has nowhere to go. The tree
                  // below is that panel — the strip narrows what it draws — so
                  // the two are wired together rather than left as loose roles.
                  aria-controls={panelId}
                  aria-label={tab.label}
                  id={tabId(key)}
                  onClick={() => onSelect(tab.scope)}
                  title={tab.label}
                  data-bb-icon-button={singleTile ? "" : undefined}
                  className={cn(
                    singleTile
                      ? COMPACT_SINGLE_TAB_CLASS
                      : COMPACT_PILL_TAB_CLASS,
                    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  )}
                >
                  <span
                    aria-hidden
                    data-harbor-project-badge={key}
                    data-selected={selected ? "true" : "false"}
                    className={cn(
                      COMPACT_BADGE_CLASS,
                      COMPACT_BADGE_TEXT_CLASS,
                      singleTile ? "size-[22px] px-0" : "px-1.5",
                    )}
                    style={
                      {
                        "--harbor-badge-accent": automaticProjectColor(key),
                      } as CSSProperties
                    }
                  >
                    {display?.text ?? "?"}
                  </span>
                  {tab.statusKind === null ? null : (
                    <span
                      data-selected={selected ? "true" : "false"}
                      className="harbor-scope-dot absolute right-0 top-0 flex shrink-0 items-center rounded-full"
                    >
                      <StatusDot
                        status={familyStatusPresentation(tab.statusKind)}
                      />
                    </span>
                  )}
                </button>
              </span>
            );
          })}
        </ScrollStrip>
        {/*
         * The tile and pill chrome metrics plus the full names, laid out off to
         * the side and never seen. Measuring from here keeps what is on screen
         * from feeding back into its own fit calculation.
         */}
        <div
          aria-hidden
          className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
        >
          <div ref={compactProbe} className="flex w-max items-center gap-1">
            <span data-probe-tile="" className={COMPACT_SINGLE_TAB_CLASS}>
              <span className="size-[22px] rounded-md text-[11px] leading-none" />
            </span>
            <span
              data-probe-pill-chrome=""
              className={cn(COMPACT_PILL_TAB_CLASS, "min-w-0")}
            >
              <span className={cn(COMPACT_BADGE_CLASS, "min-w-0 px-1.5")} />
            </span>
            {tabs.map((tab) => {
              const key = groupScopeKey(tab.scope);
              return (
                <span
                  key={key}
                  data-probe-compact-text={key}
                  className={COMPACT_BADGE_TEXT_CLASS}
                >
                  {normalizeCompactLabel(tab.label)}
                </span>
              );
            })}
          </div>
        </div>
      </div>
      {children === undefined ? null : (
        <span className="flex shrink-0 items-center gap-0.5">{children}</span>
      )}
      {showManageButton ? (
        <button
          type="button"
          aria-label="Manage groups"
          title="Manage groups"
          onClick={onManage}
          data-bb-icon-button=""
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground",
            "hover:bg-sidebar-accent hover:text-foreground",
            "focus-visible:outline-none focus-visible:bg-sidebar-accent focus-visible:text-foreground",
          )}
        >
          <Icon name="Folder02" className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
