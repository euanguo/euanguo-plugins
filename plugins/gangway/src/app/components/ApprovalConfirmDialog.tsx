import type { KeyboardEvent } from "react";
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
import { Icon } from "@bb-ui/icon";
import type { ApprovalPayloadDto } from "../../shared/rpc-contract.ts";
import { GANGWAY_SHIELD_ICON } from "../constants.ts";
import { ErrorRecoveryCard } from "./ErrorRecoveryCard.tsx";
import {
  formatApprovalActionLabel,
  formatBytes,
  formatDestinationLabel,
} from "../format.ts";

export interface ApprovalConfirmDialogProps {
  readonly open: boolean;
  readonly payload: ApprovalPayloadDto | null;
  readonly busy: boolean;
  readonly error?: unknown;
  readonly onDecision: (
    decision: "approved" | "rejected" | "fallback_isolated",
  ) => void;
  readonly onClose: () => void;
}

/**
 * Non-thread confirmation dialog backed by server-issued `approval_decisions`
 * records (`approvalResolve` + one-time `approvalRequestId` replay guard).
 * Escape strictly releases focus and never approves or rejects.
 */
export function ApprovalConfirmDialog({
  open,
  payload,
  busy,
  error,
  onDecision,
  onClose,
}: ApprovalConfirmDialogProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      target?.blur?.();
    }
  }

  return (
    <Dialog
      open={open && Boolean(payload)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onClose();
        }
      }}
    >
      <DialogContent
        className="flex max-h-[85dvh] max-w-lg flex-col overflow-hidden"
        hideCloseButton
        onKeyDown={handleKeyDown}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
      >
        {payload ? (
          <>
            <DialogHeader className="shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <Icon
                  name={GANGWAY_SHIELD_ICON}
                  className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                  aria-hidden="true"
                />
                <DialogTitle>
                  {formatApprovalActionLabel(payload.action)}
                </DialogTitle>
                <Badge variant="secondary">待确认</Badge>
              </div>
              <DialogDescription>{payload.summary}</DialogDescription>
            </DialogHeader>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
              <div className="grid grid-cols-1 gap-2 rounded-md border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-muted-foreground">流向：</span>
                  <span className="font-medium text-foreground">
                    {payload.sourceHostId} → {payload.targetHostId}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">写入方式：</span>
                  <span className="font-medium text-foreground">
                    {formatDestinationLabel(payload.destination)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">预估线上流量：</span>
                  <span className="font-medium tabular-nums text-foreground">
                    {formatBytes(payload.estimatedWireBytes)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">变更范围：</span>
                  <span className="font-medium tabular-nums text-foreground">
                    {payload.commitCount} 提交 · {payload.fileCount} 文件
                  </span>
                </div>
              </div>

              {payload.reasons.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground">
                    需要确认的原因
                  </p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                    {payload.reasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {payload.samplePaths.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-foreground">
                    受影响路径样本
                  </p>
                  <div className="space-y-0.5 rounded-md border border-border bg-background px-2.5 py-2 font-mono text-xs text-muted-foreground">
                    {payload.samplePaths.map((p) => (
                      <div key={p} className="truncate">
                        {p}
                      </div>
                    ))}
                    {payload.moreCount > 0 ? (
                      <div className="pt-0.5 font-sans text-foreground">
                        另有 {payload.moreCount} 个文件
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {payload.alternativeIsolatedOption ? (
                <p className="text-xs text-muted-foreground">
                  安全替代方案：{payload.alternativeIsolatedOption}
                </p>
              ) : null}

              {error ? <ErrorRecoveryCard error={error} compact /> : null}
            </div>

            <DialogFooter className="shrink-0 flex-wrap gap-2 border-t border-border pt-3">
              <span className="mr-auto self-center text-xs text-muted-foreground">
                按 Esc 仅收起焦点，不会误批或误拒。
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onDecision("rejected")}
              >
                取消
              </Button>
              {payload.alternativeIsolatedOption ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => onDecision("fallback_isolated")}
                >
                  改用隔离工作树
                </Button>
              ) : null}
              <Button
                type="button"
                variant="default"
                disabled={busy}
                onClick={() => onDecision("approved")}
              >
                {busy ? "正在提交…" : "确认继续"}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
