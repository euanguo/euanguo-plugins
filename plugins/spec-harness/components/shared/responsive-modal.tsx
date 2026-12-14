import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@bb-ui/drawer";
import { useResponsiveOverlayBehavior } from "@bb-ui/responsive-overlay";

export interface ResponsiveModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly desktopMaxWidthClass?: string;
}

/**
 * Renders a centered Dialog on desktop and a native bottom-sheet Drawer on compact/mobile viewports,
 * preserving fixed header, body-only scroll, fixed footer, and mobile safe-area inset ergonomics.
 */
export function ResponsiveModal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  desktopMaxWidthClass = "sm:max-w-lg",
}: ResponsiveModalProps) {
  const { presentation } = useResponsiveOverlayBehavior();
  const isMobileDrawer = presentation === "drawer";

  if (isMobileDrawer) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          data-bb-plugin="spec-harness"
          className="flex max-h-[88dvh] flex-col overflow-hidden p-0"
        >
          <div className="shrink-0 space-y-1 border-b border-border px-4 py-3 text-left">
            <DrawerTitle className="text-sm font-semibold">{title}</DrawerTitle>
            {description ? (
              <DrawerDescription className="text-xs">
                {description}
              </DrawerDescription>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {children}
          </div>
          {footer ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {footer}
            </div>
          ) : null}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="spec-harness"
        className={`flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 ${desktopMaxWidthClass}`}
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
          <DialogTitle className="text-sm">{title}</DialogTitle>
          {description ? (
            <DialogDescription className="text-xs">
              {description}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {children}
        </div>
        {footer ? (
          <DialogFooter className="shrink-0 border-t border-border px-4 py-3">
            {footer}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
