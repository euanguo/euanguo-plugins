import { useState } from "react";
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { cn } from "../bb-ui/lib/utils";
import {
  RELATION_KIND_LABELS,
  type SkillGuideEntry,
} from "../lib/catalog.ts";
import { StarGlyph } from "./PotetoMarkIcon.tsx";

export interface SkillCardProps {
  entry: SkillGuideEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  installed: boolean | null;
  favorite: boolean;
  onToggleFavorite: (skillId: string) => void;
  hasComposer: boolean;
  onJumpToSkill: (targetId: string) => void;
  onInsertText: (
    text: string,
    options?: { closeAfter?: boolean; label?: string; skillId?: string },
  ) => Promise<void>;
  cardRef?: (node: HTMLDivElement | null) => void;
}

export function SkillCard({
  entry,
  open,
  onOpenChange,
  installed,
  favorite,
  onToggleFavorite,
  hasComposer,
  onJumpToSkill,
  onInsertText,
  cardRef,
}: SkillCardProps) {
  const [copiedExample, setCopiedExample] = useState(false);

  const handleCopyExample = async () => {
    const ok = await experimental_copyToClipboard({ text: entry.examplePrompt });
    if (ok) {
      setCopiedExample(true);
      toast.success(`已复制示例：/${entry.id}`);
      window.setTimeout(() => setCopiedExample(false), 1600);
    } else {
      toast.error("复制失败，请手动选中复制。");
    }
  };

  return (
    <div ref={cardRef} className="scroll-mt-3">
      <Card
        className={cn(
          "overflow-hidden border-border bg-card shadow-none transition-colors",
          open && "border-foreground/25",
        )}
      >
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <div className="flex items-start hover:bg-state-hover">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer space-y-1 py-2.5 pl-3 pr-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                aria-expanded={open}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "font-mono font-semibold text-foreground",
                      COARSE_POINTER_TEXT_BASE_CLASS,
                    )}
                  >
                    /{entry.id}
                  </span>
                  {installed === false ? (
                    <Badge variant="destructive">未安装</Badge>
                  ) : null}
                  {!entry.manualOnly ? (
                    <Pill variant="outline" size="sm">
                      可自动触发
                    </Pill>
                  ) : null}
                </div>
                <p
                  className={cn(
                    "leading-5 text-muted-foreground",
                    COARSE_POINTER_TEXT_SM_CLASS,
                  )}
                >
                  {entry.summary}
                </p>
              </button>
            </CollapsibleTrigger>

            <div className="flex shrink-0 items-center gap-1 pr-1.5 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={hasComposer ? `插入 /${entry.id}` : `复制 /${entry.id}`}
                onClick={() => {
                  void onInsertText(`/${entry.id} `, {
                    closeAfter: true,
                    label: `/${entry.id}`,
                    skillId: entry.id,
                  });
                }}
                className="hidden sm:inline-flex"
              >
                <Icon
                  name={hasComposer ? "Plus" : "Copy"}
                  aria-hidden="true"
                  className="size-3.5"
                />
                {hasComposer ? "插入" : "复制"}
              </Button>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={hasComposer ? `插入 /${entry.id}` : `复制 /${entry.id}`}
                    onClick={() => {
                      void onInsertText(`/${entry.id} `, {
                        closeAfter: true,
                        label: `/${entry.id}`,
                        skillId: entry.id,
                      });
                    }}
                    className={cn(
                      COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                      "text-muted-foreground hover:text-foreground sm:hidden",
                    )}
                  >
                    <Icon
                      name={hasComposer ? "Plus" : "Copy"}
                      aria-hidden="true"
                      className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {hasComposer ? `插入 /${entry.id}` : `复制 /${entry.id}`}
                </TooltipContent>
              </Tooltip>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={favorite ? `取消收藏 /${entry.id}` : `收藏 /${entry.id}`}
                aria-pressed={favorite}
                onClick={() => onToggleFavorite(entry.id)}
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                  favorite
                    ? "text-foreground hover:text-foreground"
                    : "text-muted-foreground/65 hover:text-foreground",
                )}
              >
                <StarGlyph
                  filled={favorite}
                  className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
                />
              </Button>
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={open ? `收起 /${entry.id}` : `展开 /${entry.id}`}
                  aria-expanded={open}
                  className={cn(
                    COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                    "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon
                    name="ChevronDown"
                    aria-hidden="true"
                    className={cn(
                      COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
                      "transition-transform duration-150",
                      open && "rotate-180",
                    )}
                  />
                </Button>
              </CollapsibleTrigger>
            </div>
          </div>

          <CollapsibleContent>
            <div className="space-y-3 border-t border-border/70 px-3 py-3">
              <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">
                  适用场景
                </div>
                <p
                  className={cn(
                    "leading-5 text-foreground",
                    COARSE_POINTER_TEXT_SM_CLASS,
                  )}
                >
                  {entry.scenario}
                </p>
              </div>

              <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">
                  大概率会做什么
                </div>
                <ul
                  className={cn(
                    "list-disc space-y-1 pl-4 leading-5 text-foreground",
                    COARSE_POINTER_TEXT_SM_CLASS,
                  )}
                >
                  {entry.likelyActions.map((action, idx) => (
                    <li key={idx}>{action}</li>
                  ))}
                </ul>
                {entry.caveat ? (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-border bg-secondary/40 px-2.5 py-1.5 text-xs leading-5 text-muted-foreground">
                    <Icon
                      name="AlertTriangle"
                      aria-hidden="true"
                      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span>{entry.caveat}</span>
                  </div>
                ) : null}
              </div>

              {entry.relations.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-muted-foreground">
                    关系与对比
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {entry.relations.map((rel) => (
                      <button
                        key={`${rel.kind}-${rel.targetId}`}
                        type="button"
                        onClick={() => onJumpToSkill(rel.targetId)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Pill variant="secondary" size="sm">
                              {RELATION_KIND_LABELS[rel.kind]}
                            </Pill>
                            <span className="font-mono text-xs font-medium text-foreground">
                              /{rel.targetId}
                            </span>
                          </div>
                          <p className="text-xs leading-4 text-muted-foreground">
                            {rel.note}
                          </p>
                        </div>
                        <Icon
                          name="ChevronRight"
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="space-y-2 border-t border-border/60 pt-2.5">
                <div className="rounded-md bg-secondary/40 px-2.5 py-1.5 font-mono text-xs leading-5 text-muted-foreground break-words">
                  {entry.examplePrompt}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      void onInsertText(`/${entry.id} `, {
                        closeAfter: true,
                        label: `/${entry.id}`,
                        skillId: entry.id,
                      });
                    }}
                  >
                    <Icon
                      name={hasComposer ? "Plus" : "Copy"}
                      aria-hidden="true"
                      className="size-3.5"
                    />
                    {hasComposer ? `插入 /${entry.id}` : `复制 /${entry.id}`}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void handleCopyExample();
                    }}
                  >
                    <Icon
                      name={copiedExample ? "Check" : "Copy"}
                      aria-hidden="true"
                      className="size-3.5"
                    />
                    {copiedExample ? "已复制" : "复制示例"}
                  </Button>
                  {hasComposer ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        void onInsertText(entry.examplePrompt, {
                          closeAfter: true,
                          label: `/${entry.id} 示例`,
                          skillId: entry.examplePrompt.startsWith(`/${entry.id}`)
                            ? entry.id
                            : undefined,
                        });
                      }}
                    >
                      插入示例
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </Card>
    </div>
  );
}
