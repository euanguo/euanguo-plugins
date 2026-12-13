import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import {
  ThemeVisualPreview,
  type PreviewPalette,
} from "./ThemeVisualPreview.tsx";

export interface QuickPreviewData {
  readonly title: string;
  readonly description: string;
  readonly author: string;
  readonly sourceLabel: string;
  readonly previewUrl?: string | null;
  readonly palette: PreviewPalette | null;
  readonly appearance: "dark" | "light" | "dual" | "unknown";
  readonly tags: readonly string[];
  readonly primaryActionLabel?: string;
  readonly primaryActionDisabled?: boolean;
  readonly onPrimaryAction?: () => void;
  readonly secondaryActionLabel?: string;
  readonly onSecondaryAction?: () => void;
}

interface ThemeQuickPreviewDialogProps {
  readonly item: QuickPreviewData | null;
  readonly onClose: () => void;
}

const SWATCH_LABELS: ReadonlyArray<{ key: keyof PreviewPalette; label: string }> = [
  { key: "canvas", label: "画布" },
  { key: "sidebar", label: "侧栏" },
  { key: "card", label: "卡片" },
  { key: "accent", label: "强调" },
  { key: "ink", label: "文字" },
];

export function ThemeQuickPreviewDialog({
  item,
  onClose,
}: ThemeQuickPreviewDialogProps) {
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  const handleCopyHex = (hex: string) => {
    void navigator.clipboard?.writeText(hex).catch(() => {});
    setCopiedHex(hex);
    window.setTimeout(() => {
      setCopiedHex((cur) => (cur === hex ? null : cur));
    }, 1500);
  };

  return (
    <Dialog open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent hideCloseButton className="max-w-xl gap-4 overflow-hidden p-0">
        {item ? (
          <>
            <div className="relative border-b border-border/70">
              <ThemeVisualPreview
                previewUrl={item.previewUrl}
                palette={item.palette}
                fallbackLabel={item.title}
                appearance={item.appearance}
                roundedTop={false}
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭预览"
                className="absolute top-3 right-3 z-20 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-foreground/15 bg-background/85 text-foreground shadow-sm backdrop-blur-md transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon name="X" className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-col gap-4 px-5 pb-5">
              <DialogHeader className="gap-1.5 text-left">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="text-base">{item.title}</DialogTitle>
                  {item.tags.map((tag) => (
                    <Badge key={tag} variant="secondary" className="text-[11px] font-normal">
                      {tag}
                    </Badge>
                  ))}
                </div>
                <DialogDescription className="text-xs leading-relaxed">
                  {item.description || "暂无详细描述。"}
                </DialogDescription>
                <p className="text-[11px] text-muted-foreground/85">
                  {item.sourceLabel} · by {item.author}
                </p>
              </DialogHeader>

              {item.palette ? (
                <div className="grid grid-cols-5 gap-2">
                  {SWATCH_LABELS.map(({ key, label }) => {
                    const hex = item.palette?.[key];
                    if (!hex) return null;
                    const isCopied = copiedHex === hex;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleCopyHex(hex)}
                        className="flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-border/70 bg-muted/25 p-2 text-left transition-colors hover:border-foreground/25 hover:bg-muted/50"
                      >
                        <span
                          className="h-5 w-full rounded-sm border border-foreground/15"
                          style={{ backgroundColor: hex }}
                        />
                        <div className="flex w-full items-center justify-between gap-1 text-[10px]">
                          <span className="text-muted-foreground">{label}</span>
                          {isCopied ? (
                            <Icon name="Check" className="size-3 text-primary" />
                          ) : null}
                        </div>
                        <code className="truncate text-[10px] font-mono text-foreground/90">
                          {isCopied ? "已复制" : hex}
                        </code>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <DialogFooter className="gap-2 pt-1 sm:justify-between">
                <Button variant="ghost" size="sm" onClick={onClose}>
                  关闭
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  {item.secondaryActionLabel && item.onSecondaryAction ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        item.onSecondaryAction?.();
                        onClose();
                      }}
                    >
                      {item.secondaryActionLabel}
                    </Button>
                  ) : null}
                  {item.primaryActionLabel && item.onPrimaryAction ? (
                    <Button
                      size="sm"
                      disabled={item.primaryActionDisabled}
                      onClick={() => {
                        item.onPrimaryAction?.();
                        onClose();
                      }}
                    >
                      {item.primaryActionLabel}
                    </Button>
                  ) : null}
                </div>
              </DialogFooter>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
