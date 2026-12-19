import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@bb-ui/dialog";
import { Textarea } from "@bb-ui/textarea";
import type { FindingState, SessionAudit } from "../../lib/domain-types.ts";
import { shortSha } from "../../hooks/cockpit-logic.ts";
import type { WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import { COMPACT_DIALOG_SHELL_CLASS } from "../ui/catalog-pickers.tsx";

/** Shared UI-only high-authority dialogs (P0 waiver, delivery sign-off, destructive confirm). */

const DIALOG_CONTENT_CLASS =
  "wh-root flex min-h-0 min-w-0 flex-col overflow-hidden md:max-h-[85dvh] sm:max-w-md";

export function WaiveFindingDialog({
  sessionId, finding, actions, onClose,
}: {
  readonly sessionId: string;
  readonly finding: FindingState | null;
  readonly actions: WorkflowActionState;
  readonly onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const findingKey = finding?.findingKey ?? null;
  useEffect(() => {
    if (findingKey === null) return;
    setReason("");
    setLocalError(null);
  }, [findingKey]);

  const trimmed = reason.trim();
  const isP0 = finding?.severity === "P0";

  const submit = async () => {
    if (!finding) return;
    if (trimmed.length < 8) {
      setLocalError("豁免原因至少需要 8 个字符。");
      return;
    }
    setLocalError(null);
    const result = await actions.waiveFinding(sessionId, finding.findingKey, trimmed);
    if (result) onClose();
  };

  return (
    <Dialog open={finding !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>豁免 Finding {finding ? `· ${finding.severity}` : ""}</DialogTitle>
          <DialogDescription>
            {finding ? `${finding.findingKey}：${finding.title}` : "确认豁免该条审查发现。"}
          </DialogDescription>
        </DialogHeader>
        <div className="wh-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          {isP0 ? (
            <Alert variant="destructive">
              <AlertTitle>P0 豁免仅限界面确认</AlertTitle>
              <AlertDescription>
                Agent 与 CLI 均无法直接豁免 P0 阻断项。请在核实证据后填写豁免原因，后续若严重度升级将自动撤销豁免。
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-muted-foreground">填写可审计的豁免依据；该操作会写入会话事件流。</p>
          )}
          <div className="space-y-1">
            <span className="block text-xs font-medium text-foreground">豁免原因（至少 8 字）</span>
            <Textarea
              rows={3}
              value={reason}
              aria-label="豁免原因"
              placeholder="说明风险评估、替代保护或误报证据…"
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          {localError || actions.error ? (
            <p className="text-xs text-destructive">{localError ?? actions.error}</p>
          ) : null}
        </div>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={actions.pending !== null} onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant={isP0 ? "destructive" : "default"}
            disabled={actions.pending !== null || trimmed.length < 8}
            onClick={() => void submit()}
          >
            {actions.pending === "review.waive" ? "提交中…" : isP0 ? "确认豁免 P0" : "确认豁免"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SignoffDialog({
  sessionId, open, audit, actions, onClose,
}: {
  readonly sessionId: string;
  readonly open: boolean;
  readonly audit: SessionAudit;
  readonly actions: WorkflowActionState;
  readonly onClose: () => void;
}) {
  const [note, setNote] = useState("");

  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  const submit = async () => {
    const result = await actions.approveSignoff(sessionId, note.trim() || undefined);
    if (result) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>批准交付签收（仅限界面）</DialogTitle>
          <DialogDescription>核对当前 HEAD 与宿主机门禁状态后签收交付。</DialogDescription>
        </DialogHeader>
        <div className="wh-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          <div className="grid grid-cols-1 gap-2 rounded-md border border-border p-2.5 text-xs sm:grid-cols-3">
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">当前 HEAD</p>
              <p className="truncate font-mono font-medium">{shortSha(audit.headSha)}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">阻断 Findings</p>
              <p className={audit.openBlocking > 0 ? "font-medium text-destructive" : "font-medium"}>
                {audit.openBlocking}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">门禁匹配</p>
              <Badge variant={audit.verifiedTreeMatches ? "secondary" : "destructive"}>
                {audit.verifiedTreeMatches ? "指纹一致" : "未验证/过期"}
              </Badge>
            </div>
          </div>
          <div className="space-y-1">
            <span className="block text-xs font-medium text-foreground">签收备注（可选）</span>
            <Textarea
              rows={3}
              value={note}
              aria-label="签收备注"
              placeholder="记录验收范围或保留意见…"
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {actions.error ? <p className="text-xs text-destructive">{actions.error}</p> : null}
        </div>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={actions.pending !== null} onClick={onClose}>
            取消
          </Button>
          <Button type="button" disabled={actions.pending !== null} onClick={() => void submit()}>
            {actions.pending === "session.approve_signoff" ? "签收中…" : "确认批准签收"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmActionDialog({
  open, title, description, confirmLabel, pending, onConfirm, onOpenChange,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <ConfirmDeleteDialogContent
          title={title}
          description={description}
          confirmLabel={confirmLabel}
          pending={pending}
          onCancel={() => onOpenChange(false)}
          onConfirm={onConfirm}
        />
      </DialogContent>
    </Dialog>
  );
}
