import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";

const CLAMP_CLASS: Record<2 | 3 | 4, string> = {
  2: "line-clamp-2",
  3: "line-clamp-3",
  4: "line-clamp-4",
};

export interface ExpandableTextProps {
  readonly text: string;
  readonly lines?: 2 | 3 | 4;
  readonly className?: string;
  readonly defaultExpanded?: boolean;
  readonly expandLabel?: string;
  readonly collapseLabel?: string;
}

/**
 * Displays clamped multi-line text with an automatic inline "展开全文 / 收起" toggle
 * that appears ONLY when the rendered text actually overflows its line limit.
 * Uses a callback-ref ResizeObserver so dynamic pane resizing re-measures cleanly.
 */
export function ExpandableText({
  text,
  lines = 2,
  className = "text-xs leading-relaxed text-foreground/90",
  defaultExpanded = false,
  expandLabel = "展开全文",
  collapseLabel = "收起",
}: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [overflowing, setOverflowing] = useState(false);
  const elRef = useRef<HTMLParagraphElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);

  const measure = useCallback((el: HTMLParagraphElement | null) => {
    if (!el) return;
    // Only evaluate overflow while clamped; once expanded we keep the collapse button visible.
    if (el.scrollHeight > el.clientHeight + 1.5) {
      setOverflowing(true);
    } else if (el.classList.contains(CLAMP_CLASS[lines])) {
      setOverflowing(false);
    }
  }, [lines]);

  const attachRef = useCallback(
    (node: HTMLParagraphElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      elRef.current = node;
      if (!node) return;
      measure(node);
      if (typeof ResizeObserver !== "undefined") {
        const obs = new ResizeObserver(() => measure(node));
        obs.observe(node);
        observerRef.current = obs;
      }
    },
    [measure],
  );

  useEffect(() => {
    if (!expanded && text.length >= 0) {
      const raf = requestAnimationFrame(() => measure(elRef.current));
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [expanded, measure, text]);

  useEffect(() => {
    return () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
    };
  }, []);

  const canToggle = overflowing || expanded;

  const handleTextClick = () => {
    if (!canToggle) return;
    if (typeof window !== "undefined") {
      const selected = window.getSelection()?.toString();
      if (selected && selected.length > 0) return;
    }
    setExpanded((prev) => !prev);
  };

  return (
    <div className="min-w-0">
      <p
        ref={attachRef}
        onClick={handleTextClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleTextClick();
          }
        }}
        className={[
          "whitespace-pre-wrap break-words [overflow-wrap:anywhere]",
          !expanded ? CLAMP_CLASS[lines] : "",
          canToggle ? "cursor-pointer" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {text}
      </p>
      {canToggle ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
          className="mt-1 h-auto min-h-6 gap-0.5 px-0 py-0.5 text-[11px] font-medium text-primary/90 hover:bg-transparent hover:text-primary"
        >
          <span>{expanded ? collapseLabel : expandLabel}</span>
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            className="size-3"
          />
        </Button>
      ) : null}
    </div>
  );
}
