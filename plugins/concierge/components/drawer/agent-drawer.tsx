import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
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
import { Separator } from "@bb-ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@bb-ui/sheet";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { useProvidersCatalog } from "../../hooks/use-concierge-data.ts";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import { computeLineDiff } from "../../lib/domain/soul-interview.ts";
import type {
  AgentDetailDto,
  AutonomyLevel,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  exchangeStatusBadgeClass,
  workerStatusMeta,
} from "../ui/concierge-badges.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { SoulInterviewDialog } from "./soul-interview-dialog.tsx";

const AUTO_VALUE = "__auto__";

export function AgentDrawer({
  open,
  onOpenChange,
  detail,
  onUpdated,
  onDeleted,
  onInspectThread,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: AgentDetailDto | null;
  onUpdated: () => void;
  onDeleted: () => void;
  onInspectThread?: (threadId: string, title: string) => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { providers } = useProvidersCatalog();

  const agent = detail?.agent;

  const [soulText, setSoulText] = useState(
    detail?.activeSoul?.instructions ?? "",
  );
  const [soulBusy, setSoulBusy] = useState(false);
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [compareRevisionId, setCompareRevisionId] = useState<string | null>(null);

  const [memTitle, setMemTitle] = useState("");
  const [memBody, setMemBody] = useState("");
  const [memError, setMemError] = useState<string | null>(null);
  const [memBusy, setMemBusy] = useState(false);

  const [workerBusyId, setWorkerBusyId] = useState<string | null>(null);

  const [alwaysAllowText, setAlwaysAllowText] = useState(
    detail?.autonomyPolicy.alwaysAllow.join("\n") ?? "",
  );
  const [denyUnlessText, setDenyUnlessText] = useState(
    detail?.autonomyPolicy.denyUnlessAsked.join("\n") ?? "",
  );
  const [alwaysDenyText, setAlwaysDenyText] = useState(
    detail?.autonomyPolicy.alwaysDeny.join("\n") ?? "",
  );
  const [policyBusy, setPolicyBusy] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    setSoulText(detail?.activeSoul?.instructions ?? "");
  }, [detail?.activeSoul?.instructions]);

  useEffect(() => {
    setAlwaysAllowText(detail?.autonomyPolicy.alwaysAllow.join("\n") ?? "");
    setDenyUnlessText(detail?.autonomyPolicy.denyUnlessAsked.join("\n") ?? "");
    setAlwaysDenyText(detail?.autonomyPolicy.alwaysDeny.join("\n") ?? "");
  }, [
    detail?.autonomyPolicy.alwaysAllow,
    detail?.autonomyPolicy.denyUnlessAsked,
    detail?.autonomyPolicy.alwaysDeny,
  ]);

  if (!agent || !detail) return null;

  const sensitiveMemory =
    detectSensitiveContent(`${memTitle}\n${memBody}`).length > 0;

  async function handleSaveSoul() {
    if (!agent || !soulText.trim()) return;
    setSoulBusy(true);
    try {
      await rpc.call("saveSoulRevision", {
        agentId: agent.id,
        title: `Manual v${(detail?.activeSoul?.version ?? 0) + 1}`,
        instructions: soulText.trim(),
        sourceKind: "manual",
      });
      onUpdated();
    } finally {
      setSoulBusy(false);
    }
  }

  async function handleRollback(revisionId: string) {
    if (!agent) return;
    setSoulBusy(true);
    try {
      await rpc.call("rollbackSoulRevision", {
        agentId: agent.id,
        revisionId,
      });
      onUpdated();
    } finally {
      setSoulBusy(false);
    }
  }

  async function handleAddMemory() {
    if (!agent || !memTitle.trim() || !memBody.trim() || sensitiveMemory) return;
    setMemBusy(true);
    setMemError(null);
    try {
      await rpc.call("saveMemoryBlock", {
        agentId: agent.id,
        title: memTitle.trim(),
        body: memBody.trim(),
        pinned: false,
        active: true,
        source: "user",
      });
      setMemTitle("");
      setMemBody("");
      onUpdated();
    } catch (err) {
      setMemError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemBusy(false);
    }
  }

  async function handleSavePolicyRules() {
    if (!agent) return;
    setPolicyBusy(true);
    const parseList = (raw: string) =>
      raw
        .split(/[\n,]/u)
        .map((s) => s.trim())
        .filter(Boolean);
    try {
      await rpc.call("saveAutonomyPolicy", {
        agentId: agent.id,
        alwaysAllow: parseList(alwaysAllowText),
        denyUnlessAsked: parseList(denyUnlessText),
        alwaysDeny: parseList(alwaysDenyText),
      });
      onUpdated();
    } finally {
      setPolicyBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (!agent) return;
    setDeleteBusy(true);
    try {
      await rpc.call("deleteAgent", { agentId: agent.id });
      setDeleteOpen(false);
      onOpenChange(false);
      onDeleted();
    } finally {
      setDeleteBusy(false);
    }
  }

  const fdProvider = providers.find((p) => p.id === agent.frontDeskProvider);
  const wkProvider = providers.find((p) => p.id === agent.workerProvider);

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          data-bb-plugin="concierge"
          className="flex w-full flex-col sm:max-w-lg"
        >
          <SheetHeader>
            <SheetTitle>
              {agent.avatarEmoji} {agent.name}
            </SheetTitle>
            <SheetDescription>{agent.roleTitle}</SheetDescription>
          </SheetHeader>

          <Tabs defaultValue="soul-memory" className="mt-4 flex min-h-0 flex-1 flex-col">
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="soul-memory">{t("tabSoulMemory")}</TabsTrigger>
              <TabsTrigger value="workers">{t("tabWorkers")}</TabsTrigger>
              <TabsTrigger value="routines">{t("tabRoutines")}</TabsTrigger>
              <TabsTrigger value="config">{t("tabConfig")}</TabsTrigger>
            </TabsList>

            <TabsContent value="soul-memory" className="min-h-0 flex-1">
              <ScrollArea className="h-full pr-3">
                <div className="space-y-5 py-2">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label>{t("soulTitle")}</Label>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          onClick={() => setInterviewOpen(true)}
                        >
                          {t("soulInterviewBtn")}
                        </Button>
                        <Badge variant="outline">
                          v{detail.activeSoul?.version ?? 1}
                        </Badge>
                      </div>
                    </div>
                    <Textarea
                      rows={5}
                      value={soulText}
                      onChange={(e) => setSoulText(e.target.value)}
                    />
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={soulBusy || !soulText.trim()}
                        onClick={() => void handleSaveSoul()}
                      >
                        {t("soulSave")}
                      </Button>
                    </div>
                  </div>

                  {detail.soulRevisions.length > 1 ? (
                    <div className="space-y-2">
                      <Label>{t("soulHistory")}</Label>
                      <div className="space-y-1.5">
                        {detail.soulRevisions.slice(0, 6).map((rev) => (
                          <div key={rev.id} className="space-y-1.5">
                            <div className="flex items-center justify-between gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs">
                              <div className="min-w-0 flex-1">
                                <span className="font-medium">v{rev.version}</span>{" "}
                                <span className="text-muted-foreground">
                                  · {rev.sourceKind}
                                </span>
                              </div>
                              {rev.isActive ? (
                                <Badge variant="secondary">Active</Badge>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs"
                                    onClick={() =>
                                      setCompareRevisionId((prev) =>
                                        prev === rev.id ? null : rev.id,
                                      )
                                    }
                                  >
                                    {t("soulDiffPreview")}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs"
                                    disabled={soulBusy}
                                    onClick={() => void handleRollback(rev.id)}
                                  >
                                    {t("soulRollback")}
                                  </Button>
                                </div>
                              )}
                            </div>
                            {compareRevisionId === rev.id ? (
                              <div className="space-y-0.5 rounded-md border border-border/70 bg-muted/30 p-2 font-mono text-[11px]">
                                <div className="mb-1 border-b border-border/50 pb-1 text-[10px] text-muted-foreground">
                                  v{detail.activeSoul?.version ?? 1} (Active) → v
                                  {rev.version} ({rev.sourceKind})
                                </div>
                                {computeLineDiff(
                                  detail.activeSoul?.instructions ?? "",
                                  rev.instructions,
                                ).map((entry) => (
                                  <div
                                    key={`${rev.id}-${entry.kind}-${entry.oldLine ?? "x"}-${entry.newLine ?? "y"}`}
                                    className={
                                      entry.kind === "added"
                                        ? "text-emerald-600 dark:text-emerald-400"
                                        : entry.kind === "removed"
                                          ? "text-destructive-text"
                                          : "text-muted-foreground"
                                    }
                                  >
                                    {entry.kind === "added"
                                      ? "+ "
                                      : entry.kind === "removed"
                                        ? "- "
                                        : "  "}
                                    {entry.line}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <Separator />

                  <div className="space-y-3">
                    <Label>{t("memoryTitle")}</Label>
                    <div className="space-y-2 rounded-md border border-border p-3">
                      <Input
                        placeholder={locale === "zh" ? "记忆标题" : "Memory title"}
                        value={memTitle}
                        onChange={(e) => setMemTitle(e.target.value)}
                      />
                      <Textarea
                        rows={2}
                        placeholder={
                          locale === "zh"
                            ? "偏好、约束或长期事实（限 500 字）"
                            : "Preference, rule, or durable fact (max 500 chars)"
                        }
                        value={memBody}
                        onChange={(e) => setMemBody(e.target.value)}
                      />
                      {sensitiveMemory ? (
                        <Alert variant="destructive">
                          <AlertTitle>{t("sensitiveWarningTitle")}</AlertTitle>
                          <AlertDescription>
                            {t("sensitiveWarningBody")}
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      {memError ? (
                        <p className="text-xs text-destructive-text" role="alert">
                          {memError}
                        </p>
                      ) : null}
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            memBusy ||
                            !memTitle.trim() ||
                            !memBody.trim() ||
                            sensitiveMemory
                          }
                          onClick={() => void handleAddMemory()}
                        >
                          {t("memoryAdd")}
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {detail.memoryBlocks.map((mem) => (
                        <Card key={mem.id}>
                          <CardContent className="space-y-1.5 p-3">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-xs font-semibold">
                                  {mem.title}
                                </span>
                                {mem.pinned ? (
                                  <Badge variant="secondary" className="text-[10px]">
                                    {t("memoryPinned")}
                                  </Badge>
                                ) : null}
                                {mem.localOnly ? (
                                  <Badge variant="outline" className="text-[10px]">
                                    {t("memoryLocalOnly")}
                                  </Badge>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-1">
                                <Switch
                                  checked={mem.active}
                                  onCheckedChange={(checked) =>
                                    void rpc
                                      .call("saveMemoryBlock", {
                                        agentId: agent.id,
                                        key: mem.key,
                                        title: mem.title,
                                        body: mem.body,
                                        active: checked,
                                        pinned: mem.pinned,
                                      })
                                      .then(onUpdated)
                                  }
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-7"
                                  aria-label={`Delete ${mem.title}`}
                                  onClick={() =>
                                    void rpc
                                      .call("deleteMemoryBlock", {
                                        agentId: agent.id,
                                        memoryId: mem.id,
                                      })
                                      .then(onUpdated)
                                  }
                                >
                                  <Icon name="Trash2" className="size-3.5" />
                                </Button>
                              </div>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {mem.body}
                            </p>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="workers" className="min-h-0 flex-1">
              <ScrollArea className="h-full pr-3">
                <div className="space-y-4 py-2">
                  <div className="space-y-2">
                    {detail.workerTasks.length === 0 ? (
                      <EmptyState message={t("noWorkers")} />
                    ) : (
                      detail.workerTasks.map((task) => {
                        const meta = workerStatusMeta(task.status);
                        const isActive =
                          task.status === "queued" ||
                          task.status === "running" ||
                          task.status === "waiting";
                        return (
                          <Card key={task.id}>
                            <CardContent className="space-y-2 p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="truncate text-xs font-semibold">
                                  {task.title}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <Badge className={meta.badgeClass}>
                                    {t(meta.labelKey)}
                                  </Badge>
                                  {task.providerId ? (
                                    <Badge variant="outline" className="text-[10px]">
                                      {task.providerId}
                                      {task.model ? `/${task.model}` : ""}
                                    </Badge>
                                  ) : null}
                                </div>
                              </div>
                              {task.summary ? (
                                <p className="line-clamp-3 text-xs text-muted-foreground">
                                  {task.summary}
                                </p>
                              ) : null}
                              <div className="flex flex-wrap gap-2">
                                {task.threadId && onInspectThread ? (
                                  (() => {
                                    const tid = task.threadId;
                                    return (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-6 px-2 text-xs"
                                        onClick={() =>
                                          onInspectThread(tid, task.title)
                                        }
                                      >
                                        {t("inspectThread")}
                                      </Button>
                                    );
                                  })()
                                ) : null}
                                {isActive ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs"
                                    disabled={workerBusyId === task.id}
                                    onClick={() => {
                                      setWorkerBusyId(task.id);
                                      void rpc
                                        .call("stopWorkerTask", {
                                          taskId: task.id,
                                        })
                                        .then(onUpdated)
                                        .finally(() => setWorkerBusyId(null));
                                    }}
                                  >
                                    {t("stopWorker")}
                                  </Button>
                                ) : null}
                              </div>
                            </CardContent>
                          </Card>
                        );
                      })
                    )}
                  </div>

                  <Separator />

                  <div className="space-y-2">
                    <Label>{t("exchangesTitle")}</Label>
                    {detail.exchanges.length === 0 ? (
                      <EmptyState message={t("noExchanges")} />
                    ) : (
                      detail.exchanges.map((ex) => (
                        <Card key={ex.id}>
                          <CardContent className="space-y-1.5 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium">
                                {ex.fromAgentName} → {ex.toAgentName}
                              </span>
                              <div className="flex items-center gap-1">
                                <Badge className={exchangeStatusBadgeClass(ex.status)}>
                                  {ex.status}
                                </Badge>
                                <Badge variant="outline" className="text-[10px]">
                                  {t("exchangeDepth")} {ex.depth}
                                </Badge>
                                {ex.tainted ? (
                                  <Badge className="concierge-badge-warning text-[10px]">
                                    {t("exchangeTainted")}
                                  </Badge>
                                ) : null}
                              </div>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {ex.question}
                            </p>
                            {ex.answer ? (
                              <p className="rounded-md bg-muted/40 p-2 text-xs">
                                {ex.answer}
                              </p>
                            ) : null}
                          </CardContent>
                        </Card>
                      ))
                    )}
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="routines" className="min-h-0 flex-1">
              <ScrollArea className="h-full pr-3">
                <div className="space-y-2 py-2">
                  {detail.routines.length === 0 ? (
                    <EmptyState message={t("noRoutines")} />
                  ) : (
                    detail.routines.map((rtn) => (
                      <Card key={rtn.id}>
                        <CardContent className="flex items-center justify-between gap-3 p-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">
                              {rtn.title}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {rtn.cron} · {rtn.lastStatus}
                            </p>
                          </div>
                          <Switch
                            checked={rtn.enabled}
                            onCheckedChange={(enabled) =>
                              void rpc
                                .call("toggleRoutine", {
                                  routineId: rtn.id,
                                  enabled,
                                })
                                .then(onUpdated)
                            }
                          />
                        </CardContent>
                      </Card>
                    ))
                  )}
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="config" className="min-h-0 flex-1">
              <ScrollArea className="h-full pr-3">
                <div className="space-y-4 py-2">
                  <div className="space-y-1.5">
                    <Label>{locale === "zh" ? "自主权等级" : "Autonomy Level"}</Label>
                    <Select
                      value={agent.autonomyLevel}
                      onValueChange={(v) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            autonomyLevel: v as AutonomyLevel,
                          })
                          .then(onUpdated)
                      }
                    >
                      <SelectTrigger data-bb-plugin="concierge">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-bb-plugin="concierge">
                        <SelectItem value="L0">L0 · Observe only</SelectItem>
                        <SelectItem value="L1">L1 · Propose</SelectItem>
                        <SelectItem value="L2">L2 · Bounded execute</SelectItem>
                        <SelectItem value="L3">L3 · Approved actions</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label>{t("frontDeskModelLabel")}</Label>
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        value={agent.frontDeskProvider ?? AUTO_VALUE}
                        onValueChange={(v) =>
                          void rpc
                            .call("updateAgent", {
                              agentId: agent.id,
                              frontDeskProvider: v === AUTO_VALUE ? null : v,
                              frontDeskModel: null,
                            })
                            .then(onUpdated)
                        }
                      >
                        <SelectTrigger data-bb-plugin="concierge">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="concierge">
                          <SelectItem value={AUTO_VALUE}>Global Default</SelectItem>
                          {providers.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.displayName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      <Select
                        value={agent.frontDeskModel ?? AUTO_VALUE}
                        disabled={!fdProvider || fdProvider.models.length === 0}
                        onValueChange={(v) =>
                          void rpc
                            .call("updateAgent", {
                              agentId: agent.id,
                              frontDeskModel: v === AUTO_VALUE ? null : v,
                            })
                            .then(onUpdated)
                        }
                      >
                        <SelectTrigger data-bb-plugin="concierge">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="concierge">
                          <SelectItem value={AUTO_VALUE}>Default Model</SelectItem>
                          {(fdProvider?.models ?? []).map((m) => (
                            <SelectItem key={m.id} value={m.model}>
                              {m.displayName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label>{t("workerModelLabel")}</Label>
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        value={agent.workerProvider ?? AUTO_VALUE}
                        onValueChange={(v) =>
                          void rpc
                            .call("updateAgent", {
                              agentId: agent.id,
                              workerProvider: v === AUTO_VALUE ? null : v,
                              workerModel: null,
                            })
                            .then(onUpdated)
                        }
                      >
                        <SelectTrigger data-bb-plugin="concierge">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="concierge">
                          <SelectItem value={AUTO_VALUE}>Global Default</SelectItem>
                          {providers.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.displayName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>

                      <Select
                        value={agent.workerModel ?? AUTO_VALUE}
                        disabled={!wkProvider || wkProvider.models.length === 0}
                        onValueChange={(v) =>
                          void rpc
                            .call("updateAgent", {
                              agentId: agent.id,
                              workerModel: v === AUTO_VALUE ? null : v,
                            })
                            .then(onUpdated)
                        }
                      >
                        <SelectTrigger data-bb-plugin="concierge">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="concierge">
                          <SelectItem value={AUTO_VALUE}>Default Model</SelectItem>
                          {(wkProvider?.models ?? []).map((m) => (
                            <SelectItem key={m.id} value={m.model}>
                              {m.displayName}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-md border border-border p-3">
                    <Label>{agent.paused ? t("resume") : t("pause")}</Label>
                    <Switch
                      checked={agent.paused}
                      onCheckedChange={(paused) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            paused,
                          })
                          .then(onUpdated)
                      }
                    />
                  </div>

                  <Separator />

                  <div className="space-y-2.5">
                    <Label>{t("policyRulesTitle")}</Label>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        {t("policyAlwaysAllow")}
                      </Label>
                      <Textarea
                        rows={2}
                        value={alwaysAllowText}
                        placeholder="git status, ls, node -v"
                        onChange={(e) => setAlwaysAllowText(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        {t("policyDenyUnlessAsked")}
                      </Label>
                      <Textarea
                        rows={2}
                        value={denyUnlessText}
                        placeholder="curl, rm"
                        onChange={(e) => setDenyUnlessText(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        {t("policyAlwaysDeny")}
                      </Label>
                      <Textarea
                        rows={2}
                        value={alwaysDenyText}
                        placeholder="sudo, chmod -R 777"
                        onChange={(e) => setAlwaysDenyText(e.target.value)}
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={policyBusy}
                        onClick={() => void handleSavePolicyRules()}
                      >
                        {t("policyRulesSave")}
                      </Button>
                    </div>
                  </div>

                  <Separator />

                  <Button
                    type="button"
                    variant="destructive"
                    className="w-full"
                    onClick={() => setDeleteOpen(true)}
                  >
                    {t("deleteAgent")}
                  </Button>
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("deleteConfirmTitle")}
          description={`${agent.name}: ${t("deleteConfirmBody")}`}
          confirmLabel={t("deleteAgent")}
          pending={deleteBusy}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteOpen(false)}
        />
      </ConfirmDeleteDialog>

      <SoulInterviewDialog
        open={interviewOpen}
        onOpenChange={setInterviewOpen}
        agentId={agent.id}
        agentName={agent.name}
        onApplied={onUpdated}
      />
    </>
  );
}
