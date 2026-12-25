import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";
import {
  resolveInspectorIntent,
  type StewardInspectorPresentation,
  type StewardInspectorTab,
} from "../../lib/ui/inspector.ts";
import {
  consumePendingInspectorIntentForSteward,
  peekPendingInspectorIntent,
  subscribePendingInspectorIntent,
} from "../../lib/ui/panel-tabs.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardSoulMemorySection } from "../settings/StewardSoulMemorySection.tsx";
import { StewardConfigTab } from "./StewardConfigTab.tsx";
import { StewardItemsTab } from "./StewardItemsTab.tsx";
import { StewardThreadsTab } from "./StewardThreadsTab.tsx";

export interface StewardInspectorPaneProps {
  readonly summary: StewardSummaryView;
  readonly presentation: StewardInspectorPresentation;
  readonly isCompact: boolean;
  readonly dockedOpen: boolean;
  readonly onCollapseDocked: () => void;
  readonly drawerOpen: boolean;
  readonly onDrawerOpenChange: (open: boolean) => void;
  readonly activeTab: StewardInspectorTab;
  readonly onActiveTabChange: (tab: StewardInspectorTab) => void;
  readonly onRequestOpen: () => void;
  readonly avatarStudioNonce?: number;
  readonly onAvatarStudioNonceHandled?: () => void;
}

const INSPECTOR_TABS: readonly {
  readonly id: StewardInspectorTab;
  readonly labelKey:
    | "inspector.tab.items"
    | "inspector.tab.workers"
    | "inspector.tab.soul"
    | "inspector.tab.config";
}[] = [
  { id: "items", labelKey: "inspector.tab.items" },
  { id: "threads", labelKey: "inspector.tab.workers" },
  { id: "memory", labelKey: "inspector.tab.soul" },
  { id: "config", labelKey: "inspector.tab.config" },
];

export function StewardInspectorPane({
  summary,
  presentation,
  isCompact,
  dockedOpen,
  onCollapseDocked,
  drawerOpen,
  onDrawerOpenChange,
  activeTab,
  onActiveTabChange,
  onRequestOpen,
  avatarStudioNonce = 0,
  onAvatarStudioNonceHandled,
}: StewardInspectorPaneProps) {
  const { t } = useStewardI18n();
  const { steward, now } = summary;
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const [activeItemUid, setActiveItemUid] = useState<string | null>(null);

  // Consume queued inspector deep-links automatically: this maps
  // open-item/open-memory/open-settings/open-threads onto the fixed tabs.
  useEffect(() => {
    const stewardKey = { id: steward.id, slug: steward.slug };
    const applyIntent = (
      intent: Parameters<typeof resolveInspectorIntent>[0],
    ) => {
      const resolved = resolveInspectorIntent(intent);
      if (!resolved) return;
      onActiveTabChange(resolved.tab);
      setActiveItemUid(resolved.tab === "items" ? resolved.itemUid : null);
      onRequestOpen();
    };
    const pending = peekPendingInspectorIntent();
    if (pending) {
      const consumed = consumePendingInspectorIntentForSteward(stewardKey);
      if (consumed) applyIntent(consumed);
    }
    return subscribePendingInspectorIntent((intent) => {
      if (!intent) return;
      const consumed = consumePendingInspectorIntentForSteward(stewardKey);
      if (consumed) applyIntent(consumed);
    });
  }, [steward.id, steward.slug, onActiveTabChange, onRequestOpen]);

  useEffect(() => {
    if (activeTab !== "items" && activeItemUid !== null) {
      setActiveItemUid(null);
    }
  }, [activeTab, activeItemUid]);

  useEffect(() => {
    if (presentation !== "drawer" || !drawerOpen) return;
    return attachWindowEscapeGuard(
      () => drawerRef.current,
      () => {
        if (activeItemUid) {
          setActiveItemUid(null);
          return;
        }
        onDrawerOpenChange(false);
      },
    );
  }, [presentation, drawerOpen, activeItemUid, onDrawerOpenChange]);

  const isVisible = presentation === "docked" ? dockedOpen : drawerOpen;
  const closeDrawerForModal = useCallback(() => {
    if (presentation === "drawer" && isCompact) {
      onDrawerOpenChange(false);
    }
  }, [presentation, isCompact, onDrawerOpenChange]);
  const modalCloseCallback =
    presentation === "drawer" && isCompact ? closeDrawerForModal : undefined;

  const handleTabChange = (next: string) => {
    const tab = next as StewardInspectorTab;
    if (tab !== "items") setActiveItemUid(null);
    onActiveTabChange(tab);
  };

  const renderTabs = () => (
    <Tabs
      value={activeTab}
      onValueChange={handleTabChange}
      className="flex h-full min-h-0 flex-col"
    >
      <TabsList className="mx-3 mt-2 grid h-auto min-h-9 shrink-0 grid-cols-4">
        {INSPECTOR_TABS.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className="truncate px-1 text-[11px]"
          >
            {t(tab.labelKey)}
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="items" className="mt-0 min-h-0 flex-1 overflow-hidden">
        <StewardItemsTab
          steward={steward}
          enabled={isVisible}
          activeItemUid={activeItemUid}
          onOpenItem={(uid) => setActiveItemUid(uid)}
          onCloseItem={() => setActiveItemUid(null)}
          onStepItem={(uid) => setActiveItemUid(uid)}
          onOpenSettings={() => onActiveTabChange("config")}
          onCloseDrawerForModal={modalCloseCallback}
        />
      </TabsContent>

      <TabsContent value="threads" className="mt-0 min-h-0 flex-1 overflow-hidden">
        <StewardThreadsTab
          steward={steward}
          enabled={isVisible}
          onCloseDrawerForModal={modalCloseCallback}
        />
      </TabsContent>

      <TabsContent value="memory" className="mt-0 min-h-0 flex-1 overflow-hidden">
        <ScrollArea
          className="h-full"
          viewportProps={{
            className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
          }}
        >
          <div className="space-y-2 p-3 pb-8">
            <StewardSoulMemorySection
              key={steward.id}
              steward={steward}
              enabled={isVisible}
            />
          </div>
        </ScrollArea>
      </TabsContent>

      <TabsContent value="config" className="mt-0 min-h-0 flex-1 overflow-hidden">
        <StewardConfigTab
          summary={summary}
          enabled={isVisible}
          avatarStudioNonce={avatarStudioNonce}
          onAvatarStudioNonceHandled={onAvatarStudioNonceHandled}
          onCloseDrawerForModal={modalCloseCallback}
        />
      </TabsContent>
    </Tabs>
  );

  if (presentation === "docked") {
    if (!dockedOpen) return null;
    return (
      <aside
        data-steward-inspector-docked=""
        className="flex h-full w-[360px] shrink-0 flex-col border-l border-border bg-background xl:w-[400px]"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon
              name="Columns2"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="truncate text-xs font-semibold text-foreground">
              {t("inspector.paneTitle")}
            </span>
            {now.needsYouCount > 0 ? (
              <Badge className="steward-status-pill steward-status-pill-needs_you h-4 px-1 text-[10px] tabular-nums">
                {now.needsYouCount}
              </Badge>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("inspector.collapse")}
            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            onClick={onCollapseDocked}
          >
            <Icon name="ChevronRight" className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">{renderTabs()}</div>
      </aside>
    );
  }

  return (
    <Dialog open={drawerOpen} onOpenChange={onDrawerOpenChange}>
      <DialogContent
        ref={drawerRef}
        data-bb-plugin="steward"
        className="steward-control-surface steward-solid-sheet flex h-[86dvh] max-h-[92dvh] max-w-lg flex-col overflow-hidden p-0"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 pt-3 pb-2">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-semibold">
              {steward.name}
            </DialogTitle>
            <DialogDescription className="truncate text-[11px] text-muted-foreground">
              {steward.tagline || `${steward.providerId} / ${steward.model}`}
            </DialogDescription>
          </div>
          {now.needsYouCount > 0 ? (
            <Badge className="steward-status-pill steward-status-pill-needs_you h-5 shrink-0 px-1.5 text-[10px] tabular-nums">
              {now.needsYouCount}
            </Badge>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">{renderTabs()}</div>
      </DialogContent>
    </Dialog>
  );
}
