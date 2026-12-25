import { useCallback, useEffect, useRef, useState } from "react";

export type ContainerWidthCallbackRef = (node: HTMLElement | null) => void;

function measureContainerWidth(element: HTMLElement): number {
  try {
    const raw = element.getBoundingClientRect().width;
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw;
  } catch {
    return 0;
  }
}

export interface ObserveContainerWidthOptions {
  readonly resizeObserver?: typeof ResizeObserver | null;
  readonly windowRef?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

/**
 * Pure observer contract behind `useContainerWidth`. Attaches immediately to a
 * late-mounted element and reports the measured width on attach + resize.
 */
export function observeContainerWidth(
  element: HTMLElement | null,
  onWidth: (width: number) => void,
  options?: ObserveContainerWidthOptions,
): () => void {
  if (!element) return () => {};
  let active = true;
  const measure = () => {
    if (!active) return;
    onWidth(measureContainerWidth(element));
  };
  measure();
  const ResizeObserverCtor =
    options?.resizeObserver !== undefined
      ? options.resizeObserver
      : typeof ResizeObserver !== "undefined"
        ? ResizeObserver
        : null;
  if (ResizeObserverCtor) {
    const observer = new ResizeObserverCtor(() => measure());
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
    };
  }
  const win =
    options?.windowRef !== undefined
      ? options.windowRef
      : typeof window !== "undefined"
        ? window
        : null;
  if (!win) {
    return () => {
      active = false;
    };
  }
  win.addEventListener("resize", measure);
  return () => {
    active = false;
    win.removeEventListener("resize", measure);
  };
}

/**
 * Tracks the live pixel width of a container element with `ResizeObserver`
 * (falling back to window resize). Returns a stable callback ref so elements
 * that mount on a later render (after a loading skeleton / cold-start branch)
 * attach cleanly instead of leaving `width` stuck at 0.
 */
export function useContainerWidth(): [ContainerWidthCallbackRef, number] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const activeElementRef = useRef<HTMLElement | null>(null);

  const callbackRef = useCallback<ContainerWidthCallbackRef>((node) => {
    activeElementRef.current = node;
    setElement(node);
    const nextWidth = node ? measureContainerWidth(node) : 0;
    setWidth((prev) => (Math.abs(prev - nextWidth) < 1 ? prev : nextWidth));
  }, []);

  useEffect(() => {
    if (!element) return;
    return observeContainerWidth(element, (nextWidth) => {
      if (activeElementRef.current !== element) return;
      setWidth((prev) =>
        Math.abs(prev - nextWidth) < 1 ? prev : nextWidth,
      );
    });
  }, [element]);

  return [callbackRef, width];
}
