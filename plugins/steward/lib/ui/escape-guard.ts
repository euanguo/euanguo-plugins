export interface EscapeEventLike {
  readonly key: string;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface KeyTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly closest?: (selector: string) => unknown;
}

export function isEditableElement(target: EventTarget | KeyTargetLike | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as KeyTargetLike;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]'),
    );
  }
  return false;
}

/**
 * Guard right-panel drill-down views (`StewardItemPane`, `StewardSettingsView`,
 * inline panel search) so pressing `Escape` returns to the panel root instead of
 * bubbling into BB's global `"Back to app"` handler.
 */
export function interceptPanelEscape(
  event: EscapeEventLike,
  onBack: () => void,
): boolean {
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented || event.isComposing) return false;
  event.preventDefault();
  event.stopPropagation();
  onBack();
  return true;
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
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isEditableElement(target)) return false;
  return event.key.length === 1;
}
