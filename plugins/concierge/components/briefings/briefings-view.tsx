import { useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useConciergeBriefings } from "../../hooks/use-concierge-data.ts";
import type {
  AgentSummaryDto,
  BriefingHorizon,
  DataSourceKind,
} from "../../lib/schemas/concierge.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  formatHorizonLabel,
  formatSourceKindLabel,
} from "../ui/concierge-badges.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

const AUTO_VALUE = "__auto__";

function targetPlaceholder(kind: DataSourceKind): string {
  switch (kind) {
    case "rss":
      return "https://example.com/feed.xml";
    case "calendar":
      return "calendar:macos | https://example.com/cal.ics | google-calendar:primary";
    case "email":
      return "maildir:/Users/example/Mail | gmail:inbox | imaps://mail.example.com/INBOX";
    case "notion":
      return "notion:search | notion:db:<database-uuid>";
    case "local_vault":
      return "/Users/example/Vault";
    case "mcp_cli":
      return "node /Users/example/briefings-probe.mjs";
  }
}

export function BriefingsView({
  agents,
}: {
  agents: readonly AgentSummaryDto[];
}) {
  const [horizonFilter, setHorizonFilter] = useState<string>("all");
  const queryHorizon =
    horizonFilter === "all" ? undefined : (horizonFilter as BriefingHorizon);
  const { items, sources, refresh } = useConciergeBriefings(queryHorizon);
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const { locale, t } = useConciergeLocale();

  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [sourceName, setSourceName] = useState("");
  const [sourceKind, setSourceKind] = useState<DataSourceKind>("rss");
  const [sourceTarget, setSourceTarget] = useState("");
  const [sourceAgentId, setSourceAgentId] = useState<string>(AUTO_VALUE);
  const [busy, setBusy] = useState(false);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  async function handleSaveSource() {
    if (!sourceName.trim() || !sourceTarget.trim()) return;
    setBusy(true);
    setSyncNotice(null);
    try {
      await rpc.call("saveDataSource", {
        name: sourceName.trim(),
        kind: sourceKind,
        target: sourceTarget.trim(),
        agentId: sourceAgentId === AUTO_VALUE ? null : sourceAgentId,
        enabled: true,
        readOnly: true,
      });
      setSourceName("");
      setSourceTarget("");
      setSourceModalOpen(false);
      refresh();
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncAll() {
    setBusySourceId("__all__");
    setSyncNotice(null);
    try {
      const res = await rpc.call("syncAllDataSources", {});
      setSyncNotice(
        locale === "zh"
          ? `已同步 ${res.syncedSources} 个数据源，更新 ${res.syncedItems} 条简报。`
          : `Synced ${res.syncedSources} source(s), updated ${res.syncedItems} item(s).`,
      );
      refresh();
    } finally {
      setBusySourceId(null);
    }
  }

  async function handleSyncOne(sourceId: string) {
    setBusySourceId(sourceId);
    setSyncNotice(null);
    try {
      const res = await rpc.call("syncDataSource", { sourceId });
      setSyncNotice(
        res.auditNote
          ? `${res.source.name}: ${res.syncedCount} item(s) — ${res.auditNote}`
          : `${res.source.name}: ${res.syncedCount} item(s) synced.`,
      );
      refresh();
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : String(err));
      refresh();
    } finally {
      setBusySourceId(null);
    }
  }

  async function handleDelegate(itemId: string, preferredAgentId: string | null) {
    const targetAgent = preferredAgentId ?? agents[0]?.id;
    if (!targetAgent) return;
    await rpc.call("delegateBriefing", { itemId, agentId: targetAgent });
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath({
        view: "agent",
        agentId: targetAgent,
      }),
    });
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight">
            {t("briefingsAllTitle")}
          </h1>
          <div className="flex items-center gap-2">
            {sources.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busySourceId === "__all__"}
                onClick={() => void handleSyncAll()}
              >
                <Icon name="RefreshCw" className="size-3.5" />
                {t("syncAllSources")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              onClick={() => setSourceModalOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("addSource")}
            </Button>
          </div>
        </div>

        {syncNotice ? (
          <p className="text-xs text-muted-foreground" role="status">
            {syncNotice}
          </p>
        ) : null}

        {sources.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
            <span className="mr-1 text-[11px] font-medium text-muted-foreground">
              {locale === "zh" ? "数据源状态" : "Sources"}:
            </span>
            {sources.map((src) => (
              <Badge
                key={src.id}
                variant="outline"
                className={
                  src.preflightStatus === "passed"
                    ? "concierge-badge-success text-[11px]"
                    : src.preflightStatus === "failed"
                      ? "concierge-badge-danger text-[11px]"
                      : "text-[11px]"
                }
              >
                {src.name} ·{" "}
                {src.preflightStatus === "passed"
                  ? t("preflightPass")
                  : src.preflightStatus === "failed"
                    ? t("preflightFail")
                    : t("preflightUntested")}
              </Badge>
            ))}
          </div>
        ) : null}

        <Tabs value={horizonFilter} onValueChange={setHorizonFilter}>
          <TabsList>
            <TabsTrigger value="all">
              {locale === "zh" ? "全部" : "All"}
            </TabsTrigger>
            <TabsTrigger value="now">{t("horizonNow")}</TabsTrigger>
            <TabsTrigger value="next">{t("horizonNext")}</TabsTrigger>
            <TabsTrigger value="later">{t("horizonLater")}</TabsTrigger>
            <TabsTrigger value="nice_to_know">{t("horizonNice")}</TabsTrigger>
          </TabsList>
        </Tabs>

        {items.length === 0 ? (
          <EmptyStatePanel>{t("noBriefings")}</EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <Card key={item.id}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-sm">{item.title}</CardTitle>
                    <Badge variant="outline">
                      {formatSourceKindLabel(item.sourceKind, locale)} ·{" "}
                      {formatHorizonLabel(item.horizon, locale)}
                    </Badge>
                  </div>
                  <CardDescription>{item.summary}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {item.draftReply ? (
                    <p className="whitespace-pre-wrap rounded-md border border-border/60 bg-muted/30 p-2.5 text-xs text-muted-foreground">
                      {item.draftReply}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {agents.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => void handleDelegate(item.id, item.agentId)}
                      >
                        {t("delegateAgent")}
                      </Button>
                    ) : null}
                    {item.draftReply ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        onClick={() =>
                          void navigator.clipboard?.writeText(item.draftReply ?? "")
                        }
                      >
                        {t("copyDraft")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={() =>
                        void rpc
                          .call("updateBriefingStatus", {
                            itemId: item.id,
                            status: "done",
                          })
                          .then(refresh)
                      }
                    >
                      {t("markDone")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() =>
                        void rpc
                          .call("updateBriefingStatus", {
                            itemId: item.id,
                            status: "snoozed",
                            snoozedUntil: Date.now() + 3_600_000,
                          })
                          .then(refresh)
                      }
                    >
                      {t("snooze1h")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <section className="space-y-3 pt-2">
          <h2 className="text-sm font-medium text-muted-foreground">
            {locale === "zh" ? "已登记数据源 (4+1)" : "Registered Data Sources"}
          </h2>
          {sources.length === 0 ? (
            <EmptyStatePanel>{t("noSources")}</EmptyStatePanel>
          ) : (
            <div className="space-y-2">
              {sources.map((src) => (
                <Card key={src.id}>
                  <CardContent className="flex items-center justify-between gap-3 p-3.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {src.name}
                        </span>
                        <Badge variant="secondary">
                          {formatSourceKindLabel(src.kind, locale)}
                        </Badge>
                        <Badge
                          className={
                            src.preflightStatus === "passed"
                              ? "concierge-badge-success"
                              : src.preflightStatus === "failed"
                                ? "concierge-badge-danger"
                                : ""
                          }
                        >
                          {src.preflightStatus === "passed"
                            ? t("preflightPass")
                            : src.preflightStatus === "failed"
                              ? t("preflightFail")
                              : t("preflightUntested")}
                        </Badge>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {src.preflightMessage || src.target}
                      </p>
                      {src.lastSyncAt ? (
                        <p className="text-[11px] text-muted-foreground/80">
                          {t("sourceLastSync")}:{" "}
                          {new Date(src.lastSyncAt).toLocaleString()}
                        </p>
                      ) : null}
                      {src.lastError ? (
                        <p className="text-xs text-destructive-text">
                          {src.lastError}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={busySourceId === src.id}
                        onClick={() => {
                          setBusySourceId(src.id);
                          void rpc
                            .call("runSourcePreflight", { sourceId: src.id })
                            .then(refresh)
                            .finally(() => setBusySourceId(null));
                        }}
                      >
                        {t("runPreflight")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={busySourceId === src.id}
                        onClick={() => void handleSyncOne(src.id)}
                      >
                        {busySourceId === src.id
                          ? t("sourceSyncing")
                          : t("syncSourceNow")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Remove ${src.name}`}
                        onClick={() =>
                          void rpc
                            .call("deleteDataSource", { sourceId: src.id })
                            .then(refresh)
                        }
                      >
                        <Icon name="Trash2" className="size-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </section>

        <Dialog open={sourceModalOpen} onOpenChange={setSourceModalOpen}>
          <DialogContent
            data-bb-plugin="concierge"
            className={`${Z_DIALOG} max-w-md`}
          >
            <DialogHeader>
              <DialogTitle>{t("addSource")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "名称" : "Name"}</Label>
                <Input
                  value={sourceName}
                  placeholder="Engineering RSS / Personal Calendar"
                  onChange={(e) => setSourceName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "源类型" : "Source Kind"}</Label>
                <Select
                  value={sourceKind}
                  onValueChange={(v) => setSourceKind(v as DataSourceKind)}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value="rss">RSS / Atom</SelectItem>
                    <SelectItem value="calendar">Calendar (macOS / ICS / Google)</SelectItem>
                    <SelectItem value="email">Email (Maildir / Gmail / IMAP, Keep-unread)</SelectItem>
                    <SelectItem value="notion">Notion (Read-only)</SelectItem>
                    <SelectItem value="local_vault">Local Obsidian / MD Vault</SelectItem>
                    <SelectItem value="mcp_cli">CLI / Probe Source</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "目标地址 / 路径 / 命令" : "URL / Path / Command"}</Label>
                <Input
                  value={sourceTarget}
                  placeholder={targetPlaceholder(sourceKind)}
                  onChange={(e) => setSourceTarget(e.target.value)}
                />
              </div>
              {agents.length > 0 ? (
                <div className="space-y-1.5">
                  <Label>{t("chooseAgent")}</Label>
                  <Select value={sourceAgentId} onValueChange={setSourceAgentId}>
                    <SelectTrigger data-bb-plugin="concierge">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="concierge">
                      <SelectItem value={AUTO_VALUE}>
                        {locale === "zh" ? "默认（按需指派）" : "Unassigned"}
                      </SelectItem>
                      {agents.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.avatarEmoji} {a.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSourceModalOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={busy || !sourceName.trim() || !sourceTarget.trim()}
                onClick={() => void handleSaveSource()}
              >
                {t("save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ScrollArea>
  );
}
