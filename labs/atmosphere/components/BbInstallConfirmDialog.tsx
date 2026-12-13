import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";

export interface BbPluginInstallPlanSummary {
  readonly entryId: string;
  readonly marketplace: string;
  readonly displayName: string;
  readonly author: string;
  readonly sourceSummary: string;
  readonly requiresConfirmation: boolean;
  readonly confirmedSource?: unknown;
}

interface BbInstallConfirmDialogProps {
  readonly plan: BbPluginInstallPlanSummary | null;
  readonly installing: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

export function BbInstallConfirmDialog({
  plan,
  installing,
  onClose,
  onConfirm,
}: BbInstallConfirmDialogProps) {
  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(open) => {
        if (!open && !installing) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>确认安装 BB 插件：{plan?.displayName}</DialogTitle>
          <DialogDescription>
            {plan?.requiresConfirmation
              ? "该插件来自社区市场，未经 BB 官方安全审计。请确认来源与作者可信后再安装。"
              : "准备从官方插件目录安装此 BB 插件。"}
          </DialogDescription>
        </DialogHeader>
        {plan ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">市场来源</span>
              <span className="font-medium">{plan.marketplace}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">作者</span>
              <span className="font-medium">{plan.author}</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">解析源地址</span>
              <code className="break-all rounded bg-background px-2 py-1 text-[11px]">
                {plan.sourceSummary}
              </code>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={installing} onClick={onClose}>
            取消
          </Button>
          <Button disabled={installing} onClick={onConfirm}>
            {installing ? "提交安装…" : "确认安装"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
