import type { ReactNode } from "react";
import { Button } from "@bb-ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@bb-ui/drawer";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@bb-ui/sheet";
import { cn } from "../../bb-ui/lib/utils.ts";

interface ResponsiveInspectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  size?: "md" | "lg";
  height?: "full" | "auto";
  children: ReactNode;
}

/**
 * Adaptive side-sheet (desktop >=768px) / bottom Vaul drawer (mobile <=767px).
 * Eliminates right-edge gesture clashes on iOS/Android while keeping full thumb reach.
 */
export function ResponsiveInspector({
  open,
  onOpenChange,
  title,
  description,
  size = "md",
  height = "full",
  children,
}: ResponsiveInspectorProps) {
  const isCompact = useIsCompactViewport();

  if (isCompact) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          data-bb-plugin="concierge"
          className={cn(
            "concierge-solid-sheet concierge-pb-safe px-4 pt-1",
            height === "auto" ? "h-auto max-h-[82dvh]" : "h-[86dvh] max-h-[90dvh]",
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/70 pb-3 pt-1">
            <div className="min-w-0 flex-1 space-y-0.5">
              <DrawerTitle className="truncate text-base font-semibold">
                {title}
              </DrawerTitle>
              {description ? (
                <DrawerDescription className="line-clamp-2 text-xs text-muted-foreground">
                  {description}
                </DrawerDescription>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0 rounded-full"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
            >
              <Icon name="X" className="size-4" />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">
            {children}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-bb-plugin="concierge"
        className={cn(
          "flex w-full flex-col",
          size === "lg" ? "sm:max-w-2xl" : "sm:max-w-lg",
        )}
      >
        <SheetHeader className="shrink-0">
          <SheetTitle className="truncate">{title}</SheetTitle>
          {description ? (
            <SheetDescription>{description}</SheetDescription>
          ) : null}
        </SheetHeader>
        <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
