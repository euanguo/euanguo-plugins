import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import {
  invalidateStewardScopes,
  optimisticMarkItemsSeen,
  useStewardItems,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { buildVisibleItemBuckets, type StewardItemFilter } from "../../lib/ui/item-filters.ts";
import {
  HOME_TAB_REF,
  consumePendingPanelDeepLinkForSteward,
  type StewardSettingsSubpage,
} from "../../lib/ui/panel-tabs.ts";
import { parseStewardSubPath } from "../../lib/ui/route.ts";
import { NewItemDialog } from "../items/NewItemDialog.tsx";
import { StewardItemPane } from "../items/StewardItemPane.tsx";
import { StewardItemsSection } from "../items/StewardItemsSection.tsx";
import { StewardSettingsView } from "../settings/StewardSettingsView.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardPanelHeader } from "./StewardPanelHeader.tsx";
import { StewardUpcomingSection } from "./StewardUpcomingSection.tsx";

export function StewardActivityPanel({ subPath }: PluginNavPanelProps) {
  const visible = experimental_useTabVisible();
  const targetState = experimental_useFixedTabTarget(HOME_TAB_REF);
  const rpc = useStewardRpcClient();
  const { stewards, loading: stewardsLoading } = useStewardsList();

  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);
  const activeSummary = useMemo(() => {
    if (stewards.length === 0) return null;
    if (!route.slug) return stewards[0];
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? stewards[0];
  }, [stewards, route.slug]);

  const stewardId = activeSummary?.steward.id ?? null;
  const {
    items,
    loading: itemsLoading,
    error: itemsError,
    refresh: refreshItems,
  } = useStewardItems(stewardId, visible && Boolean(stewardId));

  const [filter, setFilter] = useState<StewardItemFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeItemUid, setActiveItemUid] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSubpage, setSettingsSubpage] = useState<StewardSettingsSubpage | null>(null);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const gearRef = useRef<HTMLButtonElement | null>(null);
  const needsYouRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const lastReturnUidRef = useRef<string | null>(null);
  const markedStewardRef = useRef<string | null>(null);
  const prevStewardIdRef = useRef<string | null>(stewardId);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  // Reset drill-in views when switching stewards.
  useEffect(() => {
    if (prevStewardIdRef.current === stewardId) return;
    prevStewardIdRef.current = stewardId;
    setActiveItemUid(null);
    setSettingsOpen(false);
    setSettingsSubpage(null);
    setSearchOpen(false);
    setSearchQuery("");
    markedStewardRef.current = null;
  }, [stewardId]);

  // Consume deep-link targets from both SDK fixed-tab target and cross-route pending queue.
  useEffect(() => {
    const applyDeepLink = (link: {
      readonly focusSection?: "needs-you" | null;
      readonly itemUid?: string | null;
      readonly openSettings?: StewardSettingsSubpage | null;
    }) => {
      if (link.itemUid) {
        setSettingsOpen(false);
        setActiveItemUid(link.itemUid);
      } else if (link.openSettings) {
        setActiveItemUid(null);
        setSettingsSubpage(link.openSettings);
        setSettingsOpen(true);
      } else if (link.focusSection === "needs-you") {
        setActiveItemUid(null);
        setSettingsOpen(false);
        requestAnimationFrame(() => needsYouRef.current?.focus({ preventScroll: false }));
      }
    };

    if (activeSummary) {
      const queued = consumePendingPanelDeepLinkForSteward(activeSummary.steward);
      if (queued) {
        applyDeepLink(queued);
      }
    }
    if (targetState) {
      applyDeepLink(targetState.target);
      targetState.clear();
    }
  }, [activeSummary, targetState]);

  // Auto-mark unseen items (bounded to server's max 200 per request) without scrambling order.
  useEffect(() => {
    if (!visible || !stewardId || activeItemUid || settingsOpen) return;
    const unseenUids = items
      .filter((item) => item.hasUnseen)
      .slice(0, 200)
      .map((item) => item.uid);
    if (unseenUids.length === 0) return;
    const signature = `${stewardId}:${unseenUids.join(",")}`;
    if (markedStewardRef.current === signature) return;
    const timer = window.setTimeout(() => {
      markedStewardRef.current = signature;
      optimisticMarkItemsSeen(stewardId, unseenUids);
      void rpc
        .call("markItemsSeen", { stewardId, itemUids: unseenUids })
        .catch(() => {
          markedStewardRef.current = null;
          invalidateStewardScopes(stewardId, ["items", "stewards"]);
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [visible, stewardId, activeItemUid, settingsOpen, items, rpc]);

  const registerRowRef = useCallback((uid: string, node: HTMLElement | null) => {
    if (node) rowRefs.current.set(uid, node);
    else rowRefs.current.delete(uid);
  }, []);

  const orderedUids = useMemo(
    () =>
      buildVisibleItemBuckets(items, { filter, query: searchQuery, nowMs }).orderedItems.map(
        (item) => item.uid,
      ),
    [items, filter, searchQuery, nowMs],
  );

  const handleCloseItem = () => {
    const returnUid = lastReturnUidRef.current;
    setActiveItemUid(null);
    if (returnUid) {
      requestAnimationFrame(() => rowRefs.current.get(returnUid)?.focus());
    }
  };

  const handleCloseSettings = () => {
    setSettingsOpen(false);
    setSettingsSubpage(null);
    requestAnimationFrame(() => gearRef.current?.focus());
  };

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      setSearchOpen(true);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  };

  if (stewardsLoading) {
    return (
      <div className="space-y-3 p-3.5">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (!activeSummary) {
    return (
      <div className="p-4">
        <EmptyStatePanel>
          Create a steward to view items, schedules, and persistent memory.
        </EmptyStatePanel>
      </div>
    );
  }

  const { steward } = activeSummary;

  if (settingsOpen) {
    return (
      <StewardSettingsView
        steward={steward}
        initialSubpage={settingsSubpage}
        enabled={visible}
        onExit={handleCloseSettings}
      />
    );
  }

  if (activeItemUid) {
    return (
      <StewardItemPane
        key={activeItemUid}
        steward={steward}
        uid={activeItemUid}
        listedItem={items.find((item) => item.uid === activeItemUid)}
        orderedUids={orderedUids}
        onStep={(nextUid) => {
          lastReturnUidRef.current = nextUid;
          setActiveItemUid(nextUid);
        }}
        onBack={handleCloseItem}
      />
    );
  }

  return (
    <section
      aria-label="Steward activity panel"
      data-steward-home-panel=""
      onKeyDown={handlePanelKeyDown}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <StewardPanelHeader
        summary={activeSummary}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchInputRef={searchInputRef}
        onToggleSearch={() => {
          setSearchOpen((prev) => {
            const next = !prev;
            if (next) {
              requestAnimationFrame(() => searchInputRef.current?.focus());
            } else {
              setSearchQuery("");
            }
            return next;
          });
        }}
        onSearchChange={setSearchQuery}
        filter={filter}
        onFilterChange={setFilter}
        gearRef={gearRef}
        onOpenSettings={() => {
          setSettingsSubpage(null);
          setSettingsOpen(true);
        }}
        onNewItem={() => setNewItemOpen(true)}
      />

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
      >
        <div className="space-y-4 p-3">
          {itemsLoading && items.length === 0 ? (
            <div className="space-y-2">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : itemsError && items.length === 0 ? (
            <StewardErrorBanner
              title="Could not load items"
              message={itemsError}
              onRetry={refreshItems}
            />
          ) : (
            <StewardItemsSection
              items={items}
              filter={filter}
              query={searchQuery}
              nowMs={nowMs}
              needsYouRef={needsYouRef}
              registerRowRef={registerRowRef}
              onOpenItem={(uid) => {
                lastReturnUidRef.current = uid;
                setActiveItemUid(uid);
              }}
              onNewItem={() => setNewItemOpen(true)}
              onClearSearch={() => setSearchQuery("")}
            />
          )}

          <StewardUpcomingSection
            steward={steward}
            enabled={visible}
            onOpenSettings={() => {
              setSettingsSubpage("runtime");
              setSettingsOpen(true);
            }}
          />
        </div>
      </ScrollArea>

      <NewItemDialog
        stewardId={steward.id}
        open={newItemOpen}
        onOpenChange={setNewItemOpen}
        onCreated={(uid) => {
          lastReturnUidRef.current = uid;
          setActiveItemUid(uid);
        }}
      />
    </section>
  );
}
