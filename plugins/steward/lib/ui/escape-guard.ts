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
 * Guard right-panel drill-down views (`StewardItemPane`, `StewardSettingsView`,
 * inline panel search) so pressing `Escape` returns to the panel root instead of
 * bubbling into BB's global `"Back to app"` handler, while never hijacking
 * Escape from portaled overlays or active/post-composition IME sessions.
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

/**
 * Checks whether a portaled dropdown/listbox/dialog sits *above* `container`
 * (ignoring any ancestor mobile drawer `[role="dialog"]` that wraps `container`).
 */
export function hasPortaledOverlayAbove(
  container: Element | null,
  doc: Document = document,
): boolean {
  if (!container) return false;
  const popups = doc.querySelectorAll(FLOATING_POPUP_SELECTOR);
  for (const el of popups) {
    if (el === container || el.contains(container)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }
  const dialogs = doc.querySelectorAll('[role="dialog"]');
  for (const dlg of dialogs) {
    if (dlg === container || dlg.contains(container)) continue;
    if (container.contains(dlg)) continue;
    const rect = dlg.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && (dlg.textContent ?? "").trim().length > 0) {
      return true;
    }
  }
  return false;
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
