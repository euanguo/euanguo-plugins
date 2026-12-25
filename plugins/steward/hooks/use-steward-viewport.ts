import { useEffect, useState } from "react";

export const STEWARD_MOBILE_BREAKPOINT_PX = 768;

function resolveCompactViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(`(max-width: ${STEWARD_MOBILE_BREAKPOINT_PX - 1}px)`).matches;
}

/**
 * Reactive `< 768px` compact viewport detector shared by the workbench shell,
 * mobile 4-tab bar, root landing, and responsive chat chrome.
 */
export function useIsCompactViewport(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(resolveCompactViewport);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia(
      `(max-width: ${STEWARD_MOBILE_BREAKPOINT_PX - 1}px)`,
    );
    const handleChange = () => {
      setIsCompact(query.matches);
    };
    handleChange();
    query.addEventListener("change", handleChange);
    return () => {
      query.removeEventListener("change", handleChange);
    };
  }, []);

  return isCompact;
}
