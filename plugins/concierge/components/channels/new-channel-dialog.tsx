import { useEffect, useRef, useState } from "react";
import { experimental_showErrorToast, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import type { AgentSummaryDto } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

export function NewChannelDialog({
  open,
  onOpenChange,
  agents,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: readonly AgentSummaryDto[];
  onCreated: (channelId: string) => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const liveAgents = agents.filter((a) => !a.archived);

  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [leadId, setLeadId] = useState<string>("");
  const [busy, setBusy] = useState(false);

  const defaultMemberIdsKey = liveAgents
    .slice(0, 2)
    .map((a) => a.id)
    .join(",");
  const latestDefaultsRef = useRef<string[]>([]);
  latestDefaultsRef.current = defaultMemberIdsKey
    ? defaultMemberIdsKey.split(",")
    : [];

  useEffect(() => {
    if (!open) return;
    setName("");
    setTopic("");
    const defaults = latestDefaultsRef.current;
    setSelectedIds(defaults);
    setLeadId(defaults[0] ?? "");
  }, [open]);

  function toggleMember(agentId: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = checked
        ? Array.from(new Set([...prev, agentId]))
        : prev.filter((id) => id !== agentId);
      if (next.length > 0 && !next.includes(leadId)) {
        setLeadId(next[0] ?? "");
      }
      return next;
    });
  }

  async function handleCreate() {
    if (!name.trim() || selectedIds.length === 0 || busy) return;
    setBusy(true);
    try {
      const created = await rpc.call("createChannel", {
        name: name.trim(),
        topic: topic.trim(),
        leadAgentId: leadId || selectedIds[0] || null,
        memberAgentIds: selectedIds,
      });
      onOpenChange(false);
      onCreated(created.id);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to create channel",
      });
    } finally {
      setBusy(false);
    }
  }

  const chosenAgents = liveAgents.filter((a) => selectedIds.includes(a.id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="concierge"
        className={`${Z_DIALOG} max-w-lg`}
      >
        <DialogHeader>
          <DialogTitle>{t("channelCreateTitle")}</DialogTitle>
          <DialogDescription>
            {locale === "zh"
              ? "频道采用隔离投影线程协同，不会污染各助理的一对一私聊记录与开发侧边栏。"
              : "Channels use hidden isolated projection threads so individual assistant DMs and the dev sidebar remain clean."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label>{t("channelNameLabel")}</Label>
            <Input
              value={name}
              maxLength={60}
              placeholder={
                locale === "zh" ? "例如：每周研报审校室" : "e.g., research-council"
              }
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t("channelTopicLabel")}</Label>
            <Input
              value={topic}
              maxLength={240}
              placeholder={
                locale === "zh"
                  ? "协同分工说明与共同目标…"
                  : "Shared goal and coordination scope…"
              }
              onChange={(e) => setTopic(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{t("channelMembersLabel")}</Label>
            <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
              {liveAgents.map((agent) => {
                const checked = selectedIds.includes(agent.id);
                return (
                  <Label
                    key={agent.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(v) => toggleMember(agent.id, Boolean(v))}
                      />
                      <ConciergeAvatar
                        config={resolveAgentAvatarConfig(agent)}
                        size="xs"
                        live={false}
                      />
                      <span className="truncate text-xs font-medium">
                        {agent.name}
                      </span>
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {agent.roleTitle}
                    </span>
                  </Label>
                );
              })}
            </div>
          </div>

          {chosenAgents.length > 0 ? (
            <div className="space-y-1.5">
              <Label>{t("channelLeadLabel")}</Label>
              <Select value={leadId} onValueChange={setLeadId}>
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  {chosenAgents.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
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
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || !name.trim() || selectedIds.length === 0}
            onClick={() => void handleCreate()}
          >
            {busy ? t("saving") : t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
