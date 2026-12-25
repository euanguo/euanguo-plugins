import { useCallback, useEffect, useState } from "react";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Avatar, AvatarFallback } from "@bb-ui/avatar";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import {
  SettingsList,
  SettingsListItem,
  SettingsSection,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { useStewardRpc, useStewardsList } from "../hooks/use-steward-rpc.ts";
import type { StewardChatRecord, StewardHomeFilesSnapshot } from "../lib/domain/types.ts";

function initialsOf(name: string, glyph?: string): string {
  if (glyph?.trim()) return glyph.trim().slice(0, 2).toUpperCase();
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  return name.trim().slice(0, 2).toUpperCase() || "ST";
}

export function useStewardBadge() {
  const { stewards } = useStewardsList();
  let needsYou = 0;
  for (const entry of stewards) {
    needsYou += entry.now.needsYouCount;
  }
  if (needsYou <= 0) return null;
  return {
    count: needsYou,
    label: `${needsYou} steward item${needsYou === 1 ? "" : "s"} need attention`,
  };
}

export function StewardSidebarShell(_props: PluginNavPanelProps) {
  const { stewards, loading, error, refresh } = useStewardsList();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-sm font-medium text-foreground">Stewards</span>
        <Button variant="ghost" size="sm" onClick={refresh}>
          Refresh
        </Button>
      </div>
      <Separator />
      <ScrollArea className="flex-1 p-2">
        {loading ? (
          <div className="space-y-2 p-1">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <Alert variant="destructive">
            <AlertTitle>Failed to load stewards</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : stewards.length === 0 ? (
          <EmptyStatePanel className="mt-2">
            No stewards yet. Create one from the Steward panel or CLI.
          </EmptyStatePanel>
        ) : (
          <div className="space-y-1.5">
            {stewards.map(({ steward, now }) => (
              <div
                key={steward.id}
                className="flex items-center gap-2.5 rounded-md border border-border bg-card px-2.5 py-2"
              >
                <Avatar className="size-7">
                  <AvatarFallback>
                    {initialsOf(steward.name, steward.avatar.glyph)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">
                    {steward.name}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {now.headline}
                  </div>
                </div>
                {now.needsYouCount > 0 ? (
                  <Badge variant="default">{now.needsYouCount}</Badge>
                ) : steward.paused ? (
                  <Pill variant="outline" size="sm">
                    Paused
                  </Pill>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

export function StewardMainShell(_props: PluginNavPanelProps) {
  const { stewards, loading, error } = useStewardsList();

  if (loading) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertTitle>Steward unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (stewards.length === 0) {
    return (
      <div className="p-6">
        <EmptyStatePanel>
          Steward foundation is active. No persistent stewards have been provisioned yet.
        </EmptyStatePanel>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="grid gap-3 p-4">
        {stewards.map(({ steward, now }) => (
          <Card key={steward.id}>
            <CardHeader className="pb-2">
              <div className="flex items-center gap-3">
                <Avatar className="size-8">
                  <AvatarFallback>
                    {initialsOf(steward.name, steward.avatar.glyph)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <CardTitle className="truncate text-sm">{steward.name}</CardTitle>
                  <CardDescription className="truncate">
                    {steward.tagline || `${steward.providerId} / ${steward.model}`}
                  </CardDescription>
                </div>
                <Badge variant={now.needsYouCount > 0 ? "default" : "secondary"}>
                  {now.headline}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-1.5 pt-0">
              <Pill variant="outline" size="sm">
                {steward.providerId}/{steward.model}
              </Pill>
              <Pill variant="secondary" size="sm">
                follow-up: {steward.followUpMode}
              </Pill>
              <Pill variant="secondary" size="sm">
                first-run: {steward.firstRunState}
              </Pill>
            </CardContent>
          </Card>
        ))}
      </div>
    </ScrollArea>
  );
}

export function StewardHomeTabShell(_props: PluginNavPanelProps) {
  const rpc = useStewardRpc();
  const { stewards, loading } = useStewardsList();
  const active = stewards[0]?.steward ?? null;
  const [homeFiles, setHomeFiles] = useState<StewardHomeFilesSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadHome = useCallback(
    async (stewardId: string) => {
      try {
        const snapshot = await rpc.call("getHomeFiles", { stewardId });
        setHomeFiles(snapshot);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    },
    [rpc],
  );

  useEffect(() => {
    if (!active) {
      setHomeFiles(null);
      return;
    }
    void loadHome(active.id);
  }, [active, loadHome]);

  if (loading) {
    return (
      <div className="p-4">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (!active) {
    return (
      <div className="p-4">
        <EmptyStatePanel>
          Create a steward to inspect its persistent Home files and memory index.
        </EmptyStatePanel>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="space-y-3 p-4">
        {loadError ? (
          <Alert variant="destructive">
            <AlertTitle>Unable to load Steward Home</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : homeFiles ? (
          <>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{active.name} Home</CardTitle>
                <CardDescription className="break-all">{homeFiles.homePath}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-1.5 pt-0">
                <Pill variant="outline" size="sm">
                  {homeFiles.topics.length} topic note(s)
                </Pill>
                <Pill variant="outline" size="sm">
                  {homeFiles.journalMonths.length} journal month(s)
                </Pill>
                <Pill variant="outline" size="sm">
                  {homeFiles.skills.length} skill(s)
                </Pill>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">MEMORY.md</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <pre className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                  {homeFiles.memory.content || "(empty)"}
                </pre>
              </CardContent>
            </Card>
          </>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </div>
    </ScrollArea>
  );
}

export function StewardChatsTabShell(_props: PluginNavPanelProps) {
  const rpc = useStewardRpc();
  const { stewards, loading } = useStewardsList();
  const active = stewards[0]?.steward ?? null;
  const [chats, setChats] = useState<readonly StewardChatRecord[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setChats([]);
      return;
    }
    let cancelled = false;
    void rpc
      .call("listChats", { stewardId: active.id })
      .then((res) => {
        if (!cancelled) {
          setChats(res.chats);
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, rpc]);

  if (loading) {
    return (
      <div className="p-4">
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  if (!active) {
    return (
      <div className="p-4">
        <EmptyStatePanel>No steward selected.</EmptyStatePanel>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="space-y-2 p-4">
        {loadError ? (
          <Alert variant="destructive">
            <AlertTitle>Unable to load chats</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : chats.length === 0 ? (
          <EmptyStatePanel>No chats yet for {active.name}.</EmptyStatePanel>
        ) : (
          chats.map((chat) => (
            <Card key={chat.id}>
              <CardHeader className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="truncate text-sm">{chat.title}</CardTitle>
                  <Badge variant="outline">{chat.kind}</Badge>
                </div>
                <CardDescription>
                  Status: {chat.status}
                  {chat.branchName ? ` · branch: ${chat.branchName}` : ""}
                </CardDescription>
              </CardHeader>
            </Card>
          ))
        )}
      </div>
    </ScrollArea>
  );
}

export function StewardSettingsShell() {
  const { stewards, loading, error } = useStewardsList();

  return (
    <div className="space-y-4">
      <SettingsSection
        title="Steward Runtime"
        description="Persistent file-backed stewards with hold: user home environments, CAS memory, and hidden Home/Topic sessions."
      >
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : error ? (
          <Alert variant="destructive">
            <AlertTitle>Error loading stewards</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <SettingsList label="Configured stewards">
            {stewards.length === 0 ? (
              <SettingsListItem
                title="No stewards configured"
                description="Provision a steward via RPC or future Wave 3 onboarding."
              />
            ) : (
              stewards.map(({ steward, now }) => (
                <SettingsListItem
                  key={steward.id}
                  title={steward.name}
                  badge={steward.firstRunState}
                  meta={[`${steward.providerId}/${steward.model}`, now.headline]}
                  description={steward.homePath ?? "No home path assigned"}
                />
              ))
            )}
          </SettingsList>
        )}
      </SettingsSection>
    </div>
  );
}
