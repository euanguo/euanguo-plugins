const HEADER_BTN_ATTR = "data-poteto-guide-header-btn";
const FLEX_HOST_ATTR = "data-poteto-guide-flex";

const RIGHT_PANEL_LABEL_RE =
  /^(?:show|hide)\s+right\s+panel|^(?:打开|显示|隐藏|关闭)(?:右侧?面板|右栏|侧边栏)/i;
const LEFT_SIDEBAR_LABEL_RE = /^toggle\s+sidebar|左侧栏|导航栏/i;

function isVisibleButton(el: HTMLButtonElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function findRightPanelToggleAnchor(): HTMLButtonElement | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
  ).filter((btn) => {
    if (btn.hasAttribute(HEADER_BTN_ATTR)) return false;
    const label = btn.getAttribute("aria-label")?.trim() ?? "";
    if (!label || LEFT_SIDEBAR_LABEL_RE.test(label)) return false;
    if (!RIGHT_PANEL_LABEL_RE.test(label)) return false;
    return isVisibleButton(btn);
  });

  if (candidates.length === 0) return null;

  // Prefer the rightmost visible top-corner toggle (supports split panes and open right panels).
  candidates.sort((a, b) => {
    const ar = a.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    if (Math.abs(br.right - ar.right) > 1) return br.right - ar.right;
    return ar.top - br.top;
  });

  return candidates[0] ?? null;
}

function createPotetoSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("d", "M4 19.5A2.5 2.5 0 0 1 6.5 17H20");
  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("d", "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z");
  const star = document.createElementNS(ns, "polygon");
  star.setAttribute(
    "points",
    "12.5 6.5 14 9.5 17 10 14.75 12 15.25 15 12.5 13.5 9.75 15 10.25 12 8 10 11 9.5 12.5 6.5",
  );

  svg.append(p1, p2, star);
  return svg;
}

function ensureFlexParent(parent: HTMLElement): boolean {
  const style = window.getComputedStyle(parent);
  if (style.display === "flex" || style.display === "inline-flex") {
    return false;
  }
  parent.setAttribute(FLEX_HOST_ATTR, "true");
  return true;
}

export function mountTopRightEntry(options: {
  signal: AbortSignal;
  onActivate: () => void;
}): () => void {
  const { signal, onActivate } = options;

  let button: HTMLButtonElement | null = null;
  let flexHost: HTMLElement | null = null;
  let rafId: number | null = null;
  let disposed = false;

  const clearFlexHost = () => {
    if (flexHost) {
      flexHost.removeAttribute(FLEX_HOST_ATTR);
      flexHost = null;
    }
  };

  const detach = () => {
    if (button && button.parentElement) {
      button.remove();
    }
    clearFlexHost();
  };

  const getOrCreateButton = (): HTMLButtonElement => {
    if (button) return button;
    const el = document.createElement("button");
    el.type = "button";
    el.setAttribute(HEADER_BTN_ATTR, "true");
    el.setAttribute("aria-label", "Poteto 速查");
    el.setAttribute("title", "Poteto 速查");
    el.appendChild(createPotetoSvg());
    el.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      },
      { signal },
    );
    button = el;
    return el;
  };

  const sync = () => {
    rafId = null;
    if (disposed || signal.aborted) return;

    const anchor = findRightPanelToggleAnchor();
    const parent = anchor?.parentElement ?? null;
    if (!anchor || !parent) {
      detach();
      return;
    }

    const btn = getOrCreateButton();
    if (btn.parentElement === parent && btn.nextElementSibling === anchor) {
      return;
    }

    if (flexHost && flexHost !== parent) {
      clearFlexHost();
    }
    if (ensureFlexParent(parent)) {
      flexHost = parent;
    }
    parent.insertBefore(btn, anchor);
  };

  const scheduleSync = () => {
    if (disposed || signal.aborted || rafId !== null) return;
    rafId = window.requestAnimationFrame(sync);
  };

  const observer = new MutationObserver((mutations) => {
    if (disposed || signal.aborted) return;
    for (const m of mutations) {
      const target = m.target;
      if (target instanceof Element && target.closest(`[${HEADER_BTN_ATTR}]`)) {
        continue;
      }
      scheduleSync();
      return;
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-label"],
  });

  window.addEventListener("resize", scheduleSync, { signal });
  window.addEventListener("popstate", scheduleSync, { signal });

  sync();

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    detach();
    button = null;
  };

  signal.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}
