export interface KeyTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly closest?: (selector: string) => unknown;
}

export interface KeyContainerLike {
  readonly contains?: (node: unknown) => boolean;
}

export interface EscapeEventLike {
  readonly key: string;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly target?: EventTarget | KeyTargetLike | null;
  readonly currentTarget?: EventTarget | KeyContainerLike | null;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation?: () => void;
}

const PORTALED_OVERLAY_SELECTOR =
  '[data-bb-portaled-overlay], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

const FLOATING_POPUP_SELECTOR =
  '[data-bb-portaled-overlay], [data-radix-popper-content-wrapper], [role="menu"], [role="listbox"], [role="alertdialog"]';

const COMMENT_REDIRECT_EXCLUDE_SELECTOR =
  'button, a, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-bb-portaled-overlay], [data-radix-popper-content-wrapper]';

function matchesSelector(target: EventTarget | KeyTargetLike | null | undefined, selector: string): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as KeyTargetLike;
  if (typeof el.closest !== "function") return false;
  return Boolean(el.closest(selector));
}

function isOutsideCurrentTarget(
  event: Pick<EscapeEventLike, "target" | "currentTarget">,
  explicitTarget?: EventTarget | KeyTargetLike | null,
): boolean {
  const target = explicitTarget !== undefined ? explicitTarget : event.target;
  if (!target || !event.currentTarget || typeof event.currentTarget !== "object") {
    return false;
  }
  const container = event.currentTarget as KeyContainerLike;
  if (typeof container.contains !== "function") return false;
  return !container.contains(target);
}

export function isEditableElement(target: EventTarget | KeyTargetLike | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as KeyTargetLike;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return matchesSelector(
    el,
    'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]',
  );
}

export function isImeEvent(event: Pick<EscapeEventLike, "isComposing" | "keyCode">): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229;
}

/**
 * Guard drill-in views (`StewardItemPane`, inline panel search) so pressing
 * `Escape` returns to the panel/list root instead of bubbling into BB's global
 * `"Back to app"` handler, while never hijacking Escape from portaled overlays
 * or active/post-composition IME sessions.
 */
export function interceptPanelEscape(
  event: EscapeEventLike,
  onBack: () => void,
): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented || isImeEvent(event)) return false;
  if (isOutsideCurrentTarget(event)) return false;
  if (matchesSelector(event.target, PORTALED_OVERLAY_SELECTOR)) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  onBack();
  return true;
}

const INACTIVE_OVERLAY_SELECTOR =
  '[inert], [aria-hidden="true"], [data-state="closed"], [hidden]';
const DOCUMENT_POSITION_FOLLOWING = 4;

function isInactiveOverlayElement(el: Element): boolean {
  const anyEl = el as unknown as {
    hasAttribute?: (name: string) => boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  if (typeof anyEl.hasAttribute === "function") {
    if (anyEl.hasAttribute("inert") || anyEl.hasAttribute("hidden")) return true;
  }
  if (typeof anyEl.getAttribute === "function") {
    if (anyEl.getAttribute("aria-hidden") === "true") return true;
    if (anyEl.getAttribute("data-state") === "closed") return true;
  }
  if (typeof anyEl.closest === "function") {
    try {
      if (anyEl.closest(INACTIVE_OVERLAY_SELECTOR)) return true;
    } catch {
      // Ignore malformed mock DOMs.
    }
  }
  return false;
}

function isVisibleOverlayElement(el: Element): boolean {
  if (isInactiveOverlayElement(el)) return false;
  const anyEl = el as unknown as {
    getBoundingClientRect?: () => { readonly width: number; readonly height: number };
    ownerDocument?: Document | null;
  };
  if (typeof anyEl.getBoundingClientRect !== "function") return true;
  const rect = anyEl.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  const doc =
    anyEl.ownerDocument ??
    (typeof document !== "undefined" ? document : null);
  const win =
    doc?.defaultView ??
    (typeof window !== "undefined"
      ? (window as unknown as Window)
      : null);
  if (win && typeof win.getComputedStyle === "function") {
    try {
      const style = win.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) {
        return false;
      }
    } catch {
      // Ignore mock elements without a full style engine.
    }
  }
  return true;
}

function containsSafe(parent: Element, child: Element): boolean {
  const fn = (parent as unknown as { contains?: (node: unknown) => boolean })
    .contains;
  if (typeof fn !== "function") return false;
  try {
    return fn.call(parent, child);
  } catch {
    return false;
  }
}

/**
 * DOM-order stacking check: only overlays mounted AFTER the guard container
 * are considered "above" it. Minimal test doubles without
 * `compareDocumentPosition` fall back to treating active visible overlays as
 * above for compatibility.
 */
function isMountedAfterContainer(
  container: Element,
  candidate: Element,
): boolean {
  const anyContainer = container as unknown as {
    compareDocumentPosition?: (other: Node) => number;
  };
  if (typeof anyContainer.compareDocumentPosition !== "function") {
    return true;
  }
  try {
    const position = anyContainer.compareDocumentPosition(
      candidate as unknown as Node,
    );
    return (position & DOCUMENT_POSITION_FOLLOWING) !== 0;
  } catch {
    return true;
  }
}

function isOverlayAboveContainer(
  container: Element,
  candidate: Element,
): boolean {
  if (candidate === container) return false;
  if (containsSafe(candidate, container)) return false;
  if (containsSafe(container, candidate)) return false;
  if (!isVisibleOverlayElement(candidate)) return false;
  return isMountedAfterContainer(container, candidate);
}

/**
 * Checks whether an ACTIVE portaled dropdown/listbox/dialog sits *above*
 * `container`:
 * - ignores closed/hidden/inert persistent drawers (`inert`,
 *   `aria-hidden="true"`, `data-state="closed"`, `hidden`, `visibility:hidden`,
 *   `display:none`, zero-rect);
 * - ignores ancestor/descendant relationships;
 * - respects DOM stacking order via `compareDocumentPosition` so an underlying
 *   Vaul drawer/sibling mounted before the active dialog never disables its
 *   Escape guard.
 */
export function hasPortaledOverlayAbove(
  container: Element | null,
  doc: Document = document,
): boolean {
  if (!container) return false;
  const popups = Array.from(doc.querySelectorAll(FLOATING_POPUP_SELECTOR));
  for (const el of popups) {
    if (isOverlayAboveContainer(container, el)) return true;
  }
  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"]'));
  for (const dlg of dialogs) {
    if (!isOverlayAboveContainer(container, dlg)) continue;
    if ((dlg.textContent ?? "").trim().length > 0) return true;
  }
  return false;
}

/**
 * Resolves the top-most ACTIVE portaled dialog/alertdialog in document order.
 * Used by `ConfirmDeleteDialog` Escape guards whose bb-ui wrapper does not
 * forward a content ref.
 */
export function resolveTopmostActiveDialog(
  doc: Document | null =
    typeof document !== "undefined" ? document : null,
): Element | null {
  if (!doc) return null;
  let top: Element | null = null;
  const dialogs = Array.from(
    doc.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
  );
  for (const dlg of dialogs) {
    if (!isVisibleOverlayElement(dlg)) continue;
    if ((dlg.textContent ?? "").trim().length === 0) continue;
    top = dlg;
  }
  return top;
}

export const DEFERRED_OVERLAY_OPEN_DELAY_MS = 60;

export interface OverlayTimerRef {
  current: number | null;
}

/**
 * Defers opening a modal dialog until the underlying Vaul drawer / menu close
 * animation settles (60ms) so stacked `z-50` portals never swallow the click
 * or bury the dialog. Call `cancelDeferredOverlayOpen` on unmount.
 */
export function scheduleDeferredOverlayOpen(
  timerRef: OverlayTimerRef,
  callback: () => void,
  delayMs: number = DEFERRED_OVERLAY_OPEN_DELAY_MS,
): void {
  if (typeof window === "undefined") {
    callback();
    return;
  }
  if (timerRef.current !== null) {
    window.clearTimeout(timerRef.current);
  }
  timerRef.current = window.setTimeout(() => {
    timerRef.current = null;
    callback();
  }, delayMs);
}

export function cancelDeferredOverlayOpen(timerRef: OverlayTimerRef): void {
  if (timerRef.current === null) return;
  if (typeof window !== "undefined") {
    window.clearTimeout(timerRef.current);
  }
  timerRef.current = null;
}

/**
 * Registers a native `window` capture-phase `Escape` interceptor so right-panel
 * drill-in views and Steward modals intercept `Escape` *before* BB's global
 * `"Back to app"` window listener navigates away from `/plugins/steward`.
 */
export type EscapeGuardContainer =
  | Element
  | null
  | (() => Element | null);

export function attachWindowEscapeGuard(
  container: EscapeGuardContainer,
  onBack: () => void,
  options?: { readonly requireFocusInside?: boolean },
): () => void {
  if (typeof window === "undefined") return () => {};
  const requireFocusInside = options?.requireFocusInside ?? false;

  const resolveContainer = (): Element | null => {
    const resolved = typeof container === "function" ? container() : container;
    return resolved ?? null;
  };

  const handler = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (event.defaultPrevented || isImeEvent(event)) return;
    // Resolve lazily at keydown time so compact/mobile drawers that mount
    // their content asynchronously still receive overlay/focus checks.
    const currentContainer = resolveContainer();
    if (currentContainer && !currentContainer.isConnected) return;
    if (currentContainer && hasPortaledOverlayAbove(currentContainer)) return;
    if (requireFocusInside && currentContainer) {
      const targetNode = event.target instanceof Node ? event.target : null;
      const activeNode = document.activeElement;
      const insideTarget = targetNode ? currentContainer.contains(targetNode) : false;
      const insideActive = activeNode ? currentContainer.contains(activeNode) : false;
      if (!insideTarget && !insideActive) return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    onBack();
  };

  window.addEventListener("keydown", handler, true);
  return () => {
    window.removeEventListener("keydown", handler, true);
  };
}

/**
 * Returns `1` / `-1` for `⌥⌘↑` / `⌥⌘↓` (or `Alt+Ctrl+↑/↓`) item stepping chords.
 */
export function parseItemStepChord(event: EscapeEventLike): -1 | 1 | null {
  if (!event.altKey || !(event.metaKey || event.ctrlKey)) return null;
  if (event.key === "ArrowUp") return -1;
  if (event.key === "ArrowDown") return 1;
  return null;
}

/**
 * Detects whether a keydown inside `StewardItemPane` is a printable character
 * that should redirect focus to the bottom comment textarea.
 */
export function shouldRedirectTypingToComment(
  event: EscapeEventLike,
  target: EventTarget | KeyTargetLike | null,
): boolean {
  if (event.defaultPrevented || isImeEvent(event)) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key === " ") return false;
  if (isOutsideCurrentTarget(event, target)) return false;
  if (isEditableElement(target)) return false;
  if (matchesSelector(target, COMMENT_REDIRECT_EXCLUDE_SELECTOR)) return false;
  return event.key.length === 1;
}
