import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";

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
 * Uses BB's native @bb-ui/dialog, which renders a centered Dialog on desktop and
 * switches automatically to ResponsiveDrawerShell on compact/mobile viewports
 * (with nested drawer stack coordination, Esc handling, and virtual-keyboard inset avoidance).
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="spec-harness"
        compactContentClassName="p-0"
        className={`flex max-h-[85dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 ${desktopMaxWidthClass}`}
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-3 text-left">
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
          <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {footer}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
