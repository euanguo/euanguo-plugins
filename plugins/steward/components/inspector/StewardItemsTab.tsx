import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import {
  invalidateStewardScopes,
  optimisticMarkItemsSeen,
  useStewardItems,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardRecord } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import {
  cancelDeferredOverlayOpen,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import { buildVisibleItemBuckets } from "../../lib/ui/item-filters.ts";
import { NewItemDialog } from "../items/NewItemDialog.tsx";
import { StewardItemPane } from "../items/StewardItemPane.tsx";
import { StewardItemsSection } from "../items/StewardItemsSection.tsx";
import { StewardUpcomingSection } from "../panel/StewardUpcomingSection.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

export interface StewardItemsTabProps {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
  readonly activeItemUid: string | null;
  readonly onOpenItem: (uid: string) => void;
  readonly onCloseItem: () => void;
  readonly onStepItem: (uid: string) => void;
  readonly onOpenSettings: () => void;
  readonly onCloseDrawerForModal?: () => void;
}

export function StewardItemsTab({
  steward,
  enabled,
  activeItemUid,
  onOpenItem,
  onCloseItem,
  onStepItem,
  onOpenSettings,
  onCloseDrawerForModal,
}: StewardItemsTabProps) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const {
    items,
    loading: itemsLoading,
    error: itemsError,
    refresh: refreshItems,
  } = useStewardItems(steward.id, enabled);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [newItemOpen, setNewItemOpen] = useState(false);
  const needsYouRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const lastReturnUidRef = useRef<string | null>(null);
  const markedSignatureRef = useRef<string | null>(null);
  const overlayTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  const openNewItemDialog = () => {
    if (onCloseDrawerForModal) {
      onCloseDrawerForModal();
      scheduleDeferredOverlayOpen(overlayTimerRef, () =>
        setNewItemOpen(true),
      );
    } else {
      setNewItemOpen(true);
    }
  };

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  // Auto-mark visible unseen items without scrambling list ordering.
  useEffect(() => {
    if (!enabled || activeItemUid) return;
    const unseenUids = items
      .filter((item) => item.hasUnseen)
      .slice(0, 200)
      .map((item) => item.uid);
    if (unseenUids.length === 0) return;
    const signature = `${steward.id}:${unseenUids.join(",")}`;
    if (markedSignatureRef.current === signature) return;
    const timer = window.setTimeout(() => {
      markedSignatureRef.current = signature;
      optimisticMarkItemsSeen(steward.id, unseenUids);
      void rpc
        .call("markItemsSeen", { stewardId: steward.id, itemUids: unseenUids })
        .catch(() => {
          markedSignatureRef.current = null;
          invalidateStewardScopes(steward.id, ["items", "stewards"]);
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [enabled, activeItemUid, items, steward.id, rpc]);

  const registerRowRef = useCallback((uid: string, node: HTMLElement | null) => {
    if (node) rowRefs.current.set(uid, node);
    else rowRefs.current.delete(uid);
  }, []);

  const orderedUids = useMemo(
    () =>
      buildVisibleItemBuckets(items, {
        filter: "all",
        query: "",
        nowMs,
      }).orderedItems.map((item) => item.uid),
    [items, nowMs],
  );

  const handleOpenItem = (uid: string) => {
    lastReturnUidRef.current = uid;
    onOpenItem(uid);
  };

  const handleStepItem = (nextUid: string) => {
    lastReturnUidRef.current = nextUid;
    onStepItem(nextUid);
  };

  const handleBackToList = () => {
    onCloseItem();
    const returnUid = lastReturnUidRef.current;
    if (returnUid) {
      requestAnimationFrame(() => {
        rowRefs.current.get(returnUid)?.focus();
      });
    }
  };

  if (activeItemUid) {
    const ordered = orderedUids.includes(activeItemUid)
      ? orderedUids
      : [activeItemUid, ...orderedUids];
    return (
      <StewardItemPane
        key={activeItemUid}
        steward={steward}
        uid={activeItemUid}
        listedItem={items.find((item) => item.uid === activeItemUid)}
        orderedUids={ordered}
        onStep={handleStepItem}
        onBack={handleBackToList}
        backLabel={t("inspector.tab.items")}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t("inspector.tab.items")}
          <span className="ml-1 tabular-nums">{items.length}</span>
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 px-2 text-xs"
          onClick={openNewItemDialog}
        >
          <Icon name="Plus" className="size-3.5" aria-hidden="true" />
          <span>{t("inspector.items.new")}</span>
        </Button>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{
          className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
        }}
      >
        <div className="space-y-4 p-3">
          {itemsLoading && items.length === 0 ? (
            <div className="space-y-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : itemsError && items.length === 0 ? (
            <StewardErrorBanner
              title={t("common.error")}
              message={itemsError}
              onRetry={refreshItems}
            />
          ) : (
            <StewardItemsSection
              items={items}
              filter="all"
              query=""
              nowMs={nowMs}
              needsYouRef={needsYouRef}
              registerRowRef={registerRowRef}
              onOpenItem={handleOpenItem}
              onNewItem={openNewItemDialog}
              onClearSearch={() => undefined}
            />
          )}

          <StewardUpcomingSection
            steward={steward}
            enabled={enabled}
            onOpenSettings={onOpenSettings}
          />
        </div>
      </ScrollArea>

      <NewItemDialog
        stewardId={steward.id}
        open={newItemOpen}
        onOpenChange={setNewItemOpen}
        onCreated={(uid) => {
          setNewItemOpen(false);
          handleOpenItem(uid);
        }}
      />
    </div>
  );
}
