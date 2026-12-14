import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { OverflowFade, type OverflowFadeTone } from "@bb-ui/overflow-fade";

export interface HorizontalFadeStripProps {
  readonly children: ReactNode;
  readonly tone?: OverflowFadeTone;
  readonly className?: string;
  readonly scrollerClassName?: string;
}

/**
 * Wraps horizontally scrollable strips (tabs, stage bars, steppers) with BB's native
 * OverflowFade gradients so narrow/mobile viewports always show clear scroll affordance.
 */
export function HorizontalFadeStrip({
  children,
  tone = "background",
  className = "",
  scrollerClassName = "",
}: HorizontalFadeStripProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [fade, setFade] = useState<{ readonly left: boolean; readonly right: boolean }>({
    left: false,
    right: false,
  });

  const updateFade = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 4) {
      setFade((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft < maxScroll - 4;
    setFade((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(updateFade);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateFade) : null;
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [updateFade]);

  return (
    <div className={`relative min-w-0 ${className}`}>
      <div
        ref={scrollerRef}
        onScroll={updateFade}
        className={`sh-no-scrollbar overflow-x-auto ${scrollerClassName}`}
      >
        {children}
      </div>
      {fade.left ? <OverflowFade placement="left" tone={tone} size="default" /> : null}
      {fade.right ? <OverflowFade placement="right" tone={tone} size="default" /> : null}
    </div>
  );
}
