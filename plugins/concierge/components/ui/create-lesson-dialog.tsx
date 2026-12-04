import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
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
import { useAsyncAction } from "../../hooks/index.ts";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { useConciergeLocale } from "./locale-context.tsx";
import { Z_DIALOG } from "./overlay-layers.ts";

export function CreateLessonDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  onCreated,
  initialTargetKind = "soul_append",
  initialTitle = "",
  initialRationale = "",
  initialContent = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  agentName: string;
  onCreated: () => void;
  initialTargetKind?: "soul_append" | "memory_block";
  initialTitle?: string;
  initialRationale?: string;
  initialContent?: string;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const [targetKind, setTargetKind] = useState<"soul_append" | "memory_block">(
    initialTargetKind,
  );
  const [title, setTitle] = useState(initialTitle);
  const [rationale, setRationale] = useState(initialRationale);
  const [content, setContent] = useState(initialContent);
  const { busy, run } = useAsyncAction();

  useEffect(() => {
    if (!open) return;
    setTargetKind(initialTargetKind);
    setTitle(initialTitle);
    setRationale(initialRationale);
    setContent(initialContent);
  }, [open, initialTargetKind, initialTitle, initialRationale, initialContent]);

  const hasSensitive =
    detectSensitiveContent(`${title}\n${rationale}\n${content}`).length > 0;

  async function handleSubmit() {
    if (!title.trim() || !content.trim() || hasSensitive) return;
    await run(
      () =>
        rpc.call("createLessonProposal", {
          agentId,
          targetKind,
          title: title.trim(),
          rationale:
            rationale.trim() ||
            (locale === "zh"
              ? `由用户针对 ${agentName} 的工作纠偏沉淀`
              : `Submitted from owner correction for ${agentName}`),
          proposedContent: content.trim(),
        }),
      {
        fallbackMessage: "Failed to draft lesson proposal",
        onSuccess: () => {
          setTitle("");
          setRationale("");
          setContent("");
          onOpenChange(false);
          onCreated();
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-bb-plugin="concierge"
        className={`${Z_DIALOG} concierge-control-surface max-w-lg`}
      >
        <DialogHeader>
          <DialogTitle>
            {t("lessonCreateBtn")} · {agentName}
          </DialogTitle>
          <DialogDescription>
            {locale === "zh"
              ? "将一次纠偏或偏好整理为待审核准则，支持 Diff 预览与历史版本回滚。"
              : "Draft a reviewable Soul rule or Memory block with Diff preview and rollback support."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label>{locale === "zh" ? "沉淀目标" : "Target"}</Label>
            <Select
              value={targetKind}
              onValueChange={(v) =>
                setTargetKind(v as "soul_append" | "memory_block")
              }
            >
              <SelectTrigger data-bb-plugin="concierge">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value="soul_append">
                  {t("lessonTargetSoul")}
                </SelectItem>
                <SelectItem value="memory_block">
                  {t("lessonTargetMemory")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>{locale === "zh" ? "准则标题" : "Title"}</Label>
            <Input
              value={title}
              maxLength={120}
              placeholder={
                locale === "zh"
                  ? "例如：对外邮件必须先输出草稿确认"
                  : "e.g., Always draft outward emails before sending"
              }
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{locale === "zh" ? "规则正文" : "Proposed Rule"}</Label>
            <Textarea
              rows={3}
              value={content}
              placeholder={
                locale === "zh"
                  ? "写清楚触发条件与应当遵守的行为边界…"
                  : "Describe when this rule applies and what behavior to follow…"
              }
              onChange={(e) => setContent(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>{locale === "zh" ? "来源说明（可选）" : "Rationale (optional)"}</Label>
            <Input
              value={rationale}
              maxLength={300}
              onChange={(e) => setRationale(e.target.value)}
            />
          </div>

          {hasSensitive ? (
            <Alert variant="destructive">
              <AlertTitle>{t("sensitiveWarningTitle")}</AlertTitle>
              <AlertDescription>{t("sensitiveWarningBody")}</AlertDescription>
            </Alert>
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
            disabled={busy || !title.trim() || !content.trim() || hasSensitive}
            onClick={() => void handleSubmit()}
          >
            {busy ? t("saving") : t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
