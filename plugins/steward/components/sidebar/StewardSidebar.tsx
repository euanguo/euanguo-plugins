import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useAppPanel,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_INPUT_HEIGHT_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import { useStewardsList } from "../../hooks/use-steward-data.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import {
  HOME_OPEN_TAB_REF,
  createNeedsYouTarget,
  setPendingPanelDeepLink,
} from "../../lib/ui/panel-tabs.ts";
import { buildStewardSubPath, parseStewardSubPath } from "../../lib/ui/route.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardSidebarRow } from "./StewardSidebarRow.tsx";

export function StewardSidebar({ subPath }: PluginNavPanelProps) {
  const { stewards, loading, error, refresh } = useStewardsList();
  const navigate = useBbNavigate();
  const appPanel = experimental_useAppPanel();
  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);

  const [query, setQuery] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [expandTemplates, setExpandTemplates] = useState(false);
  const openTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
      }
    };
  }, []);

  const openCreateDialogFromMenu = (withTemplates: boolean) => {
    setExpandTemplates(withTemplates);
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
    }
    // Defer past mobile DropdownMenu bottom-sheet close transition so dialog isn't dismissed.
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setCreateOpen(true);
    }, 60);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return stewards;
    return stewards.filter(({ steward, now }) => {
      return (
        steward.name.toLowerCase().includes(q) ||
        steward.tagline.toLowerCase().includes(q) ||
        (steward.folderName ?? "").toLowerCase().includes(q) ||
        now.headline.toLowerCase().includes(q)
      );
    });
  }, [stewards, query]);

  const needsAttentionStewards = useMemo(
    () => stewards.filter(({ now }) => now.needsYouCount > 0),
    [stewards],
  );

  const { ungrouped, folders } = useMemo(() => {
    const top: StewardSummaryView[] = [];
    const byFolder = new Map<string, StewardSummaryView[]>();
    for (const entry of filtered) {
      const folder = entry.steward.folderName?.trim();
      if (!folder) {
        top.push(entry);
        continue;
      }
      const list = byFolder.get(folder) ?? [];
      list.push(entry);
      byFolder.set(folder, list);
    }
    const sortedFolders = [...byFolder.entries()].sort(([a], [b]) => a.localeCompare(b));
    return { ungrouped: top, folders: sortedFolders };
  }, [filtered]);

  const toggleFolder = (folder: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });
  };

  const handleDeleted = (deletedId: string) => {
    const remaining = stewards.filter((entry) => entry.steward.id !== deletedId);
    const activeRemoved = stewards.some(
      (entry) => entry.steward.id === deletedId && entry.steward.slug === route.slug,
    );
    if (activeRemoved) {
      navigate.toPluginPanel("steward", {
        subPath: remaining[0]
          ? buildStewardSubPath({ slug: remaining[0].steward.slug })
          : undefined,
        replace: true,
      });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="flex items-center gap-1.5 px-2.5 py-2">
        <div className="relative min-w-0 flex-1">
          <Input
            type="search"
            value={query}
            placeholder="Filter stewards…"
            aria-label="Filter stewards"
            className={COARSE_POINTER_INPUT_HEIGHT_CLASS}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="New steward"
              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            >
              <Icon name="Plus" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem
              onSelect={() => openCreateDialogFromMenu(false)}
            >
              <Icon name="Plus" className="size-4" aria-hidden="true" />
              <span>New steward…</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => openCreateDialogFromMenu(true)}
            >
              <Icon name="Layers" className="size-4" aria-hidden="true" />
              <span>Browse 5 templates…</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {needsAttentionStewards.length >= 2 && !query.trim() ? (
        <div className="mx-2.5 mb-2 space-y-1.5 rounded-md border border-border bg-muted/40 p-2">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
            <span>Needs you</span>
            <Badge variant="default" className="tabular-nums">
              {needsAttentionStewards.reduce((sum, entry) => sum + entry.now.needsYouCount, 0)}
            </Badge>
          </div>
          <div className="flex flex-wrap gap-1">
            {needsAttentionStewards.map(({ steward, now }) => (
              <Button
                key={steward.id}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setPendingPanelDeepLink({
                    stewardId: steward.id,
                    stewardSlug: steward.slug,
                    focusSection: "needs-you",
                    itemUid: null,
                    openSettings: null,
                  });
                  navigate.toPluginPanel("steward", {
                    subPath: buildStewardSubPath({ slug: steward.slug }),
                  });
                  appPanel.openTab({
                    tab: HOME_OPEN_TAB_REF,
                    target: createNeedsYouTarget(),
                  });
                }}
              >
                <span className="truncate">{steward.name}</span>
                <span className="text-muted-foreground tabular-nums">
                  {now.needsYouCount}
                </span>
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <Separator />

      <ScrollArea
        className="min-h-0 flex-1 px-2 py-2"
        viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
      >
        {loading ? (
          <div className="space-y-2 px-0.5">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : error ? (
          <StewardErrorBanner
            title="Failed to load stewards"
            message={error}
            onRetry={refresh}
          />
        ) : stewards.length === 0 ? (
          <EmptyStatePanel className="mt-1 space-y-3">
            <p>No stewards yet. Create one to get started.</p>
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => {
                setExpandTemplates(true);
                setCreateOpen(true);
              }}
            >
              Browse templates
            </Button>
          </EmptyStatePanel>
        ) : filtered.length === 0 ? (
          <EmptyStatePanel className="mt-1 space-y-2">
            <p>No stewards match “{query.trim()}”.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setQuery("")}>
              Clear search
            </Button>
          </EmptyStatePanel>
        ) : (
          <div className="space-y-2">
            {ungrouped.length > 0 ? (
              <div className="space-y-0.5">
                {ungrouped.map((entry) => (
                  <StewardSidebarRow
                    key={entry.steward.id}
                    summary={entry}
                    active={route.slug === entry.steward.slug}
                    onDeleted={handleDeleted}
                  />
                ))}
              </div>
            ) : null}

            {folders.map(([folder, entries]) => {
              const isOpen = !collapsedFolders.has(folder) || Boolean(query.trim());
              return (
                <Collapsible
                  key={folder}
                  open={isOpen}
                  onOpenChange={() => toggleFolder(folder)}
                >
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full min-w-0 max-w-full justify-start gap-1.5 overflow-hidden px-1.5 text-muted-foreground"
                    >
                      <Icon
                        name={isOpen ? "ChevronDown" : "ChevronRight"}
                        className="size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-left font-medium">{folder}</span>
                      <span className="shrink-0 text-xs tabular-nums">{entries.length}</span>
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-0.5 pt-0.5">
                    {entries.map((entry) => (
                      <StewardSidebarRow
                        key={entry.steward.id}
                        summary={entry}
                        active={route.slug === entry.steward.slug}
                        onDeleted={handleDeleted}
                      />
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              );
            })}
          </div>
        )}
      </ScrollArea>

      <NewStewardDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        initialExpandTemplates={expandTemplates}
      />
    </div>
  );
}
