import { useCallback, useEffect, useRef, useState } from "react";
import {
  Markdown,
  experimental_copyToClipboard,
  experimental_showErrorToast,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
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
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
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
import { MessageTime, formatDayMessageTime } from "@bb-ui/message-time";
import { OverflowFade } from "@bb-ui/overflow-fade";
import { Pill } from "@bb-ui/pill";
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
  DataSourceDto,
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
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<DataSourceDto | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const tabScrollRef = useRef<HTMLDivElement>(null);
  const [tabOverflow, setTabOverflow] = useState({ left: false, right: false });

  const updateTabOverflow = useCallback(() => {
    const el = tabScrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.scrollLeft - el.clientWidth > 2;
    setTabOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    updateTabOverflow();
    window.addEventListener("resize", updateTabOverflow, { passive: true });
    return () => window.removeEventListener("resize", updateTabOverflow);
  }, [updateTabOverflow]);

  async function handleCopyDraft(itemId: string, text: string) {
    const ok = await experimental_copyToClipboard({ text });
    if (ok) {
      setCopiedId(itemId);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === itemId ? null : prev));
      }, 1500);
    }
  }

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
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to save data source",
      });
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
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to sync data sources",
      });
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

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await rpc.call("deleteDataSource", { sourceId: deleteTarget.id });
      setDeleteTarget(null);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to remove data source",
      });
    } finally {
      setDeleteBusy(false);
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

  const now = new Date();

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
            {t("briefingsAllTitle")}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {sources.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 sm:h-8"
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
              className="h-9 sm:h-8"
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
          <div className="relative min-w-0">
            <div
              ref={tabScrollRef}
              onScroll={updateTabOverflow}
              className="concierge-no-scrollbar overflow-x-auto"
            >
              <TabsList className="w-max min-w-full justify-start">
                <TabsTrigger value="all" className="shrink-0">
                  {locale === "zh" ? "全部" : "All"}
                </TabsTrigger>
                <TabsTrigger value="now" className="shrink-0">
                  {t("horizonNow")}
                </TabsTrigger>
                <TabsTrigger value="next" className="shrink-0">
                  {t("horizonNext")}
                </TabsTrigger>
                <TabsTrigger value="later" className="shrink-0">
                  {t("horizonLater")}
                </TabsTrigger>
                <TabsTrigger value="nice_to_know" className="shrink-0">
                  {t("horizonNice")}
                </TabsTrigger>
              </TabsList>
            </div>
            {tabOverflow.left ? (
              <OverflowFade placement="left" size="default" />
            ) : null}
            {tabOverflow.right ? (
              <OverflowFade placement="right" size="default" />
            ) : null}
          </div>
        </Tabs>

        {items.length === 0 ? (
          <EmptyStatePanel>{t("noBriefings")}</EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <Card key={item.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <CardTitle className="text-sm">{item.title}</CardTitle>
                    <Pill variant="outline" size="sm" className="w-fit shrink-0">
                      {formatSourceKindLabel(item.sourceKind, locale)} ·{" "}
                      {formatHorizonLabel(item.horizon, locale)}
                    </Pill>
                  </div>
                  <CardDescription>{item.summary}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  {item.draftReply ? (
                    <div className="rounded-md border border-border/60 bg-muted/30 p-2.5 text-xs text-muted-foreground">
                      <Markdown content={item.draftReply} className="text-xs" />
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {agents.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={() => void handleDelegate(item.id, item.agentId)}
                      >
                        {t("delegateAgent")}
                      </Button>
                    ) : null}
                    {item.draftReply ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() =>
                          void handleCopyDraft(item.id, item.draftReply ?? "")
                        }
                      >
                        <Icon
                          name={copiedId === item.id ? "Check" : "Copy"}
                          className="size-3.5"
                        />
                        {t("copyDraft")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs"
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
                      variant="outline"
                      className="h-8 text-xs"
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
                  <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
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
                          <MessageTime
                            timestamp={src.lastSyncAt}
                            label={formatDayMessageTime(src.lastSyncAt, now)}
                          />
                        </p>
                      ) : null}
                      {src.lastError ? (
                        <p className="text-xs text-destructive-text">
                          {src.lastError}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2 sm:shrink-0 sm:border-t-0 sm:pt-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2.5 text-xs"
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
                        className="h-8 px-2.5 text-xs"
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
                        className="ml-auto size-8 sm:ml-0"
                        aria-label={`Remove ${src.name}`}
                        onClick={() => setDeleteTarget(src)}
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

        <ConfirmDeleteDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
        >
          <ConfirmDeleteDialogContent
            title={t("deleteAgent").includes("助理") ? "移除数据源" : "Remove data source"}
            description={`${deleteTarget?.name ?? ""}: ${t("deleteSourceConfirmBody")}`}
            confirmLabel={locale === "zh" ? "移除" : "Remove"}
            pending={deleteBusy}
            onConfirm={() => void handleConfirmDelete()}
            onCancel={() => setDeleteTarget(null)}
          />
        </ConfirmDeleteDialog>

        <Dialog open={sourceModalOpen} onOpenChange={setSourceModalOpen}>
          <DialogContent
            data-bb-plugin="concierge"
            className={`${Z_DIALOG} max-w-md`}
          >
            <DialogHeader className="shrink-0">
              <DialogTitle>{t("addSource")}</DialogTitle>
            </DialogHeader>
            <div className="max-h-[62dvh] space-y-3 overflow-y-auto py-2 pr-1">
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
                <Label>
                  {locale === "zh" ? "目标地址 / 路径 / 命令" : "URL / Path / Command"}
                </Label>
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
            <DialogFooter className="shrink-0">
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
