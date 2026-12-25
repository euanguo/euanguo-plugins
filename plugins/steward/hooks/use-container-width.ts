import { useEffect, useState, type RefObject } from "react";

/**
 * Tracks the live pixel width of a container element with `ResizeObserver`
 * (falling back to window resize). Used for container-relative adaptive
 * layouts such as the docked-vs-drawer inspector breakpoint.
 */
export function useContainerWidth(
  ref: RefObject<HTMLElement | null>,
): number {
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      setWidth((prev) => (Math.abs(prev - next) < 1 ? prev : next));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    if (typeof window === "undefined") return;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref]);

  return width;
}
