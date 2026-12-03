import { useState } from "react";
import { experimental_showErrorToast, useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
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
import { Textarea } from "@bb-ui/textarea";
import type { SoulCommunicationStyle } from "../../lib/domain/soul-interview.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

export function SoulInterviewDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
  onApplied: () => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();

  const [roleFocus, setRoleFocus] = useState("");
  const [style, setStyle] = useState<SoulCommunicationStyle>("concise");
  const [boundaries, setBoundaries] = useState("");
  const [cadence, setCadence] = useState("");
  const [extra, setExtra] = useState("");
  const [preview, setPreview] = useState<{
    title: string;
    instructions: string;
    suggestedMemories: Array<{
      key: string;
      title: string;
      body: string;
      pinned: boolean;
    }>;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleGeneratePreview() {
    if (!roleFocus.trim()) return;
    setBusy(true);
    try {
      const res = await rpc.call("runSoulInterview", {
        agentId,
        answers: {
          roleFocus: roleFocus.trim(),
          communicationStyle: style,
          boundaries: boundaries.trim(),
          cadence: cadence.trim(),
          extraPreferences: extra.trim() || undefined,
        },
        applyImmediately: false,
      });
      setPreview({
        title: res.title,
        instructions: res.instructions,
        suggestedMemories: res.suggestedMemories,
      });
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to generate Soul preview",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleApply() {
    if (!roleFocus.trim()) return;
    setBusy(true);
    try {
      await rpc.call("runSoulInterview", {
        agentId,
        answers: {
          roleFocus: roleFocus.trim(),
          communicationStyle: style,
          boundaries: boundaries.trim(),
          cadence: cadence.trim(),
          extraPreferences: extra.trim() || undefined,
        },
        applyImmediately: true,
      });
      setPreview(null);
      onOpenChange(false);
      onApplied();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to apply Soul revision",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="concierge"
        className={`${Z_DIALOG} max-w-xl`}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {t("soulInterviewTitle")} · {agentName}
          </DialogTitle>
          <DialogDescription>{t("soulInterviewDesc")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[62dvh] space-y-3 overflow-y-auto py-2 pr-1">
            <div className="space-y-1.5">
              <Label>{t("soulInterviewFocus")}</Label>
              <Textarea
                rows={2}
                value={roleFocus}
                placeholder={
                  locale === "zh"
                    ? "例如：每天早上汇总重要日历冲突、未读关键邮件草稿并跟踪待办。"
                    : "e.g. Triage urgent calendar conflicts, prepare unread mail drafts, and track follow-ups."
                }
                onChange={(e) => setRoleFocus(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("soulInterviewStyle")}</Label>
              <Select
                value={style}
                onValueChange={(v) => setStyle(v as SoulCommunicationStyle)}
              >
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  <SelectItem value="concise">
                    {locale === "zh" ? "简练结论先行 (Concise)" : "Concise (Outcome first)"}
                  </SelectItem>
                  <SelectItem value="structured">
                    {locale === "zh" ? "结构化清单 (Structured)" : "Structured (Bulleted brief)"}
                  </SelectItem>
                  <SelectItem value="warm">
                    {locale === "zh" ? "温和贴心幕僚 (Warm)" : "Warm & Calm Chief of Staff"}
                  </SelectItem>
                  <SelectItem value="analytical">
                    {locale === "zh" ? "审慎权衡分析 (Analytical)" : "Analytical (Tradeoffs & evidence)"}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>{t("soulInterviewBoundaries")}</Label>
              <Input
                value={boundaries}
                placeholder={
                  locale === "zh"
                    ? "例如：对外发信与删除文件一律先经批准"
                    : "e.g. Never send external emails or delete files without approval"
                }
                onChange={(e) => setBoundaries(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("soulInterviewCadence")}</Label>
              <Input
                value={cadence}
                placeholder={
                  locale === "zh"
                    ? "例如：工作日 09:00 晨报，非紧急事项 22:00 后静默"
                    : "e.g. 09:00 weekday morning brief; stay quiet after 22:00"
                }
                onChange={(e) => setCadence(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("soulInterviewExtra")}</Label>
              <Input
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
            </div>

            {preview ? (
              <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">{preview.title}</span>
                  <Badge variant="outline">
                    {preview.suggestedMemories.length} memories
                  </Badge>
                </div>
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                  {preview.instructions}
                </p>
              </div>
            ) : null}
          </div>

        <DialogFooter className="shrink-0 gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !roleFocus.trim()}
            onClick={() => void handleGeneratePreview()}
          >
            {t("soulInterviewGenerate")}
          </Button>
          <Button
            type="button"
            disabled={busy || !roleFocus.trim()}
            onClick={() => void handleApply()}
          >
            {t("soulInterviewApply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
