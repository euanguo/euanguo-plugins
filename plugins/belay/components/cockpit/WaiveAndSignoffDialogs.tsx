import { useEffect, useId, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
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
import { Textarea } from "@bb-ui/textarea";
import type { DebtRecord, ReviewFindingRecord } from "../../belay-core/domain/index.ts";
import type { BelaySessionAudit } from "../../lib/bb-domain.ts";
import { DEBT_KIND_LABELS, shortSha } from "../../hooks/cockpit-logic.ts";
import { parseStringList } from "../../hooks/catalog-logic.ts";
import type { BelayActionState } from "../../hooks/use-belay-data.ts";
import { COMPACT_DIALOG_SHELL_CLASS } from "../ui/catalog-pickers.tsx";

/** UI-only high-authority dialogs (finding waiver, debt waiver, sign-off, scenario create, confirm). */

const DIALOG_CONTENT_CLASS =
  "belay-root flex min-h-0 min-w-0 flex-col overflow-hidden md:max-h-[85dvh] sm:max-w-md";

export function WaiveFindingDialog({
  sessionId,
  finding,
  actions,
  onClose,
}: {
  readonly sessionId: string;
  readonly finding: ReviewFindingRecord | null;
  readonly actions: BelayActionState;
  readonly onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const reasonId = useId();
  const findingKey = finding?.findingKey ?? null;

  const resetAction = actions.reset;
  useEffect(() => {
    if (findingKey === null) return;
    setReason("");
    setLocalError(null);
    resetAction();
  }, [findingKey, resetAction]);

  const trimmed = reason.trim();
  const isP0 = finding?.severity === "P0";
  const isDisprovedCandidate = finding?.status === "disproved_candidate";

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
    <Dialog open={finding !== null} onOpenChange={(open) => { if (!open) { resetAction(); onClose(); } }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>豁免 Finding {finding ? `· ${finding.severity}` : ""}</DialogTitle>
          <DialogDescription>
            {finding ? `${finding.findingKey}：${finding.title}` : "确认豁免该条审查发现。"}
          </DialogDescription>
        </DialogHeader>
        <div className="belay-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          {isDisprovedCandidate ? (
            <Alert variant="default">
              <AlertTitle>确认反证将关闭该 Finding</AlertTitle>
              <AlertDescription>
                该 Finding 已有异构席位提交可验证反证，但仍保持阻断直至人工确认；确认后会写入界面豁免并保留反证证据。
              </AlertDescription>
            </Alert>
          ) : isP0 ? (
            <Alert variant="destructive">
              <AlertTitle>P0 豁免仅限界面确认</AlertTitle>
              <AlertDescription>
                Agent 与 CLI 均无法豁免 P0/P1 阻断项。请在核实证据后填写原因；若后续严重度升级将自动撤销豁免。
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-muted-foreground">填写可审计的豁免依据；该操作会写入会话事件流。</p>
          )}
          <div className="space-y-1">
            <label htmlFor={reasonId} className="block text-xs font-medium text-foreground">
              豁免原因（至少 8 字）
            </label>
            <Textarea
              id={reasonId}
              rows={3}
              value={reason}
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
            {actions.pending === "review.waive"
              ? "提交中…"
              : isDisprovedCandidate
                ? "确认反证"
                : isP0
                  ? "确认豁免 P0"
                  : "确认豁免"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WaiveDebtDialog({
  sessionId,
  debt,
  actions,
  onClose,
}: {
  readonly sessionId: string;
  readonly debt: DebtRecord | null;
  readonly actions: BelayActionState;
  readonly onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const reasonId = useId();
  const debtId = debt?.debtId ?? null;

  const resetAction = actions.reset;
  useEffect(() => {
    if (debtId === null) return;
    setReason("");
    setLocalError(null);
    resetAction();
  }, [debtId, resetAction]);

  const trimmed = reason.trim();

  const submit = async () => {
    if (!debt) return;
    if (trimmed.length < 8) {
      setLocalError("豁免债务原因至少需要 8 个字符。");
      return;
    }
    setLocalError(null);
    const result = await actions.waiveDebt(sessionId, debt.debtId, trimmed);
    if (result) onClose();
  };

  return (
    <Dialog open={debt !== null} onOpenChange={(open) => { if (!open) { resetAction(); onClose(); } }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>豁免分支债务（仅限界面）</DialogTitle>
          <DialogDescription>
            {debt ? `${DEBT_KIND_LABELS[debt.kind]} · ${debt.scopeRef}` : "确认豁免跨会话延迟债务。"}
          </DialogDescription>
        </DialogHeader>
        <div className="belay-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          <Alert>
            <AlertTitle>高权限操作提示</AlertTitle>
            <AlertDescription>
              跨会话债务（deferred_debt）无法由 Agent/CLI 自行免除。仅在人工确认风险已消除或已转单跟进后豁免。
            </AlertDescription>
          </Alert>
          {debt ? (
            <p className="rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground">
              原登记原因：{debt.reason}
            </p>
          ) : null}
          <div className="space-y-1">
            <label htmlFor={reasonId} className="block text-xs font-medium text-foreground">
              豁免原因（至少 8 字）
            </label>
            <Textarea
              id={reasonId}
              rows={3}
              value={reason}
              placeholder="说明为何允许免除此条分支债务…"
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
            variant="destructive"
            disabled={actions.pending !== null || trimmed.length < 8}
            onClick={() => void submit()}
          >
            {actions.pending === "debt.waive" ? "豁免中…" : "确认豁免债务"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SignoffDialog({
  sessionId,
  open,
  audit,
  headSha,
  actions,
  onClose,
}: {
  readonly sessionId: string;
  readonly open: boolean;
  readonly audit: BelaySessionAudit;
  readonly headSha: string | null;
  readonly actions: BelayActionState;
  readonly onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const noteId = useId();

  const resetAction = actions.reset;
  useEffect(() => {
    if (open) {
      setNote("");
      resetAction();
    }
  }, [open, resetAction]);

  const submit = async () => {
    const result = await actions.approveSignoff(sessionId, note.trim() || undefined);
    if (result) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { resetAction(); onClose(); } }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>批准交付签收（仅限界面）</DialogTitle>
          <DialogDescription>核对当前 HEAD、验收场景与债务状态后签收交付。</DialogDescription>
        </DialogHeader>
        <div className="belay-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          <div className="grid grid-cols-1 gap-2 rounded-md border border-border p-2.5 text-xs sm:grid-cols-3">
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">当前 HEAD</p>
              <p className="truncate font-mono font-medium">{shortSha(headSha)}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">阻断 / 债务</p>
              <p className={audit.openBlockingFindings > 0 ? "font-medium text-destructive" : "font-medium"}>
                {audit.openBlockingFindings} / {audit.openDebtCount}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-muted-foreground">验收通过</p>
              <Badge variant={audit.scenarioCounts.fail === 0 ? "secondary" : "destructive"}>
                {audit.scenarioCounts.pass}/{audit.scenarioCounts.total}
              </Badge>
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={noteId} className="block text-xs font-medium text-foreground">
              签收备注（可选）
            </label>
            <Textarea
              id={noteId}
              rows={3}
              value={note}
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

export function AddScenarioDialog({
  sessionId,
  open,
  actions,
  onClose,
}: {
  readonly sessionId: string;
  readonly open: boolean;
  readonly actions: BelayActionState;
  readonly onClose: () => void;
}) {
  const [scenarioId, setScenarioId] = useState("");
  const [title, setTitle] = useState("");
  const [expectedProducer, setExpectedProducer] = useState("");
  const [checksText, setChecksText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const idPrefix = useId();

  const resetAction = actions.reset;
  useEffect(() => {
    if (!open) return;
    setScenarioId("");
    setTitle("");
    setExpectedProducer("");
    setChecksText("");
    setLocalError(null);
    resetAction();
  }, [open, resetAction]);

  const submit = async () => {
    const id = scenarioId.trim();
    const label = title.trim();
    const producer = expectedProducer.trim();
    const requiredChecks = parseStringList(checksText);
    if (!id || !label || !producer || requiredChecks.length === 0) {
      setLocalError("请完整填写场景 ID、标题、Producer 以及至少一项 requiredCheck。");
      return;
    }
    setLocalError(null);
    const result = await actions.addScenario({
      sessionId,
      scenarioId: id,
      title: label,
      expectedProducer: producer,
      requiredChecks,
    });
    if (result) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { resetAction(); onClose(); } }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>添加验收场景</DialogTitle>
          <DialogDescription>登记扁平三态（PASS / FAIL / BLOCKED）契约场景，无 DAG 依赖。</DialogDescription>
        </DialogHeader>
        <div className="belay-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-id`} className="block text-xs font-medium text-foreground">场景 ID</label>
            <Input id={`${idPrefix}-id`} value={scenarioId} placeholder="例如 checkout-happy-path" onChange={(e) => setScenarioId(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-title`} className="block text-xs font-medium text-foreground">标题</label>
            <Input id={`${idPrefix}-title`} value={title} placeholder="例如 结算流程端到端验证" onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-producer`} className="block text-xs font-medium text-foreground">Expected Producer</label>
            <Input id={`${idPrefix}-producer`} value={expectedProducer} placeholder="例如 e2e-smoke" onChange={(e) => setExpectedProducer(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-checks`} className="block text-xs font-medium text-foreground">Required Checks（逗号或换行分隔）</label>
            <Textarea
              id={`${idPrefix}-checks`}
              rows={3}
              value={checksText}
              placeholder={"build_ok\norder_created"}
              onChange={(e) => setChecksText(e.target.value)}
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
          <Button type="button" disabled={actions.pending !== null} onClick={() => void submit()}>
            {actions.pending === "scenario.add" ? "添加中…" : "确认添加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  pending,
  error = null,
  onResetError,
  onConfirm,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly destructive?: boolean;
  readonly pending: boolean;
  readonly error?: string | null;
  readonly onResetError?: () => void;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  useEffect(() => {
    if (open) onResetError?.();
  }, [open, onResetError]);

  const close = () => {
    onResetError?.();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); else onOpenChange(true); }}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS} className={DIALOG_CONTENT_CLASS}>
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error ? <p className="break-words text-xs text-destructive">{error}</p> : null}
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>
            取消
          </Button>
          <Button type="button" variant={destructive ? "destructive" : "default"} disabled={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
