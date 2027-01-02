import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import {
  DEDICATED_ATTR,
  DRAWER_ATTR,
  GUTTER_ATTR,
  HAS_META_ATTR,
  HEADER_ROW_ATTR,
  KB_ACTIVE_ATTR,
  LIST_ATTR,
  MODE_CLASS,
  MORE_ROW_ATTR,
  MORE_TRIGGER_ATTR,
  ORDER_ATTR,
  PickerProMenu,
  RECENT_END_ATTR,
  RECENT_HEADER_ATTR,
  RECENT_RANK_ATTR,
  ROW_ATTR,
  STAR_ATTR,
  TAB_ATTR,
  mapRows,
} from "../lib/picker-adapter.ts";
import {
  BRIDGE_ATTR,
  type BridgeHostNode,
  type ComposerBridge,
  type ComposerSelectionSnapshot,
} from "../lib/picker-bridge.ts";
import {
  createDefaultConfig,
  formatReasoningLabel,
  type PickerModel,
  type PickerProState,
  type PickerProvider,
} from "../lib/types.ts";

function makeModel(id: string, extra: Partial<PickerModel> = {}): PickerModel {
  return {
    id,
    displayName: id,
    reasoning: [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ],
    defaultReasoning: "high",
    ...extra,
  };
}

function makeProvider(overrides: Partial<PickerProvider> = {}): PickerProvider {
  return {
    id: "provider-a",
    displayName: "Provider A",
    models: [makeModel("alpha"), makeModel("beta"), makeModel("gamma")],
    more: [makeModel("delta")],
    ...overrides,
  };
}

function rowHtml(
  index: number,
  buttonTitle: string,
  visualLabel = buttonTitle,
  qualifier = "",
): string {
  const qualHtml = qualifier
    ? `<span class="truncate text-subtle-foreground">${qualifier}</span>`
    : "";
  return `<button type="button" id=":r1:-opt-${index}" role="option" title="${buttonTitle}">
    <span class="truncate">${visualLabel}</span>
    <span class="flex max-w-[50%] shrink-0 items-center gap-1.5">${qualHtml}</span>
  </button>`;
}

function buildMenuHtml(rowsHtml: string): string {
  return `
    <div id="composer" data-app-composer="">
      <button id="trigger" aria-expanded="true" aria-haspopup="dialog">Model</button>
      <span ${BRIDGE_ATTR} hidden></span>
    </div>
    <div class="flex min-h-0 flex-col p-0 model-picker-popover">
      <div role="group" aria-label="Providers" class="flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1">
        <button type="button" title="Provider A" aria-pressed="true" class="flex items-center justify-center border-b-2 border-foreground text-foreground"><span>A</span></button>
        <button type="button" title="Provider B" aria-pressed="false" class="flex items-center justify-center border-b-2 border-transparent text-muted-foreground"><span>B</span></button>
      </div>
      <input placeholder="Search models" aria-label="Search models" />
      <div class="model-picker-body flex min-h-0 flex-1 flex-col overflow-hidden">
        <div role="listbox" aria-label="Models">
          <div>Model</div>
          ${rowsHtml}
          <button type="button" id=":r1:-opt-99" aria-haspopup="menu" aria-expanded="false"><span>More models</span></button>
        </div>
      </div>
    </div>
  `;
}

function rowByText(doc: Document, text: string): HTMLButtonElement {
  const found = Array.from(
    doc.querySelectorAll<HTMLButtonElement>('button[id*="-opt-"]'),
  ).find(
    (btn) =>
      btn.querySelector(":scope > span.truncate")?.textContent?.trim() === text,
  );
  if (!found) throw new Error(`Row not found: ${text}`);
  return found;
}

describe("PickerProMenu", () => {
  let dom: JSDOM;
  let win: Window;
  let doc: Document;
  let state: PickerProState;
  let selection: ComposerSelectionSnapshot;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let controller: PickerProMenu | null = null;
  let toggledCalls: Array<{
    providerId: string;
    model: string;
    reasoningLevel: string;
    serviceTier?: string;
  }>;
  let removedCalls: Array<{ providerId: string; model: string }>;
  let setSelectionCalls: ComposerSelectionSnapshot[];

  function setupDom(html: string): void {
    dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
      url: "http://localhost/",
    });
    win = dom.window as unknown as Window;
    doc = win.document;

    Object.assign(globalThis, {
      window: win,
      document: doc,
      HTMLElement: (win as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement,
      Element: (win as unknown as { Element: typeof Element }).Element,
      MutationObserver: (win as unknown as { MutationObserver: typeof MutationObserver })
        .MutationObserver,
      CustomEvent: (win as unknown as { CustomEvent: typeof CustomEvent }).CustomEvent,
      KeyboardEvent: (win as unknown as { KeyboardEvent: typeof KeyboardEvent })
        .KeyboardEvent,
      Event: (win as unknown as { Event: typeof Event }).Event,
    });

    rafQueue = [];
    win.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = rafQueue.length + 1;
      rafQueue.push({ id, cb });
      return id;
    }) as typeof win.requestAnimationFrame;
    win.cancelAnimationFrame = ((id: number) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    }) as typeof win.cancelAnimationFrame;

    const bridgeHost = doc.querySelector<BridgeHostNode>(`[${BRIDGE_ATTR}]`);
    if (bridgeHost) {
      const bridge: ComposerBridge = {
        getSelection: () => selection,
        setSelection: async (next) => {
          setSelectionCalls.push(next);
          selection = { ...selection, ...next };
          return selection;
        },
      };
      bridgeHost.__bbModelPickerPro = bridge;
    }
  }

  async function flushRafs(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const batch = rafQueue.splice(0);
    for (const item of batch) item.cb(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeEach(() => {
    selection = {
      providerId: "provider-a",
      model: "alpha",
      reasoningLevel: "high",
    };
    toggledCalls = [];
    removedCalls = [];
    setSelectionCalls = [];
    state = {
      config: createDefaultConfig(1000),
      favorites: [
        {
          providerId: "provider-a",
          model: "alpha",
          reasoningLevel: "high",
          addedAt: 100,
        },
      ],
      recentModels: [
        {
          providerId: "provider-a",
          model: "gamma",
          reasoningLevel: "low",
          lastUsedAt: 500,
          useCount: 3,
        },
        {
          providerId: "provider-a",
          model: "beta",
          reasoningLevel: "high",
          lastUsedAt: 400,
          useCount: 1,
        },
      ],
      providers: [
        makeProvider(),
        makeProvider({
          id: "provider-b",
          displayName: "Provider B",
          models: [makeModel("zeta")],
          more: [],
        }),
      ],
    };

    setupDom(
      buildMenuHtml(
        rowHtml(0, "alpha") + rowHtml(1, "beta") + rowHtml(2, "gamma"),
      ),
    );

    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async (input) => {
        toggledCalls.push(input);
        state = {
          ...state,
          favorites: [
            ...state.favorites,
            { ...input, addedAt: Date.now() },
          ],
        };
        return state;
      },
      removeFavorite: async (input) => {
        removedCalls.push(input);
        state = {
          ...state,
          favorites: state.favorites.filter(
            (f) => f.providerId !== input.providerId || f.model !== input.model,
          ),
        };
        return state;
      },
      onStateChange: (next) => {
        state = next;
      },
      win,
      doc,
    });
  });

  afterEach(() => {
    controller?.dispose();
    controller = null;
  });

  it("does NOT enter a 60fps MutationObserver loop on BB 0.52+ button-title markup", async () => {
    let syncCount = 0;
    const target = controller as unknown as { sync: () => void };
    const orig = target.sync.bind(target);
    target.sync = () => {
      syncCount += 1;
      orig();
    };

    controller!.start();
    assert.equal(syncCount, 1);
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 3);
    assert.equal(doc.querySelectorAll(`[${TAB_ATTR}]`).length, 1);

    await flushRafs();
    await flushRafs();
    await flushRafs();

    // Must remain completely idle after initial mount (no oscillating teardown).
    assert.equal(syncCount, 1);
    assert.equal(rafQueue.length, 0);
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 3);
    assert.equal(doc.querySelectorAll(`[${TAB_ATTR}]`).length, 1);
  });

  it("starts the native list at the top on every open, overriding BB's scroll to the selected model", async () => {
    const listbox = doc.querySelector<HTMLElement>('[role="listbox"]')!;
    // BB's ModelReasoningMenu layout effect scrolls the current model into view on open.
    listbox.scrollTop = 640;
    controller!.start();
    assert.equal(listbox.scrollTop, 0);

    // Close the picker, let BB scroll again on the next open, then reopen.
    const popover = doc.querySelector<HTMLElement>(".model-picker-popover")!;
    popover.setAttribute("hidden", "");
    await flushRafs();
    listbox.scrollTop = 640;
    popover.removeAttribute("hidden");
    await flushRafs();
    assert.equal(listbox.scrollTop, 0);
  });

  it("promotes recently used models to the top of the native provider list in MRU order", () => {
    selection = { ...selection, model: "" };
    state = { ...state, config: { ...state.config, autoOpenTab: false } };
    controller!.start();

    const listbox = doc.querySelector<HTMLElement>('[role="listbox"]')!;
    assert.equal(listbox.hasAttribute(ORDER_ATTR), true);

    const gamma = rowByText(doc, "gamma");
    const beta = rowByText(doc, "beta");
    const alpha = rowByText(doc, "alpha");
    const more = doc.querySelector<HTMLElement>('button[aria-haspopup="menu"]')!;

    assert.equal(gamma.getAttribute(RECENT_RANK_ATTR), "0");
    assert.equal(beta.getAttribute(RECENT_RANK_ATTR), "1");
    assert.equal(alpha.hasAttribute(RECENT_RANK_ATTR), false);
    assert.equal(gamma.style.order, "-500");
    assert.equal(beta.style.order, "-499");
    assert.equal(alpha.style.order, "");
    assert.equal(beta.getAttribute(RECENT_END_ATTR), "true");
    assert.equal(gamma.hasAttribute(RECENT_END_ATTR), false);
    assert.equal(listbox.firstElementChild?.getAttribute(HEADER_ROW_ATTR), "below-recent");
    assert.equal(more.hasAttribute(MORE_ROW_ATTR), true);
    const recentHeader = listbox.querySelector<HTMLElement>(`[${RECENT_HEADER_ATTR}]`);
    assert.equal(recentHeader?.textContent, "Recent");
    assert.equal(recentHeader?.parentElement, listbox);
    // Native gutters are marked for single-slot alignment without metadata on unrouted rows
    assert.equal(gamma.querySelector(`[${GUTTER_ATTR}]`)?.hasAttribute(HAS_META_ATTR), false);
  });

  it("puts the selected native model above Recent without duplicating it", () => {
    selection = { ...selection, model: "beta" };
    controller!.start();

    const beta = rowByText(doc, "beta");
    const gamma = rowByText(doc, "gamma");
    const input = doc.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;
    const recent = doc.querySelector<HTMLElement>(`[${RECENT_HEADER_ATTR}]`)!;
    assert.equal(beta.hasAttribute(RECENT_RANK_ATTR), false);
    assert.equal(gamma.getAttribute(RECENT_RANK_ATTR), "0");
    assert.equal(doc.querySelectorAll(`[${RECENT_RANK_ATTR}]`).length, 1);
    assert.ok(Number(beta.style.order) < Number(gamma.style.order));
    assert.equal(recent.textContent, "Recent");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    assert.equal(beta.getAttribute(KB_ACTIVE_ATTR), "true");

    input.value = "gamma";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(beta.style.order, "");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    assert.ok(Number(beta.style.order) < Number(gamma.style.order));
  });

  it("respects master, favorites, and recent-first toggles dynamically", () => {
    controller!.start();
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 3);
    assert.equal(doc.querySelectorAll(`[${GUTTER_ATTR}]`).length, 3);
    assert.equal(doc.querySelectorAll(`[${RECENT_HEADER_ATTR}]`).length, 1);

    // Disable favorites only
    state = {
      ...state,
      config: { ...state.config, favoritesEnabled: false },
    };
    controller!.refresh();
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${GUTTER_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${RECENT_HEADER_ATTR}]`).length, 1);
    assert.equal(doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)?.title, "Recent");

    // Disable recent-first too -> dedicated tab disappears completely
    state = {
      ...state,
      config: { ...state.config, recentFirstEnabled: false },
    };
    controller!.refresh();
    assert.equal(doc.querySelectorAll(`[${TAB_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${RECENT_HEADER_ATTR}]`).length, 0);

    // Re-enable both, then flip master switch off -> full restore
    state = {
      ...state,
      config: { ...state.config, favoritesEnabled: true, recentFirstEnabled: true },
    };
    controller!.refresh();
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 3);
    assert.equal(doc.querySelectorAll(`[${TAB_ATTR}]`).length, 1);
    assert.equal(doc.querySelectorAll(`[${RECENT_HEADER_ATTR}]`).length, 1);

    state = {
      ...state,
      config: { ...state.config, enabled: false },
    };
    controller!.refresh();
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${GUTTER_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${TAB_ATTR}]`).length, 0);
    assert.equal(doc.querySelectorAll(`[${RECENT_HEADER_ATTR}]`).length, 0);
    assert.equal(doc.querySelector(`[${ORDER_ATTR}]`), null);
  });

  it("omits duplicate Recent header and divider when every row is already pinned recent, and marks legacy gutter qualifiers", () => {
    state = {
      ...state,
      recentModels: [
        { providerId: "provider-a", model: "gamma", reasoningLevel: "low", lastUsedAt: 500, useCount: 3 },
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", lastUsedAt: 400, useCount: 2 },
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", lastUsedAt: 300, useCount: 1 },
      ],
    };
    setupDom(
      buildMenuHtml(
        rowHtml(0, "alpha", "alpha", "via OpenRouter") +
          rowHtml(1, "beta") +
          rowHtml(2, "gamma"),
      ),
    );
    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    const listbox = doc.querySelector<HTMLElement>('[role="listbox"]')!;
    assert.equal(listbox.querySelector(`[${RECENT_HEADER_ATTR}]`), null);
    assert.equal(listbox.firstElementChild?.getAttribute(HEADER_ROW_ATTR), "top");
    assert.equal(listbox.querySelector(`[${RECENT_END_ATTR}]`), null);
    assert.equal(rowByText(doc, "alpha").querySelector(`[${GUTTER_ATTR}]`)?.getAttribute(HAS_META_ATTR), "true");
    assert.equal(rowByText(doc, "beta").querySelector(`[${GUTTER_ATTR}]`)?.hasAttribute(HAS_META_ATTR), false);
  });

  it("follows visual MRU order on ArrowDown + Enter in the native provider list", () => {
    selection = { ...selection, model: "" };
    state = { ...state, config: { ...state.config, autoOpenTab: false } };
    controller!.start();
    const input = doc.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const gamma = rowByText(doc, "gamma");
    assert.equal(gamma.getAttribute(KB_ACTIVE_ATTR), "true");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const beta = rowByText(doc, "beta");
    assert.equal(beta.getAttribute(KB_ACTIVE_ATTR), "true");
    assert.equal(gamma.hasAttribute(KB_ACTIVE_ATTR), false);

    let clickedBeta = false;
    beta.addEventListener("click", () => {
      clickedBeta = true;
    });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert.equal(clickedBeta, true);
  });

  it("supports dedicated Favorites & Recent tab, filtering, keyboard selection, and auto-open", async () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "low" };
    controller!.start();

    // autoOpenTab opens dedicated mode when composer has no model
    const popover = doc.querySelector<HTMLElement>(".model-picker-popover")!;
    assert.equal(popover.classList.contains(MODE_CLASS), true);
    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    assert.ok(list);

    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`));
    // alpha (favorite) + gamma, beta (recent)
    assert.deepEqual(
      rows.map((r) => r.dataset.model),
      ["alpha", "gamma", "beta"],
    );

    // Filter via native Search input
    const input = doc.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;
    input.value = "gamma";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const filtered = Array.from(list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`));
    assert.deepEqual(
      filtered.map((r) => r.dataset.model),
      ["gamma"],
    );

    // ArrowDown + Enter selects gamma via bridge
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(setSelectionCalls.length, 1);
    assert.deepEqual(setSelectionCalls[0], {
      providerId: "provider-a",
      model: "gamma",
      reasoningLevel: "low",
    });
  });

  it("searches the Quick tab through the localized native model field", () => {
    const input = doc.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;
    const nativeList = doc.querySelector<HTMLElement>('[role="listbox"]')!;
    nativeList.id = "native-models";
    input.placeholder = "搜索模型";
    input.setAttribute("aria-label", "搜索模型");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", nativeList.id);

    controller!.start();
    const tab = doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)!;
    tab.click();
    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    const models = () => Array.from(list.querySelectorAll<HTMLButtonElement>(`[${ROW_ATTR}]`), (row) => row.dataset.model);
    const search = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    assert.equal(input.getAttribute("aria-controls"), list.id);
    search("  ALPHA  ");
    assert.deepEqual(models(), ["alpha"]);
    search("gamma");
    assert.deepEqual(models(), ["gamma"]);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const activeId = input.getAttribute("aria-activedescendant");
    assert.equal(doc.getElementById(activeId ?? "")?.dataset.model, "gamma");
    search("no matching model");
    assert.deepEqual(models(), []);
    assert.match(list.textContent ?? "", /No models match this search/);
    assert.equal(input.getAttribute("aria-activedescendant"), null);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert.deepEqual(setSelectionCalls, []);
    search("");
    assert.deepEqual(models(), ["alpha", "gamma", "beta"]);
    tab.click();
    assert.equal(input.getAttribute("aria-controls"), nativeList.id);
    assert.equal(doc.querySelector(`[${LIST_ATTR}]`), null);
  });

  it("offers Quick search even when the native provider list has no search field", () => {
    doc.querySelector('input[placeholder="Search models"]')!.remove();
    controller!.start();
    const tab = doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)!;
    tab.click();
    const input = doc.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    input.value = "beta";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    controller!.refresh();
    assert.deepEqual(Array.from(list.querySelectorAll<HTMLButtonElement>(`[${ROW_ATTR}]`), (row) => row.dataset.model), ["beta"]);
    tab.click();
    assert.equal(input.isConnected, false);
  });

  it("shows the live model above Recent without duplicating it or changing saved order", () => {
    selection = { providerId: "provider-a", model: "beta", reasoningLevel: "low" };
    controller!.start();
    doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)!.click();
    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    const sectionsAndModels = () => Array.from(list.children, (child) =>
      (child as HTMLElement).dataset.model ?? child.textContent,
    );
    assert.deepEqual(sectionsAndModels(), ["Favorites", "alpha", "Current model", "beta", "Recent", "gamma"]);
    let current = list.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    assert.equal(current?.dataset.model, "beta");
    assert.equal(current?.querySelector(".bb-mpp-meta")?.textContent, "Low");

    selection = { providerId: "provider-a", model: "delta", reasoningLevel: "high" };
    controller!.refresh();
    assert.deepEqual(sectionsAndModels(), ["Favorites", "alpha", "Current model", "delta", "Recent", "gamma", "beta"]);
    current = list.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    assert.equal(current?.dataset.model, "delta");

    selection = { providerId: "provider-a", model: "alpha", reasoningLevel: "high" };
    controller!.refresh();
    assert.deepEqual(sectionsAndModels(), ["Favorites", "alpha", "Recent", "gamma", "beta"]);
    current = list.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    assert.equal(current?.dataset.model, "alpha");
  });

  it("matches multi-route labels and falls back to visual spans when title holds disabledReason", () => {
    state = {
      ...state,
      providers: [
        makeProvider({
          showRouteProvider: true,
          models: [
            makeModel("route-x/alpha", {
              displayName: "Alpha",
              routeProviderId: "route-x",
              routeProviderLabel: "Route X",
            }),
            makeModel("route-y/beta", {
              displayName: "Beta",
              routeProviderId: "route-y",
              routeProviderLabel: "Route Y",
            }),
          ],
          more: [],
        }),
      ],
    };

    setupDom(
      buildMenuHtml(
        rowHtml(0, "Alpha · Route X", "Alpha", "Route X") +
          rowHtml(1, "Unavailable with current option", "Beta", "Route Y"),
      ),
    );

    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 2);
  });

  it("preserves data-mpp-dedicated across React className resets and re-syncs provider on tab exit", async () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "low" };
    state = {
      ...state,
      providers: [
        makeProvider(),
        makeProvider({
          id: "provider-b",
          displayName: "Provider B",
          models: [makeModel("zeta"), makeModel("theta")],
          more: [],
        }),
      ],
    };
    controller!.start();

    const popover = doc.querySelector<HTMLElement>(".model-picker-popover")!;
    const moreTrigger = doc.getElementById(":r1:-opt-99")!;
    assert.equal(popover.getAttribute(DEDICATED_ATTR), "true");
    assert.equal(moreTrigger.hasAttribute(MORE_TRIGGER_ATTR), true);

    // Simulate React overwriting className and replacing native rows with Provider B's rows
    popover.className = "flex min-h-0 flex-col p-0 model-picker-popover";
    const tabs = doc.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Providers"] button:not([data-mpp-tab])');
    tabs[0]!.setAttribute("aria-pressed", "false");
    tabs[1]!.setAttribute("aria-pressed", "true");
    const listbox = doc.querySelector<HTMLElement>('[role="listbox"]:not([data-mpp-list])')!;
    listbox.innerHTML =
      rowHtml(0, "zeta") +
      rowHtml(1, "theta") +
      `<button type="button" id=":r1:-opt-99" aria-haspopup="menu" aria-expanded="false"><span>More models</span></button>`;

    await flushRafs();

    // Dedicated attr & class must be restored by sync()
    assert.equal(popover.getAttribute(DEDICATED_ATTR), "true");
    assert.equal(popover.classList.contains(MODE_CLASS), true);
    assert.equal(
      doc.getElementById(":r1:-opt-99")!.hasAttribute(MORE_TRIGGER_ATTR),
      true,
    );

    // Clicking Provider B tab exits dedicated mode and renders stars on Provider B rows
    tabs[1]!.click();
    await flushRafs();

    assert.equal(popover.hasAttribute(DEDICATED_ATTR), false);
    assert.equal(popover.classList.contains(MODE_CLASS), false);
    assert.equal(rowByText(doc, "zeta").querySelector(`[${STAR_ATTR}]`) !== null, true);
  });

  it("does not falsely match unrouted cross-provider rows on a showRouteProvider catalog", () => {
    const routedProvider = makeProvider({
      id: "provider-routed",
      displayName: "Routed",
      showRouteProvider: true,
      models: [
        makeModel("route-x/alpha", {
          displayName: "Alpha",
          routeProviderId: "route-x",
          routeProviderLabel: "Route X",
        }),
      ],
      more: [],
    });

    setupDom(buildMenuHtml(rowHtml(0, "Alpha", "Alpha")));
    const rows = Array.from(doc.querySelectorAll<HTMLButtonElement>('button[role="option"]'));
    const mapped = mapRows(routedProvider, rows);
    assert.equal(mapped.size, 0);
  });

  it("sorts Favorites by MRU, filters disabled providers and duplicates from Recent, and adds icon fallback", () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "high" };
    state = {
      ...state,
      providers: [
        makeProvider({
          models: [makeModel("alpha"), makeModel("beta"), makeModel("gamma")],
          more: [],
        }),
      ],
      favorites: [
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", addedAt: 10 },
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", addedAt: 5 },
      ],
      recentModels: [
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", lastUsedAt: 300, useCount: 1 },
        { providerId: "disabled-provider", model: "ghost", reasoningLevel: "high", lastUsedAt: 250, useCount: 1 },
        { providerId: "provider-a", model: "gamma", reasoningLevel: "low", lastUsedAt: 200, useCount: 1 },
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", lastUsedAt: 100, useCount: 1 },
      ],
    };

    // Single-provider DOM with no provider tab bar forces fallback monogram icon
    setupDom(`
      <div id="composer" data-app-composer="">
        <button id="trigger" aria-expanded="true" aria-haspopup="dialog">Model</button>
        <span ${BRIDGE_ATTR} hidden></span>
      </div>
      <div class="flex min-h-0 flex-col p-0 model-picker-popover">
        <input placeholder="Search models" aria-label="Search models" />
        <div class="model-picker-body flex min-h-0 flex-1 flex-col overflow-hidden">
          <div role="listbox" aria-label="Models">
            ${rowHtml(0, "alpha")}${rowHtml(1, "beta")}${rowHtml(2, "gamma")}
          </div>
        </div>
      </div>
    `);

    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`));
    // beta (favorite, used at 300) -> alpha (favorite, used at 100) -> gamma (recent, non-favorite, enabled)
    // disabled-provider/ghost filtered out; alpha & beta not duplicated in Recent
    assert.deepEqual(
      rows.map((r) => r.dataset.model),
      ["beta", "alpha", "gamma"],
    );
    assert.equal(rows[0]!.querySelector(".bb-mpp-icon-fallback")?.textContent, "P");
    assert.equal(formatReasoningLabel("high"), "High");
    assert.equal(formatReasoningLabel("xhigh"), "Xhigh");
  });

  it("works in compact/mobile persistent drawers across open/close cycles without .model-picker-popover", async () => {
    selection = { providerId: "provider-a", model: "alpha", reasoningLevel: "high" };
    setupDom(`
      <div id="composer" data-app-composer="">
        <button id="trigger" aria-expanded="true" aria-haspopup="dialog">Model</button>
        <span ${BRIDGE_ATTR} hidden></span>
      </div>
      <div id="mobile-drawer" role="dialog" data-persistent-drawer-content="" data-state="open">
        <div class="overflow-y-auto px-4 pt-2 pb-4 flex min-h-0 flex-col p-0 flex-1 overflow-y-hidden">
          <div role="group" aria-label="Providers" class="flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1">
            <button type="button" title="Provider A" aria-pressed="true" class="flex items-center justify-center border-b-2 border-foreground text-foreground"><span>A</span></button>
          </div>
          <div class="shrink-0 border-b border-border px-1.5 py-1">
            <input placeholder="Search models" aria-label="Search models" />
          </div>
          <div class="model-picker-body min-h-0 flex-1 flex-col overflow-hidden flex">
            <div role="listbox" aria-label="Models">
              <div>Model</div>
              ${rowHtml(0, "alpha")}${rowHtml(1, "beta")}${rowHtml(2, "gamma")}
              <button type="button" id=":r1:-opt-99" aria-expanded="false"><span>More models</span></button>
            </div>
          </div>
        </div>
      </div>
    `);

    win.matchMedia = ((query: string) =>
      ({
        matches: query.includes("767px"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList) as typeof win.matchMedia;

    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    const drawer = doc.getElementById("mobile-drawer")!;
    const mobileRoot = drawer.firstElementChild as HTMLElement;
    const moreBtn = doc.getElementById(":r1:-opt-99")!;

    // Enabled in mobile viewport: stars, MRU order, drawer height cap marker, and mobile inline More toggle pinned
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 3);
    assert.equal(drawer.getAttribute(DRAWER_ATTR), "true");
    assert.equal(moreBtn.hasAttribute(MORE_ROW_ATTR), true);
    assert.ok(doc.querySelector(`[${TAB_ATTR}]`));

    // Enter dedicated mode -> mobile More models toggle (no aria-haspopup="menu") is marked hidden
    doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)!.click();
    assert.equal(mobileRoot.getAttribute(DEDICATED_ATTR), "true");
    assert.equal(moreBtn.hasAttribute(MORE_TRIGGER_ATTR), true);

    // Simulate closing persistent drawer via attributes only (DOM stays mounted)
    drawer.setAttribute("data-state", "closed");
    drawer.setAttribute("aria-hidden", "true");
    drawer.setAttribute("inert", "");
    await flushRafs();

    // Closed drawer must be ignored & cleaned up so next open gets a fresh session
    assert.equal(mobileRoot.hasAttribute(DEDICATED_ATTR), false);
    assert.equal(drawer.hasAttribute(DRAWER_ATTR), false);
    assert.equal(doc.querySelector(`[${LIST_ATTR}]`), null);

    // Clear composer model and re-open persistent drawer via attributes only
    selection = { providerId: "provider-a", model: "", reasoningLevel: "low" };
    drawer.setAttribute("data-state", "open");
    drawer.removeAttribute("aria-hidden");
    drawer.removeAttribute("inert");
    await flushRafs();

    assert.equal(mobileRoot.getAttribute(DEDICATED_ATTR), "true");
    assert.equal(drawer.getAttribute(DRAWER_ATTR), "true");
    assert.ok(doc.querySelector(`[${LIST_ATTR}]`));
  });

  it("triggers onNeedState when a persistent drawer opens before state arrives and falls back to [data-persistent-drawer-content]", () => {
    setupDom(`
      <div id="composer" data-app-composer="">
        <button id="trigger" aria-expanded="true" aria-haspopup="dialog">Model</button>
        <span ${BRIDGE_ATTR} hidden></span>
      </div>
      <div data-persistent-drawer-content="" data-state="open">
        <div role="group" aria-label="Providers" class="flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1">
          <button type="button" title="Provider A" aria-pressed="true" class="flex items-center justify-center border-b-2 border-foreground text-foreground"><span>A</span></button>
        </div>
        <div class="shrink-0 border-b border-border px-1.5 py-1">
          <input placeholder="Search models" aria-label="Search models" />
        </div>
        <div role="listbox" aria-label="Models">
          ${rowHtml(0, "alpha")}${rowHtml(1, "beta")}
        </div>
      </div>
    `);

    let currentState: PickerProState | null = null;
    let needStateCount = 0;

    controller = new PickerProMenu({
      getState: () => currentState,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      onNeedState: () => {
        needStateCount += 1;
      },
      win,
      doc,
    });
    controller.start();

    assert.equal(needStateCount, 1);
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 0);

    currentState = state;
    controller.refresh();
    assert.equal(doc.querySelectorAll(`[${STAR_ATTR}]`).length, 2);
    assert.ok(doc.querySelector(`[${TAB_ATTR}]`));
  });

  it("renders dedicated rows with native checkmarks, alignment gutter, px-1 list padding, and parenthetical tag split", () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "high" };
    state = {
      ...state,
      providers: [
        makeProvider({
          models: [
            makeModel("alpha", { displayName: "Alpha (Neon)" }),
            makeModel("beta", { displayName: "Beta" }),
          ],
          more: [],
        }),
      ],
      favorites: [
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", addedAt: 10 },
      ],
      recentModels: [
        { providerId: "provider-a", model: "beta", reasoningLevel: "low", lastUsedAt: 20, useCount: 1 },
      ],
    };

    setupDom(buildMenuHtml(rowHtml(0, "Alpha (Neon)") + rowHtml(1, "Beta")));
    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    // Update selection to alpha while dedicated list stays open
    selection = { providerId: "provider-a", model: "alpha", reasoningLevel: "high" };
    controller.refresh();

    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    assert.equal(list.classList.contains("px-1"), true);

    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`));
    assert.equal(rows[0]!.getAttribute("aria-selected"), "true");
    assert.equal(rows[1]!.getAttribute("aria-selected"), "false");

    assert.equal(rows[0]!.querySelector(".bb-mpp-tag")?.textContent, "Neon");
    assert.equal(
      rows[0]!.querySelector<HTMLElement>(".bb-mpp-check")?.dataset.mppChecked,
      "true",
    );
    assert.equal(
      rows[1]!.querySelector<HTMLElement>(".bb-mpp-check")?.dataset.mppChecked,
      "false",
    );
    assert.equal(
      rows[0]!.querySelector<HTMLElement>(".bb-mpp-gutter")?.getAttribute(HAS_META_ATTR),
      "true",
    );
  });

  it("freezes native Recent order while open and applies updates only after reopen", async () => {
    selection = { ...selection, model: "" };
    state = { ...state, config: { ...state.config, autoOpenTab: false } };
    state = {
      ...state,
      config: { ...state.config, maxPinnedRecent: 2 },
      recentModels: [
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", lastUsedAt: 300, useCount: 1 },
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", lastUsedAt: 200, useCount: 1 },
        { providerId: "provider-a", model: "gamma", reasoningLevel: "low", lastUsedAt: 100, useCount: 1 },
      ],
    };
    controller!.start();

    const gamma = rowByText(doc, "gamma");
    const beta = rowByText(doc, "beta");
    const alpha = rowByText(doc, "alpha");
    // maxPinnedRecent=2 promotes only beta and alpha
    assert.equal(beta.style.order, "-500");
    assert.equal(alpha.style.order, "-499");
    assert.equal(gamma.style.order, "");
    assert.equal(alpha.getAttribute(RECENT_END_ATTR), "true");

    // Simulate background update promoting gamma to #1 while popover remains open
    state = {
      ...state,
      recentModels: [
        { providerId: "provider-a", model: "gamma", reasoningLevel: "low", lastUsedAt: 900, useCount: 2 },
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", lastUsedAt: 300, useCount: 1 },
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", lastUsedAt: 200, useCount: 1 },
      ],
    };
    controller!.refresh();
    assert.equal(beta.style.order, "-500");
    assert.equal(alpha.style.order, "-499");
    assert.equal(gamma.style.order, "");

    // Simulate close & reopen (popover hidden then visible) -> new snapshot takes effect
    const popover = doc.querySelector<HTMLElement>(".model-picker-popover")!;
    popover.setAttribute("data-state", "closed");
    popover.setAttribute("hidden", "");
    await flushRafs();
    popover.removeAttribute("data-state");
    popover.removeAttribute("hidden");
    await flushRafs();

    assert.equal(gamma.style.order, "-500");
    assert.equal(beta.style.order, "-499");
    assert.equal(alpha.style.order, "");
    assert.equal(beta.getAttribute(RECENT_END_ATTR), "true");
  });

  it("keeps dedicated Favorites stable in addedAt order and toggles stars in place", async () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "high" };
    state = {
      ...state,
      favorites: [
        { providerId: "provider-a", model: "alpha", reasoningLevel: "high", addedAt: 10 },
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", addedAt: 20 },
      ],
      recentModels: [
        { providerId: "provider-a", model: "beta", reasoningLevel: "high", lastUsedAt: 999, useCount: 5 },
        { providerId: "provider-a", model: "gamma", reasoningLevel: "low", lastUsedAt: 500, useCount: 1 },
      ],
    };
    controller!.start();

    const list = doc.querySelector<HTMLElement>(`[${LIST_ATTR}]`)!;
    const modelsBefore = () =>
      Array.from(list.querySelectorAll<HTMLButtonElement>(`button[${ROW_ATTR}]`)).map(
        (row) => row.dataset.model,
      );
    // alpha (addedAt 10) stays before beta (addedAt 20) despite beta being newer in recentModels
    assert.deepEqual(modelsBefore(), ["alpha", "beta", "gamma"]);

    // Selecting beta does not reshuffle Favorites
    selection = { providerId: "provider-a", model: "beta", reasoningLevel: "high" };
    controller!.refresh();
    assert.deepEqual(modelsBefore(), ["alpha", "beta", "gamma"]);
    const betaRow = list.querySelector<HTMLButtonElement>(`button[${ROW_ATTR}][data-model="beta"]`)!;
    assert.equal(betaRow.getAttribute("aria-selected"), "true");

    // Unstarring alpha updates star state in place without jumping groups or removing the row
    const alphaStar = list.querySelector<HTMLElement>(
      `button[${ROW_ATTR}][data-model="alpha"] [${STAR_ATTR}]`,
    )!;
    alphaStar.click();
    await flushRafs();

    assert.deepEqual(modelsBefore(), ["alpha", "beta", "gamma"]);
    assert.equal(removedCalls.length, 1);
    assert.equal(alphaStar.dataset.mppActive, "false");
  });

  it("ignores Enter while IME composition is active", () => {
    selection = { providerId: "provider-a", model: "", reasoningLevel: "low" };
    controller!.start();

    const input = doc.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;
    const composingEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEnter, "isComposing", { value: true });
    input.dispatchEvent(composingEnter);
    assert.equal(setSelectionCalls.length, 0);

    const legacyImeEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyImeEnter, "keyCode", { value: 229 });
    input.dispatchEvent(legacyImeEnter);
    assert.equal(setSelectionCalls.length, 0);
  });

  it("does not inherit active model reasoning or serviceTier when starring a different model, and allows concurrent stars", async () => {
    selection = {
      providerId: "provider-a",
      model: "alpha",
      reasoningLevel: "low",
      serviceTier: "fast",
    };
    state = {
      ...state,
      favorites: [],
      providers: [
        makeProvider({
          models: [
            makeModel("alpha", { defaultReasoning: "high" }),
            makeModel("beta", { defaultReasoning: "high" }),
            makeModel("gamma", { defaultReasoning: "high" }),
          ],
          more: [],
        }),
      ],
    };

    const resolvers: Array<() => void> = [];
    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: (input) =>
        new Promise((resolve) => {
          toggledCalls.push(input);
          resolvers.push(() => {
            state = {
              ...state,
              favorites: [...state.favorites, { ...input, addedAt: Date.now() }],
            };
            resolve(state);
          });
        }),
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    const betaStar = rowByText(doc, "beta").querySelector<HTMLElement>(`[${STAR_ATTR}]`)!;
    const gammaStar = rowByText(doc, "gamma").querySelector<HTMLElement>(`[${STAR_ATTR}]`)!;
    betaStar.click();
    gammaStar.click();

    // Both concurrent star clicks must fire instead of dropping the second one
    assert.equal(toggledCalls.length, 2);
    assert.deepEqual(toggledCalls[0], {
      providerId: "provider-a",
      model: "beta",
      reasoningLevel: "high",
    });
    assert.deepEqual(toggledCalls[1], {
      providerId: "provider-a",
      model: "gamma",
      reasoningLevel: "high",
    });
    resolvers.forEach((fn) => fn());
    await flushRafs();
  });

  it("keeps star buttons out of Tab order and only pins the leading header row", () => {
    setupDom(`
      <div id="composer" data-app-composer="">
        <button id="trigger" aria-expanded="true" aria-haspopup="dialog">Model</button>
        <span ${BRIDGE_ATTR} hidden></span>
      </div>
      <div class="flex min-h-0 flex-col p-0 model-picker-popover">
        <div role="group" aria-label="Providers" class="flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1">
          <button type="button" title="Provider A" aria-pressed="true" class="flex items-center justify-center border-b-2 border-foreground text-foreground"><span>A</span></button>
        </div>
        <input placeholder="Search models" aria-label="Search models" />
        <div class="model-picker-body flex min-h-0 flex-1 flex-col overflow-hidden">
          <div role="listbox" aria-label="Models">
            ${rowHtml(0, "alpha")}
            <div id="mid-divider" role="separator"></div>
            ${rowHtml(1, "beta")}
            ${rowHtml(2, "gamma")}
          </div>
        </div>
      </div>
    `);

    controller = new PickerProMenu({
      getState: () => state,
      toggleFavorite: async () => state,
      removeFavorite: async () => state,
      win,
      doc,
    });
    controller.start();

    assert.equal(doc.getElementById("mid-divider")?.hasAttribute(HEADER_ROW_ATTR), false);
    for (const star of doc.querySelectorAll<HTMLElement>(`[${STAR_ATTR}]`)) {
      assert.equal(star.getAttribute("tabindex"), "-1");
    }
  });

  it("never overwrites React-owned tab underline classes when switching to an unmapped or empty-catalog provider", async () => {
    state = {
      ...state,
      providers: [
        makeProvider(),
        makeProvider({
          id: "provider-b",
          displayName: "Provider B",
          models: [],
          more: [],
        }),
      ],
    };
    controller!.start();

    const tabs = doc.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Providers"] button:not([data-mpp-tab])',
    );
    const tabA = tabs[0]!;
    const tabB = tabs[1]!;
    assert.ok(doc.querySelector(`[${TAB_ATTR}]`));

    // Simulate React switching active tab from Provider A to empty-catalog Provider B
    // while visible rows are still non-empty (rows.length > 0 && mapped.size === 0).
    tabA.setAttribute("aria-pressed", "false");
    tabA.classList.remove("border-foreground", "text-foreground");
    tabA.classList.add("border-transparent", "text-muted-foreground");
    tabB.setAttribute("aria-pressed", "true");
    tabB.classList.remove("border-transparent", "text-muted-foreground");
    tabB.classList.add("border-foreground", "text-foreground");
    await flushRafs();

    // Plugin tears down its own tab/decorations, leaving React's underline on Provider B intact.
    assert.equal(doc.querySelector(`[${TAB_ATTR}]`), null);
    assert.equal(tabB.classList.contains("border-foreground"), true);
    assert.equal(tabB.classList.contains("text-foreground"), true);
    assert.equal(tabA.classList.contains("border-foreground"), false);
    assert.equal(tabA.classList.contains("border-transparent"), true);
  });

  it("keeps native tab classes untouched while entering and exiting dedicated mode", async () => {
    controller!.start();
    const popover = doc.querySelector<HTMLElement>(".model-picker-popover")!;
    const quickTab = doc.querySelector<HTMLButtonElement>(`[${TAB_ATTR}]`)!;
    const tabs = doc.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Providers"] button:not([data-mpp-tab])',
    );
    const tabA = tabs[0]!;
    const tabB = tabs[1]!;

    assert.equal(quickTab.getAttribute("aria-pressed"), "false");

    // Enter dedicated mode: only the plugin-owned tab flips classes and aria-pressed.
    quickTab.click();
    assert.equal(popover.getAttribute(DEDICATED_ATTR), "true");
    assert.equal(quickTab.getAttribute("aria-pressed"), "true");
    assert.equal(quickTab.dataset.mppActive, "true");
    assert.equal(quickTab.classList.contains("border-foreground"), true);
    assert.equal(tabA.classList.contains("border-foreground"), true);
    assert.equal(tabA.classList.contains("text-foreground"), true);

    // Switch directly from dedicated mode to an unknown provider (not in state.providers).
    tabA.setAttribute("aria-pressed", "false");
    tabA.classList.remove("border-foreground", "text-foreground");
    tabA.classList.add("border-transparent", "text-muted-foreground");
    tabB.setAttribute("aria-pressed", "true");
    tabB.classList.remove("border-transparent", "text-muted-foreground");
    tabB.classList.add("border-foreground", "text-foreground");
    state = { ...state, providers: [makeProvider()] };
    tabB.click();
    await flushRafs();

    assert.equal(popover.hasAttribute(DEDICATED_ATTR), false);
    assert.equal(doc.querySelector(`[${TAB_ATTR}]`), null);
    assert.equal(tabB.classList.contains("border-foreground"), true);
    assert.equal(tabB.classList.contains("text-foreground"), true);
    assert.equal(tabA.classList.contains("border-foreground"), false);
    assert.equal(tabA.classList.contains("border-transparent"), true);
  });
});
