import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act, createElement, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import {
  buildCompactPrefixSteps,
  COMPACT_GROW_BAND_PX,
  compactSpareWidth,
  fitCompactTabLevels,
  shrinkCompactTabLevels,
} from "../lib/ui/scope-strip-fit.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const root = new URL("..", import.meta.url).href;
    const candidates = [
      `${root}${specifier.slice(2)}`,
      `${root}${specifier.slice(2)}.ts`,
      `${root}${specifier.slice(2)}.tsx`,
    ];
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return nextResolve(candidate, context);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  },
});

const { useScopeStripFit } = await import("../hooks/use-scope-strip-fit.ts");

describe("buildCompactPrefixSteps", () => {
  it("starts with uppercased single grapheme tile and builds clean multi-char prefixes without trailing spaces", () => {
    assert.deepEqual(
      buildCompactPrefixSteps("all").map((step) => ({
        text: step.text,
        singleTile: step.singleTile,
      })),
      [
        { text: "A", singleTile: true },
        { text: "al", singleTile: false },
        { text: "all", singleTile: false },
      ],
    );

    assert.deepEqual(
      buildCompactPrefixSteps("  AI   助手 ").map((step) => step.text),
      ["A", "AI", "AI 助", "AI 助手"],
    );
  });

  it("splits grapheme clusters without breaking emoji", () => {
    assert.deepEqual(
      buildCompactPrefixSteps("🚀核心").map((step) => ({
        text: step.text,
        utf16End: step.utf16End,
        singleTile: step.singleTile,
      })),
      [
        { text: "🚀", utf16End: 2, singleTile: true },
        { text: "🚀核", utf16End: 3, singleTile: false },
        { text: "🚀核心", utf16End: 4, singleTile: false },
      ],
    );
  });

  it("returns fallback question mark for empty labels", () => {
    assert.deepEqual(buildCompactPrefixSteps("   "), [
      { text: "?", utf16End: 0, singleTile: true },
    ]);
  });
});

describe("fitCompactTabLevels", () => {
  it("uses water-filling to expand short names to completion and share remaining space across longer names", () => {
    // 5 synthetic tabs: All (max 31), Core (24/38/48/58), Infra (24/38/48/58/68), Apps (24/38/48/58/68), Archive (24/38)
    // Available 212px, gap 4px (16px total), slack 1px => budget 195px
    const tabs = [
      [24, 28, 31],
      [24, 38, 48, 58],
      [24, 38, 48, 58, 68],
      [24, 38, 48, 58, 68],
      [24, 38],
    ];
    const levels = fitCompactTabLevels({
      available: 212,
      gapPx: 4,
      tabs,
    });
    // Total = 31 + 48 + 38 + 38 + 38 = 193px <= 195px
    assert.deepEqual(levels, [2, 2, 1, 1, 1]);
  });

  it("upgrades narrow affordable steps when remaining budget cannot fit wider tabs", () => {
    const tabs = [
      [24, 27, 30], // narrow English label
      [24, 42, 56], // wider CJK label
      [24, 42, 56],
    ];
    // Budget = 100 - 1 - 8 = 91; base = 72; remaining = 19.
    // Narrow tab takes 27 (+3 -> rem 16), then 30 (+3 -> rem 13).
    // Wider tabs need +18 each (> 13), so narrow tab reaches full name cleanly.
    const levels = fitCompactTabLevels({
      available: 100,
      gapPx: 4,
      tabs,
    });
    assert.deepEqual(levels, [2, 0, 0]);
  });

  it("stays at single-tile level 0 when even minimum tiles overflow available width", () => {
    const levels = fitCompactTabLevels({
      available: 90,
      gapPx: 4,
      tabs: [
        [24, 38],
        [24, 38],
        [24, 38],
        [24, 38],
      ],
    });
    assert.deepEqual(levels, [0, 0, 0, 0]);
  });

  it("caps short names at their full label instead of starving longer names", () => {
    const levels = fitCompactTabLevels({
      available: 180,
      gapPx: 4,
      tabs: [
        [24, 30], // complete at 30
        [24, 38, 48, 58, 68],
        [24, 38], // complete at 38
      ],
    });
    // Budget = 180 - 1 - 8 = 171; 30 + 68 + 38 = 136 <= 171 -> all full!
    assert.deepEqual(levels, [1, 4, 1]);
  });

  it("keeps shrinking strictly monotonic per tab across a 1px drag without ping-ponging", () => {
    const tabs = [
      [24, 28, 31],
      [24, 38, 48, 58],
      [24, 38, 48, 58, 68],
      [24, 38, 48, 58, 68],
      [24, 38],
    ];
    let levels = fitCompactTabLevels({ available: 292, gapPx: 4, tabs });
    for (let available = 291; available >= 130; available -= 1) {
      const spare = compactSpareWidth({ available, gapPx: 4, tabs, levels });
      if (spare < 0) {
        const next = shrinkCompactTabLevels({ available, gapPx: 4, tabs, levels });
        for (let i = 0; i < tabs.length; i += 1) {
          assert.ok(
            (next[i] ?? 0) <= (levels[i] ?? 0),
            `tab ${i} grew from ${levels[i]} to ${next[i]} at ${available}px`,
          );
        }
        levels = next;
      }
      if (available >= 137) {
        assert.ok(
          compactSpareWidth({ available, gapPx: 4, tabs, levels }) >= 0,
          `levels did not fit at ${available}px`,
        );
      }
    }
    assert.deepEqual(levels, [0, 0, 0, 0, 0]);
  });

  it("keeps widening strictly monotonic per tab when initialLevels is supplied", () => {
    const tabs = [
      [24, 28, 31],
      [24, 38, 48, 58],
      [24, 38, 48, 58, 68],
      [24, 38, 48, 58, 68],
      [24, 38],
    ];
    let levels: readonly number[] = [0, 0, 0, 0, 0];
    let anchor = 136;
    for (let available = 137; available <= 300; available += 1) {
      const spare = compactSpareWidth({ available, gapPx: 4, tabs, levels });
      if (
        spare >= COMPACT_GROW_BAND_PX &&
        available >= anchor + COMPACT_GROW_BAND_PX
      ) {
        const next = fitCompactTabLevels({
          available,
          gapPx: 4,
          tabs,
          initialLevels: levels,
        });
        for (let i = 0; i < tabs.length; i += 1) {
          assert.ok(
            (next[i] ?? 0) >= (levels[i] ?? 0),
            `tab ${i} shrank from ${levels[i]} to ${next[i]} at ${available}px`,
          );
        }
        if (next.some((value, index) => value !== levels[index])) {
          anchor = available;
          levels = next;
        }
      }
    }
    assert.deepEqual(levels, [2, 3, 4, 4, 1]);
  });
});

describe("compactSpareWidth", () => {
  const tabs = [
    [24, 38],
    [24, 38],
    [24, 38],
  ];

  it("goes negative once the drawn levels stop fitting", () => {
    // Budget = 100 - 1 - 8 = 91; drawing 38 + 38 + 24 = 100 does not fit.
    assert.equal(
      compactSpareWidth({ available: 100, gapPx: 4, tabs, levels: [1, 1, 0] }),
      -9,
    );
  });

  it("reports the room left while they fit", () => {
    // 24 + 24 + 38 = 86 leaves 5px, which is inside the band.
    assert.equal(
      compactSpareWidth({ available: 100, gapPx: 4, tabs, levels: [0, 0, 1] }),
      5,
    );
  });

  it("clamps a level to the steps that exist", () => {
    // Budget = 100 - 1 - 0 = 99; the only step past the tile is 38.
    assert.equal(
      compactSpareWidth({
        available: 100,
        gapPx: 4,
        tabs: [[24, 38]],
        levels: [7],
      }),
      61,
    );
  });
});

interface MockCompactElement {
  nodeType: number;
  tagName: string;
  children: MockCompactElement[];
  parentNode: MockCompactElement | null;
  style: Record<string, string>;
  attributes: Record<string, string>;
  dataset: Record<string, string>;
  ownerDocument: unknown;
  clientWidth: number;
  scrollWidth: number;
  rectWidth: number;
  firstChild: unknown;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { width: number };
  querySelector(selector: string): MockCompactElement | null;
  querySelectorAll(selector: string): MockCompactElement[];
  appendChild(child: MockCompactElement): MockCompactElement;
  removeChild(child: MockCompactElement): MockCompactElement;
  insertBefore(
    child: MockCompactElement,
    refChild: MockCompactElement | null,
  ): MockCompactElement;
  addEventListener(): void;
  removeEventListener(): void;
}

class MockTextNode {
  readonly nodeType = 3;
  readonly data: string;
  readonly length: number;
  textContent: string;
  parentNode: MockCompactElement | null = null;

  constructor(data: string) {
    this.data = data;
    this.textContent = data;
    this.length = data.length;
  }
}

describe("useScopeStripFit lifecycle and adaptive compact display", () => {
  const globals = globalThis as {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    document?: Document;
    window?: unknown;
    Text?: typeof Text;
    getComputedStyle?: typeof getComputedStyle;
    ResizeObserver?: typeof ResizeObserver;
    requestAnimationFrame?: (cb: FrameRequestCallback) => number;
    cancelAnimationFrame?: (id: number) => void;
  };

  const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
  const prevDocument = globals.document;
  const prevWindow = globals.window;
  const prevText = globals.Text;
  const prevGetComputedStyle = globals.getComputedStyle;
  const prevResizeObserver = globals.ResizeObserver;
  const prevRaf = globals.requestAnimationFrame;
  const prevCancelRaf = globals.cancelAnimationFrame;

  let root: ReturnType<typeof createRoot> | null = null;
  let host: MockCompactElement;
  let doc: Document;
  let boxEl: MockCompactElement;
  let compactProbeEl: MockCompactElement;
  let observerCallback: ResizeObserverCallback | null = null;
  let observedNodes: Set<Element>;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId = 1;

  function makeElement(
    tag: string,
    opts?: {
      clientWidth?: number;
      scrollWidth?: number;
      rectWidth?: number;
      dataset?: Record<string, string>;
      text?: string;
    },
  ): MockCompactElement {
    const textNode =
      opts?.text !== undefined ? new MockTextNode(opts.text) : null;
    const node: MockCompactElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      style: {},
      attributes: {},
      dataset: opts?.dataset ?? {},
      ownerDocument: null,
      clientWidth: opts?.clientWidth ?? 0,
      scrollWidth: opts?.scrollWidth ?? 0,
      rectWidth: opts?.rectWidth ?? 0,
      firstChild: textNode,
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      removeAttribute(name) {
        delete this.attributes[name];
      },
      getBoundingClientRect() {
        return { width: this.rectWidth };
      },
      querySelector(selector) {
        const attr = selector.slice(1, -1);
        for (const child of this.children) {
          if (attr in child.attributes) return child;
        }
        return null;
      },
      querySelectorAll(selector) {
        const attr = selector.slice(1, -1);
        return this.children.filter((child) => attr in child.attributes);
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentNode = null;
        return child;
      },
      insertBefore(child, refChild) {
        const index = refChild ? this.children.indexOf(refChild) : -1;
        if (index >= 0) this.children.splice(index, 0, child);
        else this.children.push(child);
        child.parentNode = this;
        return child;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    node.ownerDocument = doc;
    return node;
  }

  beforeEach(() => {
    rafQueue = new Map();
    nextRafId = 1;
    observedNodes = new Set();
    observerCallback = null;

    class FakeHTMLIFrameElement {}
    const fakeWindow = {
      event: undefined,
      HTMLIFrameElement: FakeHTMLIFrameElement,
    };

    doc = {
      createElement: (tag: string) =>
        makeElement(tag) as unknown as HTMLElement,
      createTextNode: (text: string) =>
        new MockTextNode(text) as unknown as Text,
      createRange: () => {
        let currentNode: MockTextNode | null = null;
        let end = 0;
        return {
          setStart(node: MockTextNode) {
            currentNode = node;
          },
          setEnd(_node: MockTextNode, offset: number) {
            end = offset;
          },
          getBoundingClientRect() {
            const slice = currentNode?.data.slice(0, end) ?? "";
            let width = 0;
            for (const ch of slice) {
              width += /[\u4e00-\u9fff]/.test(ch) ? 10 : 5;
            }
            return { width };
          },
        };
      },
      addEventListener() {},
      removeEventListener() {},
      activeElement: null,
      HTMLIFrameElement: FakeHTMLIFrameElement,
      defaultView: fakeWindow,
      body: null as unknown as HTMLElement,
    } as unknown as Document;

    (doc as { body: HTMLElement }).body = makeElement(
      "body",
    ) as unknown as HTMLElement;

    boxEl = makeElement("div", { clientWidth: 170 });
    compactProbeEl = makeElement("div");

    const tileProbe = makeElement("span", { rectWidth: 24 });
    tileProbe.setAttribute("data-probe-tile", "");
    const pillProbe = makeElement("span", { rectWidth: 18 });
    pillProbe.setAttribute("data-probe-pill-chrome", "");
    compactProbeEl.appendChild(tileProbe);
    compactProbeEl.appendChild(pillProbe);

    const textAll = makeElement("span", {
      dataset: { probeCompactText: "__all__" },
      text: "All",
    });
    textAll.setAttribute("data-probe-compact-text", "__all__");
    const textCore = makeElement("span", {
      dataset: { probeCompactText: "grp_core" },
      text: "核心模块",
    });
    textCore.setAttribute("data-probe-compact-text", "grp_core");
    const textInfra = makeElement("span", {
      dataset: { probeCompactText: "grp_infra" },
      text: "工具与基建",
    });
    textInfra.setAttribute("data-probe-compact-text", "grp_infra");
    compactProbeEl.appendChild(textAll);
    compactProbeEl.appendChild(textCore);
    compactProbeEl.appendChild(textInfra);

    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.document = doc;
    globals.window = fakeWindow;
    globals.Text = MockTextNode as unknown as typeof Text;
    globals.getComputedStyle = ((el: MockCompactElement) => ({
      maxWidth: "144px",
      columnGap: el === compactProbeEl ? "4px" : "0px",
    })) as unknown as typeof getComputedStyle;
    globals.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe(node: Element) {
        observedNodes.add(node);
      }
      unobserve(node: Element) {
        observedNodes.delete(node);
      }
      disconnect() {
        observedNodes.clear();
      }
    } as unknown as typeof ResizeObserver;
    globals.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    globals.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id);
    };

    host = makeElement("div");
    doc.body.appendChild(host as unknown as Node);
    root = createRoot(host as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root !== null) {
      const toUnmount = root;
      root = null;
      await act(async () => {
        toUnmount.unmount();
      });
    }
    globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
    globals.document = prevDocument;
    globals.window = prevWindow;
    globals.Text = prevText;
    globals.getComputedStyle = prevGetComputedStyle;
    globals.ResizeObserver = prevResizeObserver;
    globals.requestAnimationFrame = prevRaf;
    globals.cancelAnimationFrame = prevCancelRaf;
  });

  it("computes multi-char prefixes on mount and re-fits on resize and on new tabs", async () => {
    const holder: { fit: ReturnType<typeof useScopeStripFit> | null } = {
      fit: null,
    };
    const baseTabs = [
      { key: "__all__", label: "All" },
      { key: "grp_core", label: "核心模块" },
      { key: "grp_infra", label: "工具与基建" },
    ];

    function Probe({
      tabs,
      fullNames = false,
    }: {
      readonly tabs: readonly { readonly key: string; readonly label: string }[];
      readonly fullNames?: boolean;
    }) {
      const boxRef = {
        current: boxEl as unknown as HTMLElement,
      } as RefObject<HTMLElement | null>;
      const compactProbeRef = {
        current: compactProbeEl as unknown as HTMLElement,
      } as RefObject<HTMLElement | null>;
      holder.fit = useScopeStripFit({
        box: boxRef,
        compactProbe: compactProbeRef,
        tabs,
        fullNames,
      });
      return createElement("div");
    }

    await act(async () => {
      root?.render(createElement(Probe, { tabs: baseTabs }));
    });

    const readFit = () => {
      assert.ok(holder.fit);
      return holder.fit;
    };

    const initialFit = readFit();
    // Available 170 - 1 - 8 = 161: All(33), 核心模块(58), 工具与基建(58) => 149 <= 161
    assert.deepEqual(initialFit.get("__all__"), {
      text: "All",
      singleTile: false,
    });
    assert.deepEqual(initialFit.get("grp_core"), {
      text: "核心模块",
      singleTile: false,
    });
    assert.deepEqual(initialFit.get("grp_infra"), {
      text: "工具与基建",
      singleTile: false,
    });
    // The strip's own width and the hidden probe, and nothing that is drawn.
    assert.equal(observedNodes.size, 2);

    // Narrow down to 112px so prefixes shrink gracefully rather than overflowing.
    await act(async () => {
      boxEl.clientWidth = 112;
      observerCallback?.([], {} as ResizeObserver);
      for (const cb of [...rafQueue.values()]) cb(16);
      rafQueue.clear();
    });

    const shrunkFit = readFit();
    // Available 112 - 1 - 8 = 103; base tiles = 72; remaining = 31.
    // All grows to "Al" (+4->28, rem 27), then "All" (+5->33, rem 22);
    // grp_core grows to "核心" (+14->38, rem 8), grp_infra stays at "工" (24)
    assert.deepEqual(shrunkFit.get("__all__"), {
      text: "All",
      singleTile: false,
    });
    assert.deepEqual(shrunkFit.get("grp_core"), {
      text: "核心",
      singleTile: false,
    });
    assert.deepEqual(shrunkFit.get("grp_infra"), {
      text: "工",
      singleTile: true,
    });

    // One pixel over the budget shrinks strictly monotonically without shuffling
    // other tabs, and remembers the width that forced the shrink.
    await act(async () => {
      boxEl.clientWidth = 103;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("__all__"), {
      text: "All",
      singleTile: false,
    });
    assert.deepEqual(readFit().get("grp_core"), {
      text: "核",
      singleTile: true,
    });

    // Shrink All down to "Al" at 89px.
    await act(async () => {
      boxEl.clientWidth = 89;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("__all__"), {
      text: "Al",
      singleTile: false,
    });

    // Wobbling back inside COMPACT_GROW_BAND_PX (12px) does not allocate
    // anything new.
    for (const width of [92, 96, 100]) {
      await act(async () => {
        boxEl.clientWidth = width;
        observerCallback?.([], {} as ResizeObserver);
      });
      assert.deepEqual(
        readFit().get("__all__"),
        { text: "Al", singleTile: false },
        `all badge changed at ${width}px`,
      );
      assert.deepEqual(
        readFit().get("grp_core"),
        { text: "核", singleTile: true },
        `core badge changed at ${width}px`,
      );
    }

    // A full band wider than the width of that decision grows monotonically
    // (narrowest unfinished tile "核" first, then "Al" -> "All" on next band).
    await act(async () => {
      boxEl.clientWidth = 101;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("grp_core"), {
      text: "核心",
      singleTile: false,
    });
    assert.deepEqual(readFit().get("__all__"), {
      text: "Al",
      singleTile: false,
    });

    // Next band (113px): "工" (24px) is narrower than "Al" (28px), so "工" -> "工具" first.
    await act(async () => {
      boxEl.clientWidth = 113;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("grp_infra"), {
      text: "工具",
      singleTile: false,
    });

    // Next band (125px): "Al" grows to "All".
    await act(async () => {
      boxEl.clientWidth = 125;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("__all__"), {
      text: "All",
      singleTile: false,
    });

    // Widen again: every badge grows back to its full name.
    await act(async () => {
      boxEl.clientWidth = 280;
      observerCallback?.([], {} as ResizeObserver);
    });
    assert.deepEqual(readFit().get("grp_infra"), {
      text: "工具与基建",
      singleTile: false,
    });

    // A renamed group is measured again without a resize.
    await act(async () => {
      boxEl.clientWidth = 170;
      observerCallback?.([], {} as ResizeObserver);
    });
    await act(async () => {
      root?.render(
        createElement(Probe, {
          tabs: [
            { key: "__all__", label: "All" },
            { key: "grp_core", label: "核心模块" },
            { key: "grp_infra", label: "Infra" },
          ],
        }),
      );
    });
    assert.deepEqual(readFit().get("grp_infra"), {
      text: "Infra",
      singleTile: false,
    });
  });

  it("pins every badge to its whole name when names are asked for", async () => {
    const holder: { fit: ReturnType<typeof useScopeStripFit> | null } = {
      fit: null,
    };
    const baseTabs = [
      { key: "__all__", label: "All" },
      { key: "grp_core", label: "核心模块" },
      { key: "grp_infra", label: "工具与基建" },
    ];

    function Probe() {
      const boxRef = {
        current: boxEl as unknown as HTMLElement,
      } as RefObject<HTMLElement | null>;
      const compactProbeRef = {
        current: compactProbeEl as unknown as HTMLElement,
      } as RefObject<HTMLElement | null>;
      holder.fit = useScopeStripFit({
        box: boxRef,
        compactProbe: compactProbeRef,
        tabs: baseTabs,
        fullNames: true,
      });
      return createElement("div");
    }

    await act(async () => {
      root?.render(createElement(Probe));
    });

    const readFit = () => {
      assert.ok(holder.fit);
      return holder.fit;
    };

    // A width that would shorten the badges to single tiles keeps the names.
    await act(async () => {
      boxEl.clientWidth = 112;
      observerCallback?.([], {} as ResizeObserver);
      for (const cb of [...rafQueue.values()]) cb(16);
      rafQueue.clear();
    });

    assert.deepEqual(readFit().get("__all__"), {
      text: "All",
      singleTile: false,
    });
    assert.deepEqual(readFit().get("grp_core"), {
      text: "核心模块",
      singleTile: false,
    });
    assert.deepEqual(readFit().get("grp_infra"), {
      text: "工具与基建",
      singleTile: false,
    });

    // Narrower still: nothing shortens, the strip scrolls instead.
    await act(async () => {
      boxEl.clientWidth = 60;
      observerCallback?.([], {} as ResizeObserver);
      for (const cb of [...rafQueue.values()]) cb(16);
      rafQueue.clear();
    });
    assert.deepEqual(readFit().get("grp_infra"), {
      text: "工具与基建",
      singleTile: false,
    });
  });
});
