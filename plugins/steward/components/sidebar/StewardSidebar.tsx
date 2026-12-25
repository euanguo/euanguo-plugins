import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_INPUT_HEIGHT_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import {
  useAllSchedules,
  useBbHosts,
  useChannelsList,
  useStewardSettings,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import {
  parseStewardRoute,
  type StewardAppRoute,
} from "../../lib/ui/route.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { NewChannelDialog } from "../create/NewChannelDialog.tsx";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardChannelRow } from "./StewardChannelRow.tsx";
import { StewardSidebarRow } from "./StewardSidebarRow.tsx";

function isRouteInbox(route: StewardAppRoute): boolean {
  return route.view === "inbox";
}
function isRouteRoutines(route: StewardAppRoute): boolean {
  return route.view === "routines";
}
function isRouteConsole(route: StewardAppRoute): boolean {
  return route.view === "console";
}

export function StewardSidebar({ subPath }: PluginNavPanelProps) {
  const { t } = useStewardI18n();
  const {
    stewards,
    loading: stewardsLoading,
    error: stewardsError,
    refresh: refreshStewards,
  } = useStewardsList();
  const {
    channels,
    loading: channelsLoading,
    error: channelsError,
    refresh: refreshChannels,
  } = useChannelsList({ pauseWhenHidden: false });
  const { schedules } = useAllSchedules({ pauseWhenHidden: false });
  const { settings } = useStewardSettings();
  const { hosts } = useBbHosts();
  const navigate = useStewardNavigate();
  const route = useMemo(() => parseStewardRoute(subPath), [subPath]);

  const [query, setQuery] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [expandTemplates, setExpandTemplates] = useState(false);
  const [channelOpen, setChannelOpen] = useState(false);
  const openTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
      }
    };
  }, []);

  const openCreateStewardDialog = (withTemplates: boolean) => {
    setExpandTemplates(withTemplates);
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
    }
    // Defer past mobile DropdownMenu/sheet close transition so dialog isn't dismissed.
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setCreateOpen(true);
    }, 60);
  };

  const normalizedQuery = query.trim().toLowerCase();

  const filteredStewards = useMemo(() => {
    if (!normalizedQuery) return stewards;
    return stewards.filter(({ steward, now }) => {
      return (
        steward.name.toLowerCase().includes(normalizedQuery) ||
        steward.tagline.toLowerCase().includes(normalizedQuery) ||
        (steward.folderName ?? "").toLowerCase().includes(normalizedQuery) ||
        now.headline.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [stewards, normalizedQuery]);

  const filteredChannels = useMemo(() => {
    if (!normalizedQuery) return channels;
    return channels.filter((channel) => {
      const hay = `${channel.name}\n${channel.description}\n${channel.lastMessagePreview ?? ""}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [channels, normalizedQuery]);

  const { ungrouped, folders } = useMemo(() => {
    const top: StewardSummaryView[] = [];
    const byFolder = new Map<string, StewardSummaryView[]>();
    for (const entry of filteredStewards) {
      const folder = entry.steward.folderName?.trim();
      if (!folder) {
        top.push(entry);
        continue;
      }
      const list = byFolder.get(folder) ?? [];
      list.push(entry);
      byFolder.set(folder, list);
    }
    const sortedFolders = [...byFolder.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return { ungrouped: top, folders: sortedFolders };
  }, [filteredStewards]);

  const toggleFolder = (folder: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });
  };

  const needsYouTotal = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.needsYouCount, 0),
    [stewards],
  );
  const unseenTotal = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.unseenCount, 0),
    [stewards],
  );
  const enabledScheduleCount = useMemo(
    () => schedules.filter((schedule) => schedule.enabled).length,
    [schedules],
  );

  const hostConnectedById = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const host of hosts) {
      map.set(host.id, host.connected);
    }
    return map;
  }, [hosts]);

  const globalPaused = Boolean(settings?.globalPaused);
  const anyHostOffline = hosts.some((host) => !host.connected);
  const consoleAlert = globalPaused || anyHostOffline;

  const activeStewardSlug = route.view === "steward" ? route.slug : null;
  const activeChannelId = route.view === "channel" ? route.channelId : null;

  const handleStewardDeleted = (deletedId: string) => {
    const deleted = stewards.find((entry) => entry.steward.id === deletedId);
    const remaining = stewards.filter((entry) => entry.steward.id !== deletedId);
    if (deleted && activeStewardSlug === deleted.steward.slug) {
      if (remaining[0]) {
        navigate.toSteward(remaining[0].steward.slug, null, { replace: true });
      } else {
        navigate.toInbox("needs_you", { replace: true });
      }
    }
    void refreshChannels();
  };

  const handleChannelDeleted = (deletedId: string) => {
    if (activeChannelId === deletedId) {
      navigate.toInbox("needs_you", { replace: true });
    }
  };

  const hasQuery = normalizedQuery.length > 0;
  const noMatches =
    hasQuery &&
    filteredStewards.length === 0 &&
    filteredChannels.length === 0;

  return (
    <div
      data-bb-plugin="steward"
      data-steward-scroll=""
      className="flex h-full min-h-0 flex-col bg-sidebar"
    >
      <div className="shrink-0 space-y-0.5 p-2">
        <Button
          type="button"
          variant={isRouteInbox(route) ? "secondary" : "ghost"}
          className="h-9 w-full justify-between gap-2 px-2.5 font-normal"
          onClick={() => navigate.toInbox("needs_you")}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon
              name="steward-inbox"
              className="size-4 text-amber-500"
              aria-hidden="true"
            />
            {t("nav.inbox")}
          </span>
          {needsYouTotal > 0 ? (
            <Badge className="steward-status-pill steward-status-pill-needs_you h-5 min-w-5 justify-center px-1.5 text-[10px] tabular-nums">
              {needsYouTotal > 99 ? "99+" : needsYouTotal}
            </Badge>
          ) : unseenTotal > 0 ? (
            <span
              role="img"
              aria-label={t("sidebar.unseen", { count: unseenTotal })}
              className="size-2 shrink-0 rounded-full bg-primary"
            />
          ) : null}
        </Button>

        <Button
          type="button"
          variant={isRouteRoutines(route) ? "secondary" : "ghost"}
          className="h-9 w-full justify-between gap-2 px-2.5 font-normal"
          onClick={() => navigate.toRoutines("list")}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon
              name="steward-routines"
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            {t("nav.routines")}
          </span>
          {enabledScheduleCount > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {enabledScheduleCount}
            </span>
          ) : null}
        </Button>

        <Button
          type="button"
          variant={isRouteConsole(route) ? "secondary" : "ghost"}
          className="h-9 w-full justify-between gap-2 px-2.5 font-normal"
          onClick={() => navigate.toConsole()}
        >
          <span className="flex items-center gap-2 text-[13px] font-medium">
            <Icon
              name="steward-console"
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            {t("nav.console")}
          </span>
          {consoleAlert ? (
            <span
              role="img"
              aria-label={
                globalPaused ? t("console.globalPause") : t("console.hostOffline")
              }
              className={`size-2 shrink-0 rounded-full ${
                globalPaused ? "bg-destructive" : "bg-amber-500"
              }`}
            />
          ) : null}
        </Button>
      </div>

      <Separator />

      <ScrollArea
        className="min-h-0 flex-1 px-2 py-2"
        viewportProps={{
          className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
        }}
      >
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1 py-0.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t("nav.stewards")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("nav.newSteward")}
              className="size-9 shrink-0 p-0 md:size-7"
              onClick={() => openCreateStewardDialog(false)}
            >
              <Icon name="Plus" className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="relative">
            <Icon
              name="Search"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              aria-label={t("sidebar.filterPlaceholder")}
              placeholder={t("sidebar.filterPlaceholder")}
              className={`${COARSE_POINTER_INPUT_HEIGHT_CLASS} pl-8 text-xs`}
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

          {stewardsLoading && stewards.length === 0 ? (
            <div className="space-y-2 px-0.5 pt-1">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : stewardsError && stewards.length === 0 ? (
            <div className="pt-1">
              <StewardErrorBanner
                title={t("common.error")}
                message={stewardsError}
                onRetry={refreshStewards}
              />
            </div>
          ) : noMatches ? (
            <EmptyStatePanel className="mt-1 space-y-2">
              <p className="text-xs">
                {t("sidebar.noMatch", { query: query.trim() })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setQuery("")}
              >
                {t("sidebar.clearSearch")}
              </Button>
            </EmptyStatePanel>
          ) : (
            <div className="space-y-2 pt-1">
              {stewards.length === 0 ? (
                <EmptyStatePanel className="space-y-2.5">
                  <p className="text-sm font-medium text-foreground">
                    {t("sidebar.noStewards")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("sidebar.noStewardsHint")}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openCreateStewardDialog(true)}
                  >
                    {t("sidebar.browseTemplates")}
                  </Button>
                </EmptyStatePanel>
              ) : (
                <>
                  {ungrouped.length > 0 ? (
                    <div className="space-y-0.5">
                      {ungrouped.map((entry) => (
                        <StewardSidebarRow
                          key={entry.steward.id}
                          summary={entry}
                          active={activeStewardSlug === entry.steward.slug}
                          hostOnline={
                            entry.steward.hostId
                              ? hostConnectedById.get(entry.steward.hostId) ?? null
                              : null
                          }
                          onDeleted={handleStewardDeleted}
                        />
                      ))}
                    </div>
                  ) : null}

                  {folders.map(([folder, entries]) => {
                    const isOpen =
                      !collapsedFolders.has(folder) || Boolean(query.trim());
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
                            <span className="min-w-0 flex-1 truncate text-left font-medium">
                              {folder}
                            </span>
                            <span className="shrink-0 text-xs tabular-nums">
                              {entries.length}
                            </span>
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="space-y-0.5 pt-0.5">
                          {entries.map((entry) => (
                            <StewardSidebarRow
                              key={entry.steward.id}
                              summary={entry}
                              active={
                                activeStewardSlug === entry.steward.slug
                              }
                              hostOnline={
                                entry.steward.hostId
                                  ? hostConnectedById.get(
                                      entry.steward.hostId,
                                    ) ?? null
                                  : null
                              }
                              onDeleted={handleStewardDeleted}
                            />
                          ))}
                        </CollapsibleContent>
                      </Collapsible>
                    );
                  })}
                </>
              )}
            </div>
          )}

          <Separator className="my-3" />

          <div className="flex items-center justify-between px-1 py-0.5">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t("nav.channels")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("nav.newChannel")}
              className="size-9 shrink-0 p-0 md:size-7"
              onClick={() => setChannelOpen(true)}
            >
              <Icon name="Plus" className="size-4" aria-hidden="true" />
            </Button>
          </div>

          {channelsError && channels.length === 0 ? (
            <StewardErrorBanner
              title={t("common.error")}
              message={channelsError}
              onRetry={refreshChannels}
            />
          ) : channelsLoading && channels.length === 0 ? (
            <div className="space-y-2 px-0.5">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : filteredChannels.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              {hasQuery ? t("sidebar.noMatch", { query: query.trim() }) : t("sidebar.channelsEmpty")}
            </p>
          ) : (
            <div className="space-y-0.5">
              {filteredChannels.map((channel) => (
                <StewardChannelRow
                  key={channel.id}
                  channel={channel}
                  active={activeChannelId === channel.id}
                  onDeleted={handleChannelDeleted}
                />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>

      <NewStewardDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        initialExpandTemplates={expandTemplates}
      />

      <NewChannelDialog
        open={channelOpen}
        onOpenChange={setChannelOpen}
        stewards={stewards}
        onCreated={(channel) => navigate.toChannel(channel.id)}
      />
    </div>
  );
}
