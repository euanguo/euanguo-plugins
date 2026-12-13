import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  useAsyncAction,
  useConciergeBriefings,
  useKeyedAsyncAction,
} from "../../hooks/index.ts";
import type {
  AgentSummaryDto,
  DataSourceDto,
  DataSourceKind,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { formatSourceKindLabel } from "../ui/concierge-badges.ts";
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

export function SourcesPanel({
  agents,
  modalOpen,
  onModalOpenChange,
}: {
  agents: readonly AgentSummaryDto[];
  modalOpen?: boolean;
  onModalOpenChange?: (open: boolean) => void;
}) {
  const { sources, refresh } = useConciergeBriefings();
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();

  const [internalModalOpen, setInternalModalOpen] = useState(false);
  const sourceModalOpen = modalOpen ?? internalModalOpen;
  const setSourceModalOpen = onModalOpenChange ?? setInternalModalOpen;

  const [sourceName, setSourceName] = useState("");
  const [sourceKind, setSourceKind] = useState<DataSourceKind>("rss");
  const [sourceTarget, setSourceTarget] = useState("");
  const [sourceAgentId, setSourceAgentId] = useState<string>(AUTO_VALUE);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DataSourceDto | null>(null);

  const saveAction = useAsyncAction();
  const deleteAction = useAsyncAction();
  const syncAction = useKeyedAsyncAction<string>();

  async function handleSaveSource() {
    if (!sourceName.trim() || !sourceTarget.trim()) return;
    setSyncNotice(null);
    await saveAction.run(
      () =>
        rpc.call("saveDataSource", {
          name: sourceName.trim(),
          kind: sourceKind,
          target: sourceTarget.trim(),
          agentId: sourceAgentId === AUTO_VALUE ? null : sourceAgentId,
          enabled: true,
          readOnly: true,
        }),
      {
        fallbackMessage: "Failed to save data source",
        onSuccess: () => {
          setSourceName("");
          setSourceTarget("");
          setSourceModalOpen(false);
          refresh();
        },
        onError: (_err, msg) => {
          setSyncNotice(msg);
        },
      },
    );
  }

  async function handleSyncAll() {
    setSyncNotice(null);
    await syncAction.run(
      "__all__",
      () => rpc.call("syncAllDataSources", {}),
      {
        fallbackMessage: "Failed to sync data sources",
        onSuccess: (res) => {
          setSyncNotice(
            locale === "zh"
              ? `已同步 ${res.syncedSources} 个数据源，更新 ${res.syncedItems} 条简报。`
              : `Synced ${res.syncedSources} source(s), updated ${res.syncedItems} item(s).`,
          );
          refresh();
        },
      },
    );
  }

  async function handleSyncOne(sourceId: string) {
    setSyncNotice(null);
    await syncAction.run(
      sourceId,
      () => rpc.call("syncDataSource", { sourceId }),
      {
        silentToast: true,
        onSuccess: (res) => {
          setSyncNotice(
            res.auditNote
              ? `${res.source.name}: ${res.syncedCount} item(s) — ${res.auditNote}`
              : `${res.source.name}: ${res.syncedCount} item(s) synced.`,
          );
          refresh();
        },
        onError: (_err, msg) => {
          setSyncNotice(msg);
          refresh();
        },
      },
    );
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    await deleteAction.run(
      () => rpc.call("deleteDataSource", { sourceId: target.id }),
      {
        fallbackMessage: "Failed to remove data source",
        onSuccess: () => {
          setDeleteTarget(null);
          refresh();
        },
      },
    );
  }

  const now = new Date();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {locale === "zh"
            ? "支持只读 RSS、日历、邮件（保留未读）、Notion/Vault 与本地探测脚本。"
            : "Read-only RSS, calendar, email (keep-unread), Notion/Vault, and CLI probe sources."}
        </p>
        <div className="flex items-center gap-2">
          {sources.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={syncAction.isBusy("__all__")}
              onClick={() => void handleSyncAll()}
            >
              <Icon name="RotateCcw" className="size-3.5" />
              {t("syncAllSources")}
            </Button>
          ) : null}
          {modalOpen === undefined ? (
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => setSourceModalOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("addSource")}
            </Button>
          ) : null}
        </div>
      </div>

      {syncNotice ? (
        <p className="text-xs text-muted-foreground" role="status">
          {syncNotice}
        </p>
      ) : null}

      {sources.length === 0 ? (
        <EmptyStatePanel className="py-10">
          <div className="flex flex-col items-center gap-2.5 text-center">
            <Icon
              name="concierge-newspaper"
              className="size-8 text-muted-foreground/60"
            />
            <p className="text-sm font-medium text-foreground">
              {t("noSources")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => setSourceModalOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("addSource")}
            </Button>
          </div>
        </EmptyStatePanel>
      ) : (
        <div className="space-y-2.5">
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
                    disabled={syncAction.isBusy(src.id)}
                    onClick={() =>
                      void syncAction.run(
                        src.id,
                        () =>
                          rpc.call("runSourcePreflight", {
                            sourceId: src.id,
                          }),
                        {
                          fallbackMessage: "Failed to run source preflight",
                          onSuccess: refresh,
                        },
                      )
                    }
                  >
                    {t("runPreflight")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={syncAction.isBusy(src.id)}
                    onClick={() => void handleSyncOne(src.id)}
                  >
                    {syncAction.isBusy(src.id)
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

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={locale === "zh" ? "移除数据源" : "Remove data source"}
          description={`${deleteTarget?.name ?? ""}: ${t("deleteSourceConfirmBody")}`}
          confirmLabel={locale === "zh" ? "移除" : "Remove"}
          pending={deleteAction.busy}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>

      <Dialog open={sourceModalOpen} onOpenChange={setSourceModalOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-md`}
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
                  <SelectItem value="calendar">
                    Calendar (macOS / ICS / Google)
                  </SelectItem>
                  <SelectItem value="email">
                    Email (Maildir / Gmail / IMAP, Keep-unread)
                  </SelectItem>
                  <SelectItem value="notion">Notion (Read-only)</SelectItem>
                  <SelectItem value="local_vault">
                    Local Obsidian / MD Vault
                  </SelectItem>
                  <SelectItem value="mcp_cli">CLI / Probe Source</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>
                {locale === "zh"
                  ? "目标地址 / 路径 / 命令"
                  : "URL / Path / Command"}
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
                        {a.name}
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
              disabled={
                saveAction.busy || !sourceName.trim() || !sourceTarget.trim()
              }
              onClick={() => void handleSaveSource()}
            >
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
