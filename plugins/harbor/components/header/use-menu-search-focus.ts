import {
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

const POINTER_MOVE_THRESHOLD_PX = 3;
const TYPING_HOVER_GUARD_MS = 400;

interface PointerPoint {
  readonly x: number;
  readonly y: number;
}

type FocusRegion = "search" | "item" | "action" | null;

function menuItemsOf(container: HTMLElement | null): HTMLElement[] {
  if (container === null) return [];
  return [
    ...container.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([data-disabled])',
    ),
  ];
}

function hasPointerMoved(
  previous: PointerPoint | null,
  x: number,
  y: number,
): boolean {
  if (previous === null) return false;
  return (
    Math.abs(x - previous.x) > POINTER_MOVE_THRESHOLD_PX ||
    Math.abs(y - previous.y) > POINTER_MOVE_THRESHOLD_PX
  );
}

/**
 * The focus contract every searchable Harbor menu shares.
 *
 * Radix's `MenuItem` returns focus to the menu content on pointer leave, which
 * yanks it out of the search field when a filtered row reflows under the
 * pointer. This hook keeps focus where keyboard navigation put it, moves
 * ArrowUp off the first row back into the search field, and ignores the hover
 * burst that happens while the user is still typing.
 */
export function useMenuSearchFocus({
  open,
  hasSearch,
  useTouchSizing,
  onClose,
}: {
  readonly open: boolean;
  readonly hasSearch: boolean;
  readonly useTouchSizing: boolean;
  readonly onClose?: () => void;
}) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [keyboardRowNav, setKeyboardRowNav] = useState(false);
  const keyboardNavRef = useRef(false);
  const lastTypingAtRef = useRef(0);
  const lastPointerRef = useRef<PointerPoint | null>(null);
  const focusedRegionRef = useRef<FocusRegion>(null);
  const lastKeyboardItemRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setKeyboardRowNav(false);
      keyboardNavRef.current = false;
      lastPointerRef.current = null;
      focusedRegionRef.current = null;
      lastKeyboardItemRef.current = null;
      return;
    }
    if (hasSearch && !useTouchSizing) {
      keyboardNavRef.current = true;
      focusedRegionRef.current = "search";
      const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [hasSearch, open, useTouchSizing]);

  useEffect(() => {
    if (!open) return;
    const listEl = listRef.current;
    const contentEl = listEl?.closest<HTMLElement>('[role="menu"]') ?? null;
    if (contentEl === null) return;

    const restoreFocusIfStolen = (event: globalThis.FocusEvent) => {
      if (event.target !== contentEl) return;
      if (
        focusedRegionRef.current === "search" &&
        searchInputRef.current !== null
      ) {
        searchInputRef.current.focus({ preventScroll: true });
        return;
      }
      if (
        focusedRegionRef.current === "item" &&
        keyboardNavRef.current &&
        lastKeyboardItemRef.current?.isConnected === true
      ) {
        lastKeyboardItemRef.current.focus({ preventScroll: true });
      }
    };

    const handleContentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.target === searchInputRef.current) return;
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End" &&
        event.key !== "PageUp" &&
        event.key !== "PageDown"
      ) {
        return;
      }
      if (event.key === "ArrowUp" && searchInputRef.current !== null) {
        const items = menuItemsOf(listEl);
        if (document.activeElement === items[0]) {
          event.preventDefault();
          event.stopPropagation();
          keyboardNavRef.current = true;
          setKeyboardRowNav(false);
          focusedRegionRef.current = "search";
          lastKeyboardItemRef.current = null;
          searchInputRef.current.focus();
          return;
        }
      }
      keyboardNavRef.current = true;
      setKeyboardRowNav(true);
    };

    contentEl.addEventListener("keydown", handleContentKeyDown, { capture: true });
    contentEl.addEventListener("focusin", restoreFocusIfStolen);
    return () => {
      contentEl.removeEventListener("keydown", handleContentKeyDown, {
        capture: true,
      });
      contentEl.removeEventListener("focusin", restoreFocusIfStolen);
    };
  }, [open]);

  const focusMenuItem = useCallback((target: HTMLElement | undefined) => {
    if (target === undefined) return;
    keyboardNavRef.current = true;
    setKeyboardRowNav(true);
    focusedRegionRef.current = "item";
    lastKeyboardItemRef.current = target;
    target.focus();
  }, []);

  const noteTyping = useCallback(() => {
    lastTypingAtRef.current = Date.now();
    keyboardNavRef.current = true;
  }, []);

  const onSearchFocus = useCallback(() => {
    focusedRegionRef.current = "search";
    setKeyboardRowNav(false);
  }, []);

  const onSearchChange = useCallback(() => {
    noteTyping();
  }, [noteTyping]);

  const onSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = menuItemsOf(listRef.current);
        if (items.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        focusMenuItem(event.key === "ArrowDown" ? items[0] : items.at(-1));
        return;
      }
      keyboardNavRef.current = true;
      noteTyping();
      event.stopPropagation();
    },
    [focusMenuItem, noteTyping, onClose],
  );

  const onListFocusCapture = useCallback((event: FocusEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.getAttribute("role") === "menuitem") {
      focusedRegionRef.current = "item";
      lastKeyboardItemRef.current = target;
      return;
    }
    if (target.closest('[role="menuitem"]') !== null) {
      focusedRegionRef.current = "action";
    }
  }, []);

  const onListPointerMoveCapture = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const moved = hasPointerMoved(
        lastPointerRef.current,
        event.clientX,
        event.clientY,
      );
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      const searchFocused =
        searchInputRef.current !== null &&
        document.activeElement === searchInputRef.current;
      const withinTypingBurst =
        Date.now() - lastTypingAtRef.current < TYPING_HOVER_GUARD_MS;
      if (
        searchFocused ||
        withinTypingBurst ||
        (keyboardNavRef.current && !moved)
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      keyboardNavRef.current = false;
      setKeyboardRowNav(false);
      lastKeyboardItemRef.current = null;
    },
    [],
  );

  return {
    searchInputRef: searchInputRef as RefObject<HTMLInputElement | null>,
    listRef: listRef as RefObject<HTMLDivElement | null>,
    keyboardRowNav,
    focusMenuItem,
    noteTyping,
    onSearchFocus,
    onSearchChange,
    onSearchKeyDown,
    onListFocusCapture,
    onListPointerMoveCapture,
  } as const;
}
