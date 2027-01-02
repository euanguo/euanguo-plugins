import {
  BRIDGE_ATTR,
  getFallbackComposerBridge,
  type BridgeHostNode,
  type ComposerBridge,
  type ComposerSelectionSnapshot,
} from "./picker-bridge.ts";
import {
  capitalizeWord,
  computeShowRouteProvider,
  formatModelDisplayLabel,
  formatReasoningLabel,
  modelComboKey,
  splitModelDisplayTag,
  stripBrandPrefix,
  type FavoriteModel,
  type PickerModel,
  type PickerProState,
  type PickerProvider,
  type RecentModel,
} from "./types.ts";

export const TAB_ATTR = "data-mpp-tab";
export const TAB_BAR_ATTR = "data-mpp-tabbar";
export const LIST_ATTR = "data-mpp-list";
export const ROW_ATTR = "data-mpp-row";
export const STAR_ATTR = "data-mpp-star";
export const GUTTER_ATTR = "data-mpp-gutter";
export const HAS_META_ATTR = "data-mpp-has-meta";
export const MORE_TRIGGER_ATTR = "data-mpp-more-trigger";
export const MORE_ROW_ATTR = "data-mpp-more-row";
export const ORDER_ATTR = "data-mpp-order";
export const RECENT_RANK_ATTR = "data-mpp-recent-rank";
export const RECENT_END_ATTR = "data-mpp-recent-end";
export const RECENT_HEADER_ATTR = "data-mpp-recent-header";
export const HEADER_ROW_ATTR = "data-mpp-header-row";
export const KB_ACTIVE_ATTR = "data-mpp-kb-active";
export const MODE_CLASS = "bb-mpp-dedicated-mode";
export const DEDICATED_ATTR = "data-mpp-dedicated";
export const DRAWER_ATTR = "data-mpp-drawer";

const ROW_SELECTOR = 'button[id*="-opt-"]';
const LEGACY_SEARCH_SELECTOR = 'input[placeholder="Search models"]:not([data-mpp-search])';
const SEARCH_SELECTOR = `input[role="combobox"][aria-autocomplete="list"][aria-controls]:not([data-mpp-search]), ${LEGACY_SEARCH_SELECTOR}`;
const DEDICATED_LIST_ID = "bb-mpp-quick-models";
const TAB_SELECTOR = 'button[title][class*="border-b-2"]';
const NATIVE_ROW_CLASS =
  "relative flex w-full cursor-default select-none items-center justify-between gap-3 rounded-sm px-2 text-xs outline-none hover:bg-state-hover hover:text-foreground transition-none data-[last-hovered]:bg-state-hover data-[last-hovered]:text-foreground focus-visible:bg-state-hover focus-visible:text-foreground py-[0.3125rem] max-md:pointer-coarse:py-2";
const TAB_BAR_CLASS =
  "flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1";
const TAB_CLASS =
  "flex items-center justify-center border-b-2 focus-visible:outline-none";

const STAR_PATH =
  "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z";
const STAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="${STAR_PATH}" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const FILLED_STAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${STAR_PATH}" fill="currentColor" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`;
const CLOCK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.6"/><path d="M12 7.5v4.75l3 1.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

function normalizeLabelKey(label: string): string {
  return label.replace(/\s+/gu, " ").trim().toLowerCase();
}

export function normalizeTabTitle(title: string): string {
  return title.replace(/\s*\(current thread\)$/u, "").trim();
}

export function holdsProviderIcon(
  element: Element | null | undefined,
): element is HTMLElement {
  return (
    typeof HTMLElement !== "undefined" &&
    element instanceof HTMLElement &&
    (element.matches("svg, img, [data-provider-logo]") ||
      element.querySelector("svg, img, [data-provider-logo]") !== null)
  );
}

function isMenuElementOpen(element: Element): boolean {
  return (
    element.closest(
      '[inert], [aria-hidden="true"], [data-state="closed"], [hidden]',
    ) === null
  );
}

export function findOpenMenu(doc: Document = document): HTMLElement | null {
  const inputs = Array.from(
    doc.querySelectorAll<HTMLInputElement>(SEARCH_SELECTOR),
  );
  for (const input of inputs) {
    if (!isMenuElementOpen(input)) continue;
    const root =
      input.closest<HTMLElement>(".model-picker-popover") ??
      input.closest<HTMLElement>('[class*="min-h-0"][class*="flex-col"]') ??
      input.closest<HTMLElement>("[data-persistent-drawer-content]");
    if (
      root &&
      isMenuElementOpen(root) &&
      (root.matches(".model-picker-popover") ||
        root.querySelector(".model-picker-body") ||
        input.matches(LEGACY_SEARCH_SELECTOR))
    ) {
      return root;
    }
  }
  const byPopoverClass = doc.querySelector<HTMLElement>(".model-picker-popover");
  if (
    byPopoverClass &&
    isMenuElementOpen(byPopoverClass) &&
    byPopoverClass.querySelector(`.model-picker-body, ${ROW_SELECTOR}`)
  ) {
    return byPopoverClass;
  }
  const roots = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '[class*="min-h-0"][class*="flex-col"][class*="p-0"]',
    ),
  );
  return (
    roots.find(
      (root) => isMenuElementOpen(root) && root.querySelector(ROW_SELECTOR) !== null,
    ) ?? null
  );
}

/**
 * Read BB's model row label safely.
 * BB 0.52+ puts `title` directly on `<button>`; older builds placed it on the
 * first `<span class="truncate">`. We explicitly ignore plugin-injected nodes
 * (`[data-mpp-star]`) so injected attributes can never poison row matching and
 * trigger a MutationObserver loop.
 */
export function rowTitle(row: Element): string {
  const direct = row.getAttribute("title")?.trim();
  if (direct) return direct;
  const legacyChild = row
    .querySelector<HTMLElement>(`:scope > [title]:not([${STAR_ATTR}])`)
    ?.getAttribute("title")
    ?.trim();
  if (legacyChild) return legacyChild;
  const truncateSpan = row.querySelector<HTMLElement>(":scope > span.truncate");
  return truncateSpan?.textContent?.trim() ?? "";
}

/**
 * Fallback visual label read from BB's row text spans (ignoring plugin nodes),
 * used when `<button title>` was replaced by a `disabledReason` tooltip.
 */
export function rowVisualLabel(row: Element): string {
  const base =
    row.querySelector<HTMLElement>(":scope > span.truncate")?.textContent?.trim() ??
    "";
  if (!base) return "";
  const qualifier = row
    .querySelector<HTMLElement>(
      `:scope > span.shrink-0 > span.truncate:not([${STAR_ATTR}])`,
    )
    ?.textContent?.trim();
  return qualifier ? `${base} · ${qualifier}` : base;
}

export function searchInput(root: HTMLElement): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(SEARCH_SELECTOR);
}

export function providerTabs(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(TAB_SELECTOR)).filter(
    (tab) => !tab.hasAttribute(TAB_ATTR),
  );
}

export function mainRows(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(ROW_SELECTOR)).filter(
    (row) => !row.closest(`[${LIST_ATTR}]`) && rowTitle(row).length > 0,
  );
}

export function resolveActiveProvider(
  root: HTMLElement,
  providers: readonly PickerProvider[],
): PickerProvider | null {
  const tabs = providerTabs(root);
  if (tabs.length > 0) {
    // Prefer `aria-pressed="true"` as React's authoritative active tab state,
    // falling back to `border-foreground` for legacy markup.
    const active =
      tabs.find((tab) => tab.getAttribute("aria-pressed") === "true") ??
      tabs.find((tab) => tab.classList.contains("border-foreground"));
    if (!active) return null;
    const title = normalizeTabTitle(active.title);
    const matches = providers.filter(
      (provider) => provider.displayName === title,
    );
    return matches.length === 1 ? matches[0]! : null;
  }
  return providers.length === 1 ? providers[0]! : null;
}

/**
 * Map observed native rows to catalog models cleanly. Ambiguous rows are
 * skipped individually rather than tearing down the whole menu.
 */
export function mapRows(
  provider: PickerProvider,
  rows: readonly HTMLButtonElement[],
): Map<HTMLButtonElement, PickerModel> {
  const allModels = [...provider.models, ...provider.more];
  const showRoute =
    provider.showRouteProvider ??
    computeShowRouteProvider(provider.models, provider.more);

  const byExpectedLabel = new Map<string, PickerModel[]>();
  const byBaseLabel = new Map<string, PickerModel[]>();

  for (const model of allModels) {
    const full = normalizeLabelKey(
      formatModelDisplayLabel(model, provider.brandPrefix, showRoute),
    );
    const listFull = byExpectedLabel.get(full) ?? [];
    listFull.push(model);
    byExpectedLabel.set(full, listFull);

    const base = normalizeLabelKey(
      formatModelDisplayLabel(model, provider.brandPrefix, false),
    );
    const listBase = byBaseLabel.get(base) ?? [];
    listBase.push(model);
    byBaseLabel.set(base, listBase);
  }

  const mapped = new Map<HTMLButtonElement, PickerModel>();
  const usedIds = new Set<string>();

  for (const row of rows) {
    const titleKey = normalizeLabelKey(rowTitle(row));
    const visualKey = normalizeLabelKey(rowVisualLabel(row));
    // Only fall back to unrouted base names on `showRoute` providers when `<button title>`
    // was replaced (e.g. by a `disabledReason` tooltip); normal unrouted rows from a
    // different provider must not falsely match routed models.
    const allowBaseFallback =
      !showRoute || (Boolean(titleKey) && titleKey !== visualKey);
    const candidates = [titleKey, visualKey].filter(
      (value, idx, arr) => value.length > 0 && arr.indexOf(value) === idx,
    );

    let matched: PickerModel | null = null;
    for (const key of candidates) {
      const exactMatches = byExpectedLabel.get(key);
      if (exactMatches && exactMatches.length === 1) {
        matched = exactMatches[0]!;
        break;
      }
      if (allowBaseFallback) {
        const baseMatches = byBaseLabel.get(key);
        if (baseMatches && baseMatches.length === 1) {
          matched = baseMatches[0]!;
          break;
        }
      }
    }

    if (!matched || usedIds.has(matched.id)) continue;
    usedIds.add(matched.id);
    mapped.set(row, matched);
  }

  return mapped;
}

export function dedicatedTabTitle(state: PickerProState): string {
  const { favoritesEnabled, recentFirstEnabled } = state.config;
  if (favoritesEnabled && recentFirstEnabled) return "Favorites & Recent";
  if (favoritesEnabled) return "Favorites";
  return "Recent";
}

interface DedicatedEntry {
  key: string;
  providerId: string;
  model: string;
  reasoningLevel: string;
  serviceTier?: string;
}

interface DedicatedSnapshotEntry extends DedicatedEntry {
  section: "favorite" | "recent";
}

interface SessionSnapshot {
  configSignature: string;
  nativeRecentByProvider: Map<string, string[]>;
  dedicatedEntries: DedicatedSnapshotEntry[] | null;
}

export interface PickerProMenuOptions {
  getState: () => PickerProState | null;
  toggleFavorite: (input: {
    providerId: string;
    model: string;
    reasoningLevel: string;
    serviceTier?: string;
  }) => Promise<PickerProState>;
  removeFavorite: (input: {
    providerId: string;
    model: string;
  }) => Promise<PickerProState>;
  onStateChange?: (state: PickerProState) => void;
  onNeedState?: () => void;
  win?: Window;
  doc?: Document;
}

export class PickerProMenu {
  private readonly win: Window;
  private readonly doc: Document;
  private readonly options: PickerProMenuOptions;

  private root: HTMLElement | null = null;
  private drawer: HTMLElement | null = null;
  private provider: PickerProvider | null = null;
  private rows = new Map<HTMLButtonElement, PickerModel>();
  private stars = new Map<HTMLButtonElement, HTMLElement>();
  private decoratedGutters = new Set<HTMLElement>();
  private orderedContainer: HTMLElement | null = null;
  private orderedRows = new Set<HTMLButtonElement>();
  private headerRow: HTMLElement | null = null;
  private recentHeader: HTMLElement | null = null;
  private recentEndRow: HTMLButtonElement | null = null;
  private moreRow: HTMLButtonElement | null = null;
  private nativeKbRow: HTMLButtonElement | null = null;
  private dedicatedKbIndex = -1;

  private tab: HTMLButtonElement | null = null;
  private tabBar: HTMLElement | null = null;
  private list: HTMLElement | null = null;
  private dedicatedSearch: {
    input: HTMLInputElement;
    fallback: HTMLElement | null;
    nativeControls: string | null;
    nativeActiveDescendant: string | null;
  } | null = null;
  private dedicatedMode = false;
  private lastTrigger: HTMLElement | null = null;
  private openSessionDone = false;
  private nativeScrollReset = false;
  private sessionSnapshot: SessionSnapshot | null = null;
  private panelSignature = "";
  private observer: MutationObserver | null = null;
  private frame = 0;
  private started = false;
  private disposed = false;
  private waitTimers = new Set<number>();
  private pendingKeys = new Set<string>();
  private searchTerm = "";

  constructor(options: PickerProMenuOptions) {
    this.options = options;
    this.win = options.win ?? window;
    this.doc = options.doc ?? document;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const ObserverCtor =
      (this.win as unknown as { MutationObserver?: typeof MutationObserver })
        .MutationObserver ?? globalThis.MutationObserver;
    const observer = new ObserverCtor(() => this.schedule());
    // Watch both subtree child changes and dialog/tab state attributes so mobile
    // persistent drawers (which stay mounted with data-state="closed"/inert)
    // re-sync cleanly across repeated open/close cycles.
    observer.observe(this.doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-state",
        "inert",
        "hidden",
        "aria-pressed",
        "aria-expanded",
      ],
    });
    this.observer = observer;
    this.doc.addEventListener("pointerdown", this.handlePointerDown, true);
    this.doc.addEventListener("pointermove", this.handlePointerMove, true);
    this.doc.addEventListener("keydown", this.handleKeyDown, true);
    this.doc.addEventListener("input", this.handleInput, true);
    this.doc.addEventListener("click", this.handleClick, true);
    this.sync();
  }

  dispose(): void {
    if (!this.started) return;
    this.started = false;
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.doc.removeEventListener("pointerdown", this.handlePointerDown, true);
    this.doc.removeEventListener("pointermove", this.handlePointerMove, true);
    this.doc.removeEventListener("keydown", this.handleKeyDown, true);
    this.doc.removeEventListener("input", this.handleInput, true);
    this.doc.removeEventListener("click", this.handleClick, true);
    if (this.frame) {
      if (typeof this.win.cancelAnimationFrame === "function") {
        this.win.cancelAnimationFrame(this.frame);
      } else {
        this.win.clearTimeout(this.frame);
      }
      this.frame = 0;
    }
    for (const timer of this.waitTimers) {
      this.win.clearTimeout(timer);
    }
    this.waitTimers.clear();
    this.restore();
  }

  refresh(): void {
    this.sync();
  }

  private schedule(): void {
    if (this.frame || this.disposed) return;
    const run = () => {
      this.frame = 0;
      this.sync();
    };
    this.frame =
      typeof this.win.requestAnimationFrame === "function"
        ? this.win.requestAnimationFrame(run)
        : this.win.setTimeout(run, 0);
  }

  private withMutedObserver(fn: () => void): void {
    try {
      fn();
    } finally {
      this.observer?.takeRecords();
    }
  }

  /* -------------------------------- sync -------------------------------- */

  private sync(): void {
    if (this.disposed) return;
    const state = this.options.getState();
    if (!state) {
      if (findOpenMenu(this.doc)) {
        this.options.onNeedState?.();
      }
      this.restore();
      return;
    }
    if (!state.config.enabled) {
      this.restore();
      return;
    }
    const { favoritesEnabled, recentFirstEnabled, autoOpenTab } = state.config;
    if (!favoritesEnabled && !recentFirstEnabled) {
      this.restore();
      return;
    }

    const root = findOpenMenu(this.doc);
    if (!root) {
      this.restore();
      return;
    }
    this.options.onNeedState?.();
    if (root !== this.root) {
      this.restore();
      this.root = root;
    }

    const provider =
      resolveActiveProvider(root, state.providers) ??
      (this.dedicatedMode && this.provider
        ? state.providers.find((entry) => entry.id === this.provider?.id) ?? null
        : null);

    if (!provider) {
      this.clearNativeDecorations();
      this.deactivateDedicated();
      this.removeTab();
      this.clearDrawerMark();
      this.provider = null;
      this.rows = new Map();
      return;
    }

    const rows = mainRows(root);
    const mapped = mapRows(provider, rows);
    if (rows.length > 0 && mapped.size === 0) {
      this.clearNativeDecorations();
      this.deactivateDedicated();
      this.removeTab();
      this.clearDrawerMark();
      this.provider = null;
      this.rows = new Map();
      return;
    }

    this.provider = provider;
    this.rows = mapped;
    this.searchTerm = searchInput(root)?.value.trim() ?? "";

    this.withMutedObserver(() => {
      this.markDrawer(root);
      this.ensureTab(root, state);

      if (!this.openSessionDone) {
        this.openSessionDone = true;
        const hasEntries =
          (favoritesEnabled && state.favorites.length > 0) ||
          (recentFirstEnabled && state.recentModels.length > 0);
        if (autoOpenTab && hasEntries && this.composerHasNoModel()) {
          this.activateDedicated(state);
        }
      }

      // BB scrolls the native list to the selected model on open. Start each
      // open session at the top so the first rows are visible instead.
      if (!this.nativeScrollReset) {
        const nativeList = root.querySelector<HTMLElement>(
          `[role="listbox"]:not([${LIST_ATTR}])`,
        );
        if (nativeList) {
          nativeList.scrollTop = 0;
          this.nativeScrollReset = true;
        }
      }

      if (this.dedicatedMode) {
        // Re-assert attributes/classes because React re-renders of PopoverContent
        // can overwrite `root.className` and mount a fresh native listbox underneath.
        root.classList.add(MODE_CLASS);
        root.setAttribute(DEDICATED_ATTR, "true");
        this.markMoreTrigger(root);
        this.setTabActive(true);
        this.list = this.ensureList(root);
        this.syncDedicatedSearch(root, this.list);
        this.renderDedicatedList(state);
        return;
      }

      if (favoritesEnabled) {
        this.renderStars(state);
      } else {
        this.clearStars();
      }
      if (recentFirstEnabled && !this.searchTerm) {
        this.renderRecentOrder(root, state);
      } else {
        this.clearRecentOrder();
      }
    });
  }

  private clearNativeDecorations(): void {
    this.clearStars();
    this.clearRecentOrder();
  }

  private markDrawer(root: HTMLElement): void {
    const drawer = root.closest<HTMLElement>("[data-persistent-drawer-content]");
    if (this.drawer && this.drawer !== drawer) {
      this.drawer.removeAttribute(DRAWER_ATTR);
    }
    this.drawer = drawer;
    this.drawer?.setAttribute(DRAWER_ATTR, "true");
  }

  private clearDrawerMark(): void {
    this.drawer?.removeAttribute(DRAWER_ATTR);
    this.drawer = null;
  }

  private restore(): void {
    this.withMutedObserver(() => {
      this.clearNativeDecorations();
      this.removeTab();
      this.deactivateDedicated();
      this.clearDrawerMark();
    });
    this.rows = new Map();
    this.provider = null;
    this.root = null;
    this.openSessionDone = false;
    this.nativeScrollReset = false;
    this.sessionSnapshot = null;
    this.lastTrigger = null;
    this.searchTerm = "";
    this.nativeKbRow = null;
    this.dedicatedKbIndex = -1;
  }

  private ensureSessionSnapshot(state: PickerProState): SessionSnapshot {
    const configSignature = [
      state.config.favoritesEnabled ? "F1" : "F0",
      state.config.recentFirstEnabled ? "R1" : "R0",
      state.config.maxPinnedRecent,
    ].join(":");
    if (
      !this.sessionSnapshot ||
      this.sessionSnapshot.configSignature !== configSignature
    ) {
      this.sessionSnapshot = {
        configSignature,
        nativeRecentByProvider: new Map(),
        dedicatedEntries: null,
      };
      this.panelSignature = "";
    }
    return this.sessionSnapshot;
  }

  /* ------------------------------ events -------------------------------- */

  private handlePointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (this.root?.contains(target)) return;
    const trigger = target.closest<HTMLElement>('button,[role="button"]');
    if (trigger) this.lastTrigger = trigger;
  };

  private handlePointerMove = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element) || !this.root?.contains(target)) return;
    if (this.nativeKbRow) {
      this.nativeKbRow.removeAttribute(KB_ACTIVE_ATTR);
      this.nativeKbRow = null;
    }
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" || event.key === " ") {
      const active = this.doc.activeElement;
      if (active instanceof HTMLElement && !this.root?.contains(active)) {
        const trigger = active.closest<HTMLElement>('button,[role="button"]');
        if (trigger) this.lastTrigger = trigger;
      }
    }

    if (!this.root) return;
    const target = event.target;
    if (!(target instanceof Element) || !this.root.contains(target)) return;

    const state = this.options.getState();
    if (!state?.config.enabled) return;

    // Never hijack keystrokes (especially Enter) while an IME composition is active.
    if (event.isComposing || event.keyCode === 229) return;

    // Do not intercept keys inside Reasoning subview or open More models submenu.
    if (this.isReasoningSubviewOpen() || this.isMoreSubmenuOpen()) return;

    if (this.dedicatedMode && this.list) {
      if (target === this.dedicatedSearch?.input) {
        this.handleDedicatedKeyDown(event);
      }
      return;
    }

    if (
      state.config.recentFirstEnabled &&
      !this.searchTerm &&
      this.orderedRows.size > 0
    ) {
      this.handleNativeOrderedKeyDown(event);
    }
  };

  private handleDedicatedKeyDown(event: KeyboardEvent): void {
    if (!this.list || event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter") return;
    // Even with no matches, do not let BB's hidden native list handle these keys.
    event.preventDefault();
    event.stopPropagation();
    const items = Array.from(
      this.list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`),
    );
    if (items.length === 0) return;

    if (key === "Enter") {
      (items[this.dedicatedKbIndex] ?? items[0])?.click();
      return;
    }
    this.dedicatedKbIndex = key === "ArrowDown"
      ? (this.dedicatedKbIndex + 1) % items.length
      : this.dedicatedKbIndex <= 0 ? items.length - 1 : this.dedicatedKbIndex - 1;
    this.syncDedicatedKbHighlight(items);
  }

  private syncDedicatedKbHighlight(items: readonly HTMLButtonElement[]): void {
    items.forEach((item, index) => {
      if (index === this.dedicatedKbIndex) {
        item.setAttribute(KB_ACTIVE_ATTR, "true");
        this.dedicatedSearch?.input.setAttribute("aria-activedescendant", item.id);
        item.scrollIntoView?.({ block: "nearest" });
      } else {
        item.removeAttribute(KB_ACTIVE_ATTR);
      }
    });
  }

  private handleNativeOrderedKeyDown(event: KeyboardEvent): void {
    if (!this.orderedContainer) return;
    const buttons = this.visuallyOrderedNativeButtons();
    if (buttons.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const currentIdx = this.nativeKbRow
        ? buttons.indexOf(this.nativeKbRow)
        : -1;
      const nextIdx =
        event.key === "ArrowDown"
          ? currentIdx >= buttons.length - 1
            ? 0
            : currentIdx + 1
          : currentIdx <= 0
            ? buttons.length - 1
            : currentIdx - 1;
      const next = buttons[nextIdx];
      if (!next) return;
      for (const btn of buttons) {
        btn.removeAttribute("data-last-hovered");
      }
      this.nativeKbRow?.removeAttribute(KB_ACTIVE_ATTR);
      this.nativeKbRow = next;
      next.setAttribute(KB_ACTIVE_ATTR, "true");
      next.scrollIntoView?.({ block: "nearest" });
      return;
    }

    if (
      event.key === "Enter" &&
      this.nativeKbRow &&
      buttons.includes(this.nativeKbRow) &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.nativeKbRow.click();
    }
  }

  private visuallyOrderedNativeButtons(): HTMLButtonElement[] {
    if (!this.orderedContainer) return [];
    const buttons = Array.from(
      this.orderedContainer.querySelectorAll<HTMLButtonElement>(":scope > button"),
    ).filter((btn) => !btn.disabled);

    const indexed = buttons.map((btn, domIndex) => {
      const orderAttr = btn.hasAttribute(MORE_ROW_ATTR)
        ? 1000
        : btn.style.order
          ? Number.parseInt(btn.style.order, 10) || 0
          : 0;
      return { btn, orderAttr, domIndex };
    });
    indexed.sort((a, b) => a.orderAttr - b.orderAttr || a.domIndex - b.domIndex);
    return indexed.map((item) => item.btn);
  }

  private isReasoningSubviewOpen(): boolean {
    if (!this.root) return false;
    const body = this.root.querySelector<HTMLElement>(".model-picker-body");
    return body?.hasAttribute("hidden") ?? false;
  }

  private isMoreSubmenuOpen(): boolean {
    if (!this.root) return false;
    return (
      this.root.querySelector(
        'button[aria-haspopup="menu"][aria-expanded="true"]',
      ) !== null
    );
  }

  private handleClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element) || !this.root) return;

    const tab = target.closest<HTMLButtonElement>(TAB_SELECTOR);
    if (tab && tab !== this.tab) {
      this.deactivateDedicated();
      this.schedule();
    }
  };

  private handleInput = (event: Event): void => {
    if (!this.root) return;
    const input = this.dedicatedMode
      ? this.dedicatedSearch?.input
      : searchInput(this.root);
    if (!input || event.target !== input) return;
    if (this.dedicatedSearch) this.dedicatedSearch.nativeActiveDescendant = null;
    const nextSearch = input.value.trim();
    if (nextSearch === this.searchTerm) return;
    this.searchTerm = nextSearch;
    const state = this.options.getState();
    if (!state) return;
    if (this.dedicatedMode) {
      this.withMutedObserver(() => {
        this.renderDedicatedList(state);
        if (this.list) this.list.scrollTop = 0;
      });
    } else if (state.config.recentFirstEnabled) {
      this.withMutedObserver(() => {
        if (this.searchTerm) {
          this.clearRecentOrder();
        } else if (this.root) {
          this.renderRecentOrder(this.root, state);
        }
      });
    }
  };

  /* ------------------------------ bridge -------------------------------- */

  private bridge(): ComposerBridge | null {
    const candidates: HTMLElement[] = [];
    if (this.lastTrigger?.isConnected) candidates.push(this.lastTrigger);
    if (this.doc.activeElement instanceof HTMLElement) {
      candidates.push(this.doc.activeElement);
    }
    for (const trigger of this.doc.querySelectorAll<HTMLElement>(
      'button[aria-expanded="true"][aria-haspopup="dialog"]',
    )) {
      if (!this.root?.contains(trigger)) candidates.push(trigger);
    }
    for (const candidate of candidates) {
      const bridge = this.bridgeFrom(candidate);
      if (bridge) return bridge;
    }
    return getFallbackComposerBridge();
  }

  private bridgeFrom(node: HTMLElement | null): ComposerBridge | null {
    let current: HTMLElement | null = node;
    let depth = 0;
    while (current && depth < 14) {
      const host = current.querySelector<BridgeHostNode>(`[${BRIDGE_ATTR}]`);
      if (host?.__bbModelPickerPro) return host.__bbModelPickerPro;
      current = current.parentElement;
      depth += 1;
    }
    return null;
  }

  private selection(): ComposerSelectionSnapshot | null {
    try {
      return this.bridge()?.getSelection() ?? null;
    } catch {
      return null;
    }
  }

  private composerHasNoModel(): boolean {
    const selection = this.selection();
    return selection !== null && !selection.model;
  }

  /* ------------------------------- stars -------------------------------- */

  private renderStars(state: PickerProState): void {
    const provider = this.provider;
    if (!provider) return;
    const favoriteKeys = new Set(state.favorites.map(modelComboKey));
    const seen = new Set<HTMLButtonElement>();
    const seenGutters = new Set<HTMLElement>();

    for (const [row, model] of this.rows) {
      seen.add(row);
      const gutter =
        Array.from(row.querySelectorAll<HTMLElement>("span")).find(
          (span) => span !== row && span.className.includes("shrink-0"),
        ) ?? null;
      if (gutter) {
        seenGutters.add(gutter);
        gutter.setAttribute(GUTTER_ATTR, "true");
        const hasMeta = Array.from(gutter.children).some(
          (child) =>
            child instanceof HTMLElement &&
            !child.hasAttribute(STAR_ATTR) &&
            !child.matches("svg, [data-icon-root], [data-icon]") &&
            (child.textContent?.trim().length ?? 0) > 0,
        );
        if (hasMeta) gutter.setAttribute(HAS_META_ATTR, "true");
        else gutter.removeAttribute(HAS_META_ATTR);
        this.decoratedGutters.add(gutter);
      }

      let star = this.stars.get(row);
      if (!star || !star.isConnected) {
        star = this.createStar(provider, model);
        (gutter ?? row).append(star);
        this.stars.set(row, star);
      }
      const active = favoriteKeys.has(
        modelComboKey({ providerId: provider.id, model: model.id }),
      );
      star.dataset.mppActive = String(active);
      if (star.dataset.mppFilled !== String(active)) {
        star.innerHTML = active ? FILLED_STAR_SVG : STAR_SVG;
        star.dataset.mppFilled = String(active);
      }
      const label = active
        ? `Remove ${model.displayName} from favorites`
        : `Add ${model.displayName} to favorites`;
      star.setAttribute("aria-label", label);
      star.title = label;
    }

    for (const [row, star] of this.stars) {
      if (!seen.has(row) || !row.isConnected) {
        star.remove();
        this.stars.delete(row);
      }
    }

    for (const gutter of this.decoratedGutters) {
      if (!seenGutters.has(gutter) || !gutter.isConnected) {
        gutter.removeAttribute(GUTTER_ATTR);
        gutter.removeAttribute(HAS_META_ATTR);
        this.decoratedGutters.delete(gutter);
      }
    }
  }

  private createStar(
    provider: PickerProvider,
    model: PickerModel,
  ): HTMLElement {
    const star = this.doc.createElement("span");
    star.className = "bb-mpp-star";
    star.setAttribute(STAR_ATTR, "");
    star.setAttribute("role", "button");
    // Keep star out of Tab order so nested icons inside model rows do not
    // double Tab stops between Search and Reasoning.
    star.setAttribute("tabindex", "-1");
    star.innerHTML = STAR_SVG;
    star.dataset.mppFilled = "false";
    const stop = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    star.addEventListener("mousedown", stop);
    star.addEventListener("pointerdown", stop);
    star.addEventListener("click", (event) => {
      stop(event);
      void this.toggleFavorite(provider.id, model);
    });
    return star;
  }

  private clearStars(): void {
    for (const star of this.stars.values()) star.remove();
    this.stars.clear();
    for (const gutter of this.decoratedGutters) {
      gutter.removeAttribute(GUTTER_ATTR);
      gutter.removeAttribute(HAS_META_ATTR);
    }
    this.decoratedGutters.clear();
  }

  /* --------------------------- recent ordering -------------------------- */

  private renderRecentOrder(root: HTMLElement, state: PickerProState): void {
    const provider = this.provider;
    if (!provider) {
      this.clearRecentOrder();
      return;
    }

    // Freeze MRU promotion order for the lifetime of this open popover/drawer
    // so clicking a row or receiving background thread events never jumps rows
    // out from under the pointer.
    const snapshot = this.ensureSessionSnapshot(state);
    let pinnedModelIds = snapshot.nativeRecentByProvider.get(provider.id);
    if (!pinnedModelIds) {
      pinnedModelIds = state.recentModels
        .filter((item) => item.providerId === provider.id)
        .slice(0, state.config.maxPinnedRecent)
        .map((item) => item.model);
      snapshot.nativeRecentByProvider.set(provider.id, pinnedModelIds);
    }

    const rankMap = new Map<string, number>();
    pinnedModelIds.forEach((modelId, index) => {
      rankMap.set(modelId, index);
    });

    const listbox = root.querySelector<HTMLElement>(
      `[role="listbox"]:not([${LIST_ATTR}])`,
    );
    if (!listbox || rankMap.size === 0) {
      this.clearRecentOrder();
      return;
    }

    const selection = this.selection();
    const selectedModel = selection?.providerId === provider.id ? selection.model : undefined;
    const nextOrdered = new Set<HTMLButtonElement>();
    let currentRow: HTMLButtonElement | null = null;
    let lastPinnedRow: HTMLButtonElement | null = null;
    let lastPinnedRank = -1;
    let hasUnpinnedRow = false;

    for (const [row, model] of this.rows) {
      const rank = rankMap.get(model.id);
      if (row.parentElement === listbox && model.id === selectedModel) {
        currentRow = row;
        row.removeAttribute(RECENT_RANK_ATTR);
        row.removeAttribute(RECENT_END_ATTR);
      } else if (rank !== undefined && row.parentElement === listbox) {
        nextOrdered.add(row);
        row.setAttribute(RECENT_RANK_ATTR, String(rank));
        row.style.order = String(-500 + rank);
        if (rank > lastPinnedRank) {
          lastPinnedRank = rank;
          lastPinnedRow = row;
        }
      } else {
        if (row.parentElement === listbox) hasUnpinnedRow = true;
        row.removeAttribute(RECENT_RANK_ATTR);
        row.removeAttribute(RECENT_END_ATTR);
        if (row.style.order) row.style.order = "";
      }
    }

    if (nextOrdered.size === 0) {
      if (currentRow?.style.order) currentRow.style.order = "";
      this.clearRecentOrder();
      return;
    }

    if (currentRow) {
      // Move the native row once; don't also render it as Recent.
      currentRow.style.order = "-700";
      nextOrdered.add(currentRow);
    }

    if (this.orderedContainer && this.orderedContainer !== listbox) {
      this.orderedContainer.removeAttribute(ORDER_ATTR);
    }
    this.orderedContainer = listbox;
    listbox.setAttribute(ORDER_ATTR, "");

    const firstHeader =
      listbox.firstElementChild instanceof HTMLElement &&
      listbox.firstElementChild.tagName !== "BUTTON" &&
      !listbox.firstElementChild.hasAttribute(RECENT_HEADER_ATTR)
        ? listbox.firstElementChild
        : null;
    if (this.headerRow && this.headerRow !== firstHeader) {
      this.headerRow.removeAttribute(HEADER_ROW_ATTR);
    }
    this.headerRow = firstHeader;
    this.headerRow?.setAttribute(HEADER_ROW_ATTR, hasUnpinnedRow ? "below-recent" : "top");
    if (hasUnpinnedRow || (currentRow && selectedModel && !rankMap.has(selectedModel))) {
      this.ensureRecentHeader(listbox);
    } else {
      this.removeRecentHeader();
    }

    const more = Array.from(
      listbox.querySelectorAll<HTMLButtonElement>(
        ':scope > button[aria-haspopup="menu"], :scope > button[aria-expanded]',
      ),
    ).find((btn) => !this.rows.has(btn));
    if (this.moreRow && this.moreRow !== more) {
      this.moreRow.removeAttribute(MORE_ROW_ATTR);
    }
    this.moreRow = more ?? null;
    this.moreRow?.setAttribute(MORE_ROW_ATTR, "");

    const nextRecentEnd = hasUnpinnedRow ? lastPinnedRow : null;
    if (this.recentEndRow && this.recentEndRow !== nextRecentEnd) {
      this.recentEndRow.removeAttribute(RECENT_END_ATTR);
    }
    this.recentEndRow = nextRecentEnd;
    this.recentEndRow?.setAttribute(RECENT_END_ATTR, "true");

    for (const oldRow of this.orderedRows) {
      if (!nextOrdered.has(oldRow)) {
        oldRow.removeAttribute(RECENT_RANK_ATTR);
        oldRow.removeAttribute(RECENT_END_ATTR);
        if (oldRow.style.order) oldRow.style.order = "";
      }
    }
    this.orderedRows = nextOrdered;
  }

  private ensureRecentHeader(listbox: HTMLElement): void {
    if (
      this.recentHeader?.isConnected &&
      this.recentHeader.parentElement === listbox
    ) {
      return;
    }
    this.removeRecentHeader();
    const header = this.doc.createElement("div");
    header.className = "bb-mpp-recent-header";
    header.setAttribute(RECENT_HEADER_ATTR, "true");
    header.textContent = "Recent";
    // Append at the end of listbox and position at the top via CSS `order: -600`
    // so React-owned children keep their exact DOM order and firstElementChild.
    listbox.append(header);
    this.recentHeader = header;
  }

  private removeRecentHeader(): void {
    this.recentHeader?.remove();
    this.recentHeader = null;
  }

  private clearRecentOrder(): void {
    this.orderedContainer?.removeAttribute(ORDER_ATTR);
    this.orderedContainer = null;
    this.headerRow?.removeAttribute(HEADER_ROW_ATTR);
    this.headerRow = null;
    this.removeRecentHeader();
    this.recentEndRow?.removeAttribute(RECENT_END_ATTR);
    this.recentEndRow = null;
    this.moreRow?.removeAttribute(MORE_ROW_ATTR);
    this.moreRow = null;
    for (const row of this.orderedRows) {
      row.removeAttribute(RECENT_RANK_ATTR);
      row.removeAttribute(RECENT_END_ATTR);
      if (row.style.order) row.style.order = "";
    }
    this.orderedRows.clear();
    this.nativeKbRow?.removeAttribute(KB_ACTIVE_ATTR);
    this.nativeKbRow = null;
  }

  /* --------------------------------- tab -------------------------------- */

  private ensureTab(root: HTMLElement, state: PickerProState): void {
    const title = dedicatedTabTitle(state);
    if (this.tab?.isConnected) {
      if (this.tab.title !== title) {
        this.tab.title = title;
        this.tab.setAttribute("aria-label", title);
      }
      const iconBox = this.tab.querySelector<HTMLElement>(".bb-mpp-tab-icon");
      const wantSvg = state.config.favoritesEnabled ? FILLED_STAR_SVG : CLOCK_SVG;
      if (iconBox && iconBox.dataset.mppKind !== wantSvg) {
        iconBox.innerHTML = wantSvg;
        iconBox.dataset.mppKind = wantSvg;
      }
      return;
    }

    const tabs = providerTabs(root);
    const template = tabs[0];
    const bar = template?.parentElement ?? this.createTabBar(root);
    const tab = this.doc.createElement("button");
    tab.type = "button";
    tab.setAttribute(TAB_ATTR, "");
    tab.setAttribute("aria-pressed", "false");
    tab.title = title;
    tab.setAttribute("aria-label", title);

    const iconTemplate = tabs
      .map((candidate) => candidate.firstElementChild)
      .find(holdsProviderIcon);
    const glyph =
      iconTemplate && !iconTemplate.matches("svg, img, [data-provider-logo]")
        ? (iconTemplate.cloneNode(false) as HTMLElement)
        : this.doc.createElement("span");
    glyph.classList.add("bb-mpp-tab-icon");
    glyph.removeAttribute("style");
    const wantSvg = state.config.favoritesEnabled ? FILLED_STAR_SVG : CLOCK_SVG;
    glyph.innerHTML = wantSvg;
    glyph.dataset.mppKind = wantSvg;
    tab.append(glyph);

    const templateClass = template?.className ?? TAB_CLASS;
    tab.className = `${templateClass
      .replace(/\bborder-foreground\b/g, "")
      .replace(/\btext-foreground\b/g, "")
      .replace(/\s+/g, " ")
      .trim()} border-transparent text-muted-foreground bb-mpp-tab`;

    tab.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    tab.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const latest = this.options.getState();
      if (!latest) return;
      this.withMutedObserver(() => {
        if (this.dedicatedMode) this.deactivateDedicated();
        else this.activateDedicated(latest);
      });
    });

    bar.prepend(tab);
    this.tab = tab;
    this.tabBar = bar;
  }

  private createTabBar(root: HTMLElement): HTMLElement {
    const existing = root.querySelector<HTMLElement>(`[${TAB_BAR_ATTR}]`);
    if (existing) return existing;
    const bar = this.doc.createElement("div");
    bar.className = TAB_BAR_CLASS;
    bar.setAttribute(TAB_BAR_ATTR, "");
    const search = searchInput(root);
    root.insertBefore(
      bar,
      (search && this.rootChild(root, search)) ?? root.firstChild,
    );
    return bar;
  }

  private removeTab(): void {
    this.tab?.remove();
    this.tab = null;
    const bar = this.tabBar;
    this.tabBar = null;
    if (!bar) return;
    bar.querySelector(`[${TAB_ATTR}]`)?.remove();
    if (
      bar.hasAttribute(TAB_BAR_ATTR) &&
      bar.querySelectorAll("button").length === 0
    ) {
      bar.remove();
    }
  }

  private activateDedicated(state: PickerProState): void {
    if (!this.root || this.dedicatedMode) return;
    const root = this.root;
    this.dedicatedMode = true;
    this.dedicatedKbIndex = -1;
    root.classList.add(MODE_CLASS);
    root.setAttribute(DEDICATED_ATTR, "true");
    this.markMoreTrigger(root);
    this.list = this.ensureList(root);
    this.syncDedicatedSearch(root, this.list);
    this.renderDedicatedList(state);
    if (this.list) this.list.scrollTop = 0;
    this.setTabActive(true);
  }

  private deactivateDedicated(): void {
    this.dedicatedMode = false;
    this.dedicatedKbIndex = -1;
    this.root?.classList.remove(MODE_CLASS);
    this.root?.removeAttribute(DEDICATED_ATTR);
    this.clearDedicatedSearch();
    this.list?.remove();
    this.list = null;
    this.panelSignature = "";
    this.unmarkMoreTrigger();
    this.setTabActive(false);
  }

  private setTabActive(active: boolean): void {
    if (!this.tab) return;
    // Never mutate React-owned native tab classes (`border-foreground` /
    // `text-foreground`). While dedicated mode is active, picker.css hides
    // native tab underlines declaratively via `[data-mpp-dedicated="true"]`,
    // so exiting or tearing down can never restore a stale `this.provider`
    // underline over React's newly selected tab.
    this.tab.classList.toggle("border-foreground", active);
    this.tab.classList.toggle("text-foreground", active);
    this.tab.classList.toggle("border-transparent", !active);
    this.tab.classList.toggle("text-muted-foreground", !active);
    this.tab.setAttribute("aria-pressed", String(active));
    if (active) {
      this.tab.dataset.mppActive = "true";
    } else {
      delete this.tab.dataset.mppActive;
    }
  }

  private markMoreTrigger(root: HTMLElement): void {
    const triggers = Array.from(
      root.querySelectorAll<HTMLButtonElement>(
        'button[aria-haspopup="menu"], button[aria-expanded]',
      ),
    ).filter((button) => {
      if (button.hasAttribute(STAR_ATTR) || this.rows.has(button)) return false;
      const text = button.textContent?.trim() ?? "";
      return text === "More models" || text === "Fewer models";
    });
    for (const trigger of triggers) {
      trigger.setAttribute(MORE_TRIGGER_ATTR, "");
    }
  }

  private unmarkMoreTrigger(): void {
    if (!this.root) return;
    for (const node of this.root.querySelectorAll(`[${MORE_TRIGGER_ATTR}]`)) {
      node.removeAttribute(MORE_TRIGGER_ATTR);
    }
  }

  private syncDedicatedSearch(root: HTMLElement, list: HTMLElement): void {
    if (this.isReasoningSubviewOpen()) {
      this.clearDedicatedSearch();
      return;
    }
    const native = searchInput(root);
    const existing = this.dedicatedSearch;
    if (!existing || (native ? existing.input !== native : !existing.fallback?.isConnected)) {
      this.clearDedicatedSearch();
      if (native) {
        this.dedicatedSearch = {
          input: native,
          fallback: null,
          nativeControls: native.getAttribute("aria-controls"),
          nativeActiveDescendant: native.getAttribute("aria-activedescendant"),
        };
      } else {
        // BB can omit the provider search field for short catalogs on desktop.
        const fallback = this.doc.createElement("div");
        fallback.className = "shrink-0 border-b border-border px-1.5 py-1";
        const input = this.doc.createElement("input");
        input.className = "h-7 w-full rounded-sm bg-transparent px-2 text-xs text-foreground placeholder:text-subtle-foreground";
        input.setAttribute("data-mpp-search", "");
        input.setAttribute("role", "combobox");
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-autocomplete", "list");
        input.placeholder = "Search models";
        input.setAttribute("aria-label", input.placeholder);
        input.autocomplete = "off";
        fallback.append(input);
        root.insertBefore(fallback, this.rootChild(root, list));
        this.dedicatedSearch = {
          input,
          fallback,
          nativeControls: null,
          nativeActiveDescendant: null,
        };
      }
    }
    const search = this.dedicatedSearch;
    if (!search) return;
    search.input.setAttribute("aria-controls", list.id);
    const active = list.querySelector<HTMLElement>(`[${KB_ACTIVE_ATTR}]`);
    if (active) search.input.setAttribute("aria-activedescendant", active.id);
    else search.input.removeAttribute("aria-activedescendant");
    this.searchTerm = search.input.value.trim();
  }

  private clearDedicatedSearch(): void {
    const search = this.dedicatedSearch;
    if (!search) return;
    this.dedicatedSearch = null;
    if (search.fallback) {
      search.fallback.remove();
      return;
    }
    if (search.nativeControls !== null) {
      search.input.setAttribute("aria-controls", search.nativeControls);
    } else {
      search.input.removeAttribute("aria-controls");
    }
    if (search.nativeActiveDescendant) {
      search.input.setAttribute("aria-activedescendant", search.nativeActiveDescendant);
    } else {
      search.input.removeAttribute("aria-activedescendant");
    }
  }

  /* --------------------------- dedicated list --------------------------- */

  private ensureList(root: HTMLElement): HTMLElement {
    const current = this.list;
    const list =
      current?.isConnected && root.contains(current)
        ? current
        : root.querySelector<HTMLElement>(`[${LIST_ATTR}]`) ?? this.createList();
    if (!current || list !== current) this.panelSignature = "";
    this.placeList(root, list);
    return list;
  }

  private createList(): HTMLElement {
    const list = this.doc.createElement("div");
    list.className =
      "bb-mpp-list min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-1 pt-0";
    list.id = DEDICATED_LIST_ID;
    list.setAttribute(LIST_ATTR, "");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Favorites & Recent models");
    return list;
  }

  private placeList(root: HTMLElement, list: HTMLElement): void {
    const listbox = root.querySelector<HTMLElement>(
      `[role="listbox"]:not([${LIST_ATTR}])`,
    );
    if (listbox?.parentElement) {
      if (listbox.previousElementSibling !== list) {
        listbox.parentElement.insertBefore(list, listbox);
      }
      return;
    }
    const column = this.modelColumn(root);
    if (column) {
      if (column.firstElementChild !== list) {
        column.insertBefore(list, column.firstElementChild);
      }
      return;
    }
    const anchor = this.headerAnchor(root);
    if (anchor?.parentElement && anchor.nextElementSibling !== list) {
      anchor.parentElement.insertBefore(list, anchor.nextSibling);
      return;
    }
    if (list.parentElement !== root) root.append(list);
  }

  private modelColumn(root: HTMLElement): HTMLElement | null {
    for (const child of Array.from(root.children)) {
      if (!(child instanceof HTMLElement) || child.hasAttribute(LIST_ATTR)) {
        continue;
      }
      const className = typeof child.className === "string" ? child.className : "";
      if (!className.includes("flex-col")) continue;
      if (className.includes("flex-1") || className.includes("min-h-0")) {
        return child;
      }
    }
    return null;
  }

  private headerAnchor(root: HTMLElement): HTMLElement | null {
    let anchor: HTMLElement | null = null;
    const order = Array.from(root.children);
    const input = searchInput(root);
    const tabs = providerTabs(root)[0];
    for (const node of [input, tabs, this.dedicatedSearch?.fallback]) {
      const child = this.rootChild(root, node ?? null);
      if (!child) continue;
      if (!anchor || order.indexOf(child) > order.indexOf(anchor)) {
        anchor = child;
      }
    }
    return anchor;
  }

  private rootChild(root: HTMLElement, node: Element | null): HTMLElement | null {
    let current: HTMLElement | null = node instanceof HTMLElement ? node : null;
    while (current && current.parentElement && current.parentElement !== root) {
      current = current.parentElement;
    }
    return current?.parentElement === root ? current : null;
  }

  private matchesFilter(
    entry: { providerId: string; model: string; reasoningLevel: string },
    state: PickerProState,
    filter: string,
  ): boolean {
    if (!filter) return true;
    const provider = state.providers.find((p) => p.id === entry.providerId);
    const model = this.modelFor(provider, entry.model);
    return [
      provider?.displayName,
      entry.providerId,
      model?.displayName,
      entry.model,
      model?.routeProviderLabel,
      model?.routeProviderId,
      formatReasoningLabel(entry.reasoningLevel, model),
    ].some((part) => part && normalizeLabelKey(part).includes(filter));
  }

  private captureDedicatedEntries(
    state: PickerProState,
  ): DedicatedSnapshotEntry[] {
    const { favoritesEnabled, recentFirstEnabled } = state.config;
    const enabledProviderIds = new Set(state.providers.map((p) => p.id));
    const favoriteKeys = new Set(state.favorites.map(modelComboKey));
    const entries: DedicatedSnapshotEntry[] = [];

    if (favoritesEnabled) {
      // Keep Favorites in stable addedAt order (oldest pinned first, newest appended)
      // so muscle memory stays intact regardless of active selection or recent turns.
      const orderedFavs = [...state.favorites].sort(
        (a, b) =>
          a.addedAt - b.addedAt ||
          a.providerId.localeCompare(b.providerId) ||
          a.model.localeCompare(b.model),
      );
      for (const fav of orderedFavs) {
        entries.push({
          key: modelComboKey(fav),
          providerId: fav.providerId,
          model: fav.model,
          reasoningLevel: fav.reasoningLevel,
          ...(fav.serviceTier ? { serviceTier: fav.serviceTier } : {}),
          section: "favorite",
        });
      }
    }

    if (recentFirstEnabled) {
      for (const recent of state.recentModels) {
        if (!enabledProviderIds.has(recent.providerId)) continue;
        const key = modelComboKey(recent);
        if (favoritesEnabled && favoriteKeys.has(key)) continue;
        entries.push({
          key,
          providerId: recent.providerId,
          model: recent.model,
          reasoningLevel: recent.reasoningLevel,
          ...(recent.serviceTier ? { serviceTier: recent.serviceTier } : {}),
          section: "recent",
        });
      }
    }

    return entries;
  }

  private renderDedicatedList(state: PickerProState): void {
    if (!this.list || !this.root) return;
    const filter = normalizeLabelKey(this.searchTerm);
    const selection = this.selection();
    const current: DedicatedEntry | null = selection?.providerId && selection.model
      ? {
          providerId: selection.providerId,
          model: selection.model,
          reasoningLevel: selection.reasoningLevel ?? "",
          serviceTier: selection.serviceTier,
          key: modelComboKey({ providerId: selection.providerId, model: selection.model }),
        }
      : null;
    const selectedKey = current?.key ?? "";

    const { favoritesEnabled, recentFirstEnabled } = state.config;
    const favoriteKeys = new Set(state.favorites.map(modelComboKey));
    const snapshot = this.ensureSessionSnapshot(state);
    if (!snapshot.dedicatedEntries) {
      snapshot.dedicatedEntries = this.captureDedicatedEntries(state);
    }

    const visibleFavs: DedicatedEntry[] = [];
    const visibleRecents: DedicatedEntry[] = [];
    for (const entry of snapshot.dedicatedEntries) {
      if (entry.section === "recent" && entry.key === selectedKey) continue;
      if (!this.matchesFilter(entry, state, filter)) continue;
      (entry.section === "favorite" ? visibleFavs : visibleRecents).push(entry);
    }
    // A selected favorite is already above Recent and retains its saved settings.
    const visibleCurrent = recentFirstEnabled && current &&
      !visibleFavs.some((entry) => entry.key === selectedKey) &&
      this.matchesFilter(current, state, filter)
      ? current
      : null;

    // Leave star state and the order of the session's saved rows untouched.
    // Rebuild only when a filter or the live Current row changes the panel.
    const structureSignature = JSON.stringify([
      favoritesEnabled,
      recentFirstEnabled,
      visibleFavs,
      visibleCurrent,
      visibleRecents,
      filter,
    ]);

    if (structureSignature === this.panelSignature) {
      this.patchDedicatedRowStates(favoriteKeys, selectedKey);
      return;
    }
    this.panelSignature = structureSignature;

    const children: HTMLElement[] = [];
    const appendRow = (entry: DedicatedEntry) => {
      const row = this.buildDedicatedRow({
        entry,
        state,
        isStarred: favoriteKeys.has(entry.key),
        isSelected: entry.key === selectedKey,
        showStarButton: favoritesEnabled,
      });
      row.id = `${DEDICATED_LIST_ID}-option-${children.length}`;
      children.push(row);
    };

    if (visibleFavs.length > 0) {
      if (recentFirstEnabled) children.push(this.sectionHeader("Favorites"));
      visibleFavs.forEach(appendRow);
    }
    if (visibleCurrent) {
      children.push(this.sectionHeader("Current model"));
      appendRow(visibleCurrent);
    }
    if (visibleRecents.length > 0) {
      children.push(this.sectionHeader("Recent"));
      visibleRecents.forEach(appendRow);
    }
    if (children.length === 0) {
      children.push(this.emptyBox(
        filter
          ? (recentFirstEnabled ? "No models match this search." : "No favorites match this search.")
          : (recentFirstEnabled
              ? "No models used or starred yet. Send a message or star a model to start."
              : "No favorites yet. Star a model in a provider tab."),
      ));
    }

    this.dedicatedKbIndex = -1;
    this.dedicatedSearch?.input.removeAttribute("aria-activedescendant");
    this.list.replaceChildren(...children);
  }

  private patchDedicatedRowStates(
    favoriteKeys: ReadonlySet<string>,
    selectedKey: string,
  ): void {
    if (!this.list) return;
    const rows = this.list.querySelectorAll<HTMLButtonElement>(
      `button[${ROW_ATTR}]`,
    );
    for (const row of rows) {
      const providerId = row.dataset.providerId ?? "";
      const modelId = row.dataset.model ?? "";
      const key = modelComboKey({ providerId, model: modelId });
      const isSelected = key === selectedKey;
      row.setAttribute("aria-selected", String(isSelected));
      if (isSelected) row.dataset.mppSelected = "true";
      else delete row.dataset.mppSelected;

      const check = row.querySelector<HTMLElement>(".bb-mpp-check");
      if (check) check.dataset.mppChecked = String(isSelected);

      const star = row.querySelector<HTMLElement>(`[${STAR_ATTR}]`);
      if (star) {
        const isStarred = favoriteKeys.has(key);
        star.dataset.mppActive = String(isStarred);
        if (star.dataset.mppFilled !== String(isStarred)) {
          star.innerHTML = isStarred ? FILLED_STAR_SVG : STAR_SVG;
          star.dataset.mppFilled = String(isStarred);
        }
        const fullName = star.dataset.mppModelName ?? modelId;
        const label = isStarred
          ? `Remove ${fullName} from favorites`
          : `Add ${fullName} to favorites`;
        star.setAttribute("aria-label", label);
        star.title = label;
      }
    }
  }

  private sectionHeader(title: string): HTMLElement {
    const header = this.doc.createElement("div");
    header.className =
      "bb-mpp-section-title sticky top-0 z-10 bg-background px-2 text-xs font-medium text-muted-foreground pb-[0.3125rem] pt-2 max-md:pointer-coarse:pb-1.5";
    header.textContent = title;
    return header;
  }

  private emptyBox(text: string): HTMLElement {
    const empty = this.doc.createElement("div");
    empty.className = "bb-mpp-empty";
    empty.textContent = text;
    return empty;
  }

  private buildDedicatedRow({
    entry,
    state,
    isStarred,
    isSelected,
    showStarButton,
  }: {
    entry: Pick<
      FavoriteModel | RecentModel,
      "providerId" | "model" | "reasoningLevel" | "serviceTier"
    >;
    state: PickerProState;
    isStarred: boolean;
    isSelected: boolean;
    showStarButton: boolean;
  }): HTMLElement {
    const provider = state.providers.find((p) => p.id === entry.providerId);
    const model = this.modelFor(provider, entry.model);
    const row = this.doc.createElement("button");
    row.type = "button";
    row.className = `${NATIVE_ROW_CLASS} bb-mpp-row`;
    row.setAttribute(ROW_ATTR, "");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(isSelected));
    row.dataset.providerId = entry.providerId;
    row.dataset.model = entry.model;
    if (isSelected) row.dataset.mppSelected = "true";

    const fullName = model?.displayName ?? entry.model;
    const displayLabel = stripBrandPrefix(fullName, provider?.brandPrefix);
    const { base, tag } = splitModelDisplayTag(displayLabel);
    const reasoningText = formatReasoningLabel(entry.reasoningLevel, model);
    row.title = [
      provider?.displayName ?? entry.providerId,
      displayLabel,
      reasoningText,
    ]
      .filter((part) => part.length > 0)
      .join(" · ");

    const main = this.doc.createElement("span");
    main.className = "bb-mpp-main";
    main.append(this.providerIcon(provider, entry.providerId));

    const name = this.doc.createElement("span");
    name.className = "bb-mpp-name truncate";
    name.append(this.doc.createTextNode(base));
    if (tag) {
      const tagSpan = this.doc.createElement("span");
      tagSpan.className = "bb-mpp-tag ml-1.5 text-subtle-foreground";
      tagSpan.textContent = tag;
      name.append(tagSpan);
    }
    main.append(name);
    row.append(main);

    const gutter = this.doc.createElement("span");
    gutter.className =
      "bb-mpp-gutter flex max-w-[50%] shrink-0 items-center gap-1";

    if (reasoningText) {
      gutter.setAttribute(HAS_META_ATTR, "true");
      const detail = this.doc.createElement("span");
      detail.className = "bb-mpp-meta";
      detail.textContent = reasoningText;
      gutter.append(detail);
    }

    const check = this.doc.createElement("span");
    check.className = "bb-mpp-check";
    check.dataset.mppChecked = String(isSelected);
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = CHECK_SVG;
    gutter.append(check);

    if (showStarButton) {
      const star = this.doc.createElement("span");
      star.className = "bb-mpp-star";
      star.setAttribute(STAR_ATTR, "");
      star.dataset.mppActive = String(isStarred);
      star.dataset.mppFilled = String(isStarred);
      star.dataset.mppModelName = fullName;
      star.setAttribute("role", "button");
      star.setAttribute("tabindex", "-1");
      const label = isStarred
        ? `Remove ${fullName} from favorites`
        : `Add ${fullName} to favorites`;
      star.setAttribute("aria-label", label);
      star.title = label;
      star.innerHTML = isStarred ? FILLED_STAR_SVG : STAR_SVG;
      const stop = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      star.addEventListener("mousedown", stop);
      star.addEventListener("pointerdown", stop);
      star.addEventListener("click", (event) => {
        stop(event);
        void this.toggleFavorite(
          entry.providerId,
          model ?? {
            id: entry.model,
            displayName: fullName,
            reasoning: [],
          },
          entry.reasoningLevel,
          entry.serviceTier,
        );
      });
      gutter.append(star);
    }

    row.append(gutter);

    row.addEventListener("click", () => {
      void this.applyEntry(entry, state);
    });

    return row;
  }

  private providerIcon(
    provider: PickerProvider | undefined,
    providerId: string,
  ): HTMLElement {
    const icon = this.doc.createElement("span");
    icon.className = "bb-mpp-icon";
    icon.setAttribute("aria-hidden", "true");
    const tab =
      this.root && provider
        ? providerTabs(this.root).find(
            (candidate) =>
              normalizeTabTitle(candidate.title) === provider.displayName,
          )
        : undefined;
    const source = tab?.firstElementChild;
    if (holdsProviderIcon(source)) {
      const clone = source.cloneNode(true) as HTMLElement;
      clone.removeAttribute("id");
      clone.removeAttribute("aria-label");
      clone.removeAttribute("title");
      icon.append(clone);
      return icon;
    }
    const label = (provider?.displayName ?? providerId ?? "").trim();
    const initial = label.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "?";
    const fallback = this.doc.createElement("span");
    fallback.className = "bb-mpp-icon-fallback";
    fallback.textContent = initial;
    icon.append(fallback);
    return icon;
  }

  private modelFor(
    provider: PickerProvider | undefined,
    modelId: string,
  ): PickerModel | undefined {
    return (
      provider?.models.find((m) => m.id === modelId) ??
      provider?.more.find((m) => m.id === modelId)
    );
  }

  /* ------------------------------ mutations ----------------------------- */

  private async toggleFavorite(
    providerId: string,
    model: PickerModel,
    explicitReasoning?: string,
    explicitServiceTier?: string,
  ): Promise<void> {
    const key = modelComboKey({ providerId, model: model.id });
    if (this.pendingKeys.has(key)) return;
    this.pendingKeys.add(key);
    try {
      const current = this.options.getState();
      if (!current) return;
      const exists = current.favorites.some(
        (fav) => modelComboKey(fav) === key,
      );
      let nextState: PickerProState;
      if (exists) {
        nextState = await this.options.removeFavorite({
          providerId,
          model: model.id,
        });
      } else {
        const selection = this.selection();
        const isCurrentSelection =
          selection?.providerId === providerId &&
          selection?.model === model.id;
        // Only inherit the composer's live reasoning/serviceTier when starring
        // the currently active model; starring another row must use its own
        // explicit metadata or default reasoning.
        const reasoningLevel = this.pickReasoning(
          model,
          explicitReasoning ||
            (isCurrentSelection ? selection?.reasoningLevel : undefined),
          isCurrentSelection,
        );
        const tier =
          explicitServiceTier ??
          (isCurrentSelection ? selection?.serviceTier : undefined);
        nextState = await this.options.toggleFavorite({
          providerId,
          model: model.id,
          reasoningLevel,
          ...(tier ? { serviceTier: tier } : {}),
        });
      }
      this.options.onStateChange?.(nextState);
      this.withMutedObserver(() => {
        if (!this.dedicatedMode && nextState.config.favoritesEnabled) {
          this.renderStars(nextState);
        }
        if (this.dedicatedMode) this.renderDedicatedList(nextState);
      });
    } catch (error) {
      console.warn("[model-picker-pro] toggleFavorite failed:", error);
    } finally {
      this.pendingKeys.delete(key);
    }
  }

  private pickReasoning(
    model: PickerModel,
    preferred: string | undefined,
    allowPressedFallback: boolean,
  ): string {
    const supported = model.reasoning;
    if (supported.length === 0) return preferred?.trim() ?? "";
    if (preferred && supported.some((level) => level.id === preferred)) {
      return preferred;
    }
    if (allowPressedFallback) {
      const pressed = this.pressedReasoning();
      if (pressed && supported.some((level) => level.id === pressed)) {
        return pressed;
      }
    }
    if (
      model.defaultReasoning &&
      supported.some((level) => level.id === model.defaultReasoning)
    ) {
      return model.defaultReasoning;
    }
    return supported[0]!.id;
  }

  private pressedReasoning(): string | null {
    if (!this.root || !this.provider) return null;
    const levels = [
      ...this.provider.models,
      ...this.provider.more,
    ].flatMap((m) => m.reasoning);
    const buttons = Array.from(
      this.root.querySelectorAll<HTMLElement>('button[aria-pressed="true"]'),
    );
    for (const button of buttons) {
      const text = button.textContent?.trim() ?? "";
      const match = levels.find(
        (level) => level.label === text || capitalizeWord(level.id) === text,
      );
      if (match) return match.id;
    }
    return null;
  }

  private async applyEntry(
    entry: {
      providerId: string;
      model: string;
      reasoningLevel: string;
      serviceTier?: string;
    },
    state: PickerProState,
  ): Promise<void> {
    const bridge = this.bridge();
    if (bridge) {
      try {
        await bridge.setSelection({
          providerId: entry.providerId,
          model: entry.model,
          ...(entry.reasoningLevel ? { reasoningLevel: entry.reasoningLevel } : {}),
          ...(entry.serviceTier ? { serviceTier: entry.serviceTier } : {}),
        });
        this.closeMenu();
        return;
      } catch {
        // Fall through to DOM fallback when composer rejects the selection.
      }
    }
    if (await this.applyViaDom(entry, state)) {
      this.closeMenu();
    }
  }

  private closeMenu(): void {
    if (!this.root || !isMenuElementOpen(this.root)) return;
    this.root.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  private async applyViaDom(
    entry: { providerId: string; model: string; reasoningLevel: string },
    state: PickerProState,
  ): Promise<boolean> {
    const root = this.root;
    if (!root) return false;
    const provider = state.providers.find((p) => p.id === entry.providerId);
    if (!provider) return false;
    this.deactivateDedicated();
    const tab = providerTabs(root).find(
      (candidate) => normalizeTabTitle(candidate.title) === provider.displayName,
    );
    if (tab && tab.getAttribute("aria-pressed") !== "true") {
      tab.click();
      await this.waitFor(
        () =>
          this.root !== null &&
          this.provider?.id === entry.providerId &&
          this.rowsHas(entry.model),
      );
    }
    const model = this.modelFor(provider, entry.model);
    if (model && entry.reasoningLevel) {
      const label = formatReasoningLabel(entry.reasoningLevel, model);
      const button = Array.from(
        root.querySelectorAll<HTMLElement>("button[aria-pressed]"),
      ).find((candidate) => candidate.textContent?.trim() === label);
      if (button && button.getAttribute("aria-pressed") !== "true") {
        button.click();
      }
    }
    const target = this.root
      ? Array.from(this.rows.entries()).find(
          ([, mapped]) => mapped.id === entry.model,
        )?.[0]
      : undefined;
    target?.click();
    return target !== undefined;
  }

  private rowsHas(modelId: string): boolean {
    return Array.from(this.rows.values()).some((m) => m.id === modelId);
  }

  private waitFor(check: () => boolean, timeoutMs = 800): Promise<void> {
    const started = Date.now();
    return new Promise((resolve) => {
      let timerId: number | null = null;
      const tick = () => {
        if (timerId !== null) {
          this.waitTimers.delete(timerId);
          timerId = null;
        }
        if (this.disposed || check() || Date.now() - started > timeoutMs) {
          resolve();
          return;
        }
        timerId = this.win.setTimeout(tick, 16);
        this.waitTimers.add(timerId);
      };
      tick();
    });
  }
}
