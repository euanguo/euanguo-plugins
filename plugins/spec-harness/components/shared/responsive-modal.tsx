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
 * Thin layout wrapper over BB's native @bb-ui/dialog (which renders a centered Dialog
 * on desktop and ResponsiveDrawerShell bottom sheet on compact/mobile viewports).
 * Preserves native BB DialogHeader/Title/Description/Footer padding and typography verbatim.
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
        className={`flex max-h-[85dvh] min-w-0 flex-col overflow-hidden ${desktopMaxWidthClass}`}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {children}
        </div>
        {footer ? (
          <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
            {footer}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
