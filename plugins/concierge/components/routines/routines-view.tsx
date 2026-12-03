import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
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
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { useConciergeRoutines } from "../../hooks/use-concierge-data.ts";
import type { AgentSummaryDto } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

export function RoutinesView({
  agents,
}: {
  agents: readonly AgentSummaryDto[];
}) {
  const { routines, refresh } = useConciergeRoutines();
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();

  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyRoutineId, setBusyRoutineId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSave() {
    const targetAgent = agentId || agents[0]?.id;
    if (!targetAgent || !title.trim() || !cron.trim() || !prompt.trim()) return;
    setBusy(true);
    try {
      await rpc.call("saveRoutine", {
        agentId: targetAgent,
        title: title.trim(),
        cron: cron.trim(),
        prompt: prompt.trim(),
        enabled: true,
      });
      setTitle("");
      setPrompt("");
      setOpen(false);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRunNow(routineId: string) {
    setBusyRoutineId(routineId);
    setNotice(null);
    try {
      const res = await rpc.call("runRoutineNow", { routineId });
      if (!res.executed && res.reason) {
        setNotice(res.reason);
      }
      refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRoutineId(null);
    }
  }

  async function handleDelete(routineId: string) {
    setBusyRoutineId(routineId);
    try {
      await rpc.call("deleteRoutine", { routineId });
      refresh();
    } finally {
      setBusyRoutineId(null);
    }
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl space-y-6 px-6 py-8">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight">
            {t("routinesTitle")}
          </h1>
          <Button
            type="button"
            size="sm"
            disabled={agents.length === 0}
            onClick={() => {
              if (!agentId && agents[0]) setAgentId(agents[0].id);
              setOpen(true);
            }}
          >
            <Icon name="Plus" className="size-3.5" />
            {t("newRoutine")}
          </Button>
        </div>

        {notice ? (
          <p className="text-xs text-muted-foreground" role="status">
            {notice}
          </p>
        ) : null}

        {routines.length === 0 ? (
          <EmptyStatePanel>{t("noRoutines")}</EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {routines.map((rtn) => (
              <Card key={rtn.id}>
                <CardContent className="flex items-center justify-between gap-4 p-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {rtn.title}
                      </span>
                      <Badge variant="secondary">{rtn.agentName}</Badge>
                      <Badge variant="outline">{rtn.cron}</Badge>
                      <Badge
                        className={
                          rtn.lastStatus === "ok"
                            ? "concierge-badge-success"
                            : rtn.lastStatus === "failed"
                              ? "concierge-badge-danger"
                              : rtn.lastStatus === "quiet"
                                ? "concierge-badge-warning"
                                : ""
                        }
                      >
                        {rtn.lastStatus}
                      </Badge>
                      {rtn.consecutiveFailures > 0 ? (
                        <Badge className="concierge-badge-danger">
                          {t("routineFailures")}: {rtn.consecutiveFailures}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {rtn.prompt}
                    </p>
                    {rtn.nextRunAt ? (
                      <p className="text-[11px] text-muted-foreground/80">
                        {t("routineNextRun")}:{" "}
                        {new Date(rtn.nextRunAt).toLocaleString()}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={busyRoutineId === rtn.id}
                      onClick={() => void handleRunNow(rtn.id)}
                    >
                      {t("runRoutineNow")}
                    </Button>
                    <Switch
                      checked={rtn.enabled}
                      onCheckedChange={(enabled) =>
                        void rpc
                          .call("toggleRoutine", { routineId: rtn.id, enabled })
                          .then(refresh)
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={`${t("deleteRoutine")} ${rtn.title}`}
                      disabled={busyRoutineId === rtn.id}
                      onClick={() => void handleDelete(rtn.id)}
                    >
                      <Icon name="Trash2" className="size-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            data-bb-plugin="concierge"
            className={`${Z_DIALOG} max-w-md`}
          >
            <DialogHeader>
              <DialogTitle>{t("newRoutine")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "所属助理" : "Assistant"}</Label>
                <Select
                  value={agentId || agents[0]?.id || ""}
                  onValueChange={setAgentId}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    {agents.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.avatarEmoji} {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "名称" : "Title"}</Label>
                <Input
                  value={title}
                  placeholder="Morning briefing sweep"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Cron</Label>
                <Input
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "巡检指令" : "Prompt"}</Label>
                <Textarea
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={busy || !title.trim() || !cron.trim() || !prompt.trim()}
                onClick={() => void handleSave()}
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
