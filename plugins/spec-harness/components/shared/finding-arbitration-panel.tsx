import { useEffect, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { Textarea } from "@bb-ui/textarea";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import type { FindingRecord, RunDetail } from "../../lib/schemas.ts";
import {
  FINDING_DISPUTE_CATEGORY_LABELS,
  SeverityBadge,
  formatRelativeTime,
} from "./status-badges.tsx";

export interface FindingArbitrationPanelProps {
  readonly detail: RunDetail;
  readonly busy: string | null;
  readonly compact?: boolean;
  readonly onRunAction: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}

export function FindingArbitrationPanel({
  detail,
  busy,
  compact = false,
  onRunAction,
}: FindingArbitrationPanelProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const { run, findings } = detail;

  const pendingP0Waivers = useMemo(
    () =>
      findings.filter(
        (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
      ),
    [findings],
  );
  const pendingDisputes = useMemo(
    () =>
      findings.filter(
        (f) => f.status === "open" && f.disputeStatus === "disputed",
      ),
    [findings],
  );

  const [notesByFinding, setNotesByFinding] = useState<Record<string, string>>({});
  const [confirmP0Target, setConfirmP0Target] = useState<{
    readonly finding: FindingRecord;
    readonly mode: "approve_pending" | "direct_waive";
    readonly reason: string;
  } | null>(null);

  // P2-3: Clear stale P0 confirmation modal & prune draft notes whenever pending finding set changes.
  useEffect(() => {
    const activeIds = new Set(
      [...pendingP0Waivers, ...pendingDisputes].map((f) => f.id),
    );
    setConfirmP0Target((prev) =>
      prev && !activeIds.has(prev.finding.id) ? null : prev,
    );
    setNotesByFinding((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => activeIds.has(k))) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        if (activeIds.has(k)) next[k] = prev[k] ?? "";
      }
      return next;
    });
  }, [pendingDisputes, pendingP0Waivers]);

  if (
    pendingP0Waivers.length === 0 &&
    pendingDisputes.length === 0 &&
    confirmP0Target === null
  ) {
    return null;
  }

  const getNote = (findingId: string) => notesByFinding[findingId] ?? "";
  const setNote = (findingId: string, val: string) =>
    setNotesByFinding((prev) => ({ ...prev, [findingId]: val }));

  return (
    <div className="space-y-3">
      {/* Highest Priority: P0 Human Waiver Guardrail Confirmation */}
      {pendingP0Waivers.length > 0 ? (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-1.5 text-sm text-destructive">
                <Icon name="Lock" className="size-4 shrink-0" />
                <span>P0 高危豁免待人类确认 ({pendingP0Waivers.length})</span>
              </CardTitle>
              <Pill variant="secondary" size="sm" className="sh-badge-danger">
                物理拦截 · 必须人工拍板
              </Pill>
            </div>
            <CardDescription>
              已拦截 AI 线程对 P0 缺陷的直接豁免申请。请核对正反证据后决定放行还是打回强制修复。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingP0Waivers.map((f) => {
              const note = getNote(f.id);
              return (
                <div
                  key={f.id}
                  className="space-y-2.5 rounded-md border border-destructive/30 bg-background/95 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <SeverityBadge severity={f.severity} />
                      <span className="sh-wrap-safe text-sm font-semibold text-foreground">
                        {f.title}
                      </span>
                    </div>
                    {f.pendingWaiverAt ? (
                      <span className="text-xs text-muted-foreground">
                        {formatRelativeTime(f.pendingWaiverAt)}
                      </span>
                    ) : null}
                  </div>

                  {f.file ? (
                    <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                      {f.file}
                      {f.line ? `:${f.line}` : ""}
                    </div>
                  ) : null}

                  <div className={compact ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 gap-2 sm:grid-cols-2"}>
                    <div className="space-y-1 rounded-md border border-border/80 bg-muted/25 p-2.5 text-xs">
                      <div className="font-medium text-foreground">Reviewer 原始 P0 意见</div>
                      <p className="sh-wrap-safe leading-relaxed text-muted-foreground">
                        {f.detail}
                      </p>
                    </div>
                    <div className="space-y-1 rounded-md border border-border/80 bg-muted/25 p-2.5 text-xs">
                      <div className="font-medium text-foreground">申请豁免理由与反驳证据</div>
                      <p className="sh-wrap-safe leading-relaxed text-foreground">
                        {f.pendingWaiverReason || "（未提供理由）"}
                      </p>
                      {f.disputeEvidence ? (
                        <p className="sh-wrap-safe border-t border-border/60 pt-1 text-muted-foreground">
                          实证：{f.disputeEvidence}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor={`sh-p0-note-${f.id}`} className="text-xs">
                      你的批注或强制修复指引（可选）
                    </Label>
                    <Textarea
                      id={`sh-p0-note-${f.id}`}
                      rows={2}
                      value={note}
                      onChange={(e) => setNote(f.id, e.target.value)}
                      placeholder="驳回时可填修复要点；批准时可留安全核查备注"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void onRunAction(`reject-p0-${f.id}`, async () => {
                          await rpc.call("rejectP0Waiver", {
                            runId: run.id,
                            findingId: f.id,
                            ...(note.trim() ? { guidance: note.trim() } : {}),
                          });
                          setNote(f.id, "");
                        })
                      }
                    >
                      {busy === `reject-p0-${f.id}` ? "打回中..." : "驳回豁免，强制修复"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy !== null}
                      onClick={() =>
                        setConfirmP0Target({
                          finding: f,
                          mode: "approve_pending",
                          reason: note.trim() || f.pendingWaiverReason || "",
                        })
                      }
                    >
                      <Icon name="Lock" />
                      确认豁免此 P0
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {/* Single-Round Arbitration Panel (Disputed Findings / Split Panel) */}
      {pendingDisputes.length > 0 ? (
        <Card className="sh-surface-warning">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Icon name="AlertTriangle" className="size-4 shrink-0" />
                <span>Review 单轮仲裁 ({pendingDisputes.length})</span>
              </CardTitle>
              <Pill variant="secondary" size="sm" className="sh-badge-warning">
                单轮定案 · 禁二次申诉
              </Pill>
            </div>
            <CardDescription>
              对比审查意见与反驳实证后一锤定音：维持原判将强制修复；豁免会自动记入既定决策防止下轮重报。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {pendingDisputes.map((f) => {
              const note = getNote(f.id);
              const isP0 = f.severity === "P0" || f.maxSeverity === "P0";
              const categoryLabel = f.disputeCategory
                ? FINDING_DISPUTE_CATEGORY_LABELS[f.disputeCategory]
                : "误报申诉";
              return (
                <div
                  key={f.id}
                  className="space-y-2.5 rounded-md border border-border/80 bg-background/95 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <SeverityBadge severity={f.severity} />
                      <span className="sh-wrap-safe text-sm font-semibold text-foreground">
                        {f.title}
                      </span>
                    </div>
                    <Pill variant="outline" size="sm">
                      {categoryLabel}
                    </Pill>
                  </div>

                  {f.file ? (
                    <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                      {f.file}
                      {f.line ? `:${f.line}` : ""}
                    </div>
                  ) : null}

                  <div className={compact ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 gap-2 sm:grid-cols-2"}>
                    <div className="space-y-1 rounded-md border border-border/80 bg-muted/25 p-2.5 text-xs">
                      <div className="font-medium text-foreground">Reviewer 原始缺陷</div>
                      <p className="sh-wrap-safe leading-relaxed text-muted-foreground">
                        {f.detail}
                      </p>
                    </div>
                    <div className="space-y-1 rounded-md border border-border/80 bg-muted/25 p-2.5 text-xs">
                      <div className="font-medium text-foreground">
                        {f.disputeCategory === "panel_split"
                          ? "异构面板分歧摘要"
                          : "Remediation 举证与反驳"}
                      </div>
                      {f.disputeRebuttal ? (
                        <p className="sh-wrap-safe leading-relaxed text-foreground">
                          {f.disputeRebuttal}
                        </p>
                      ) : null}
                      {f.disputeEvidence ? (
                        <p className="sh-wrap-safe border-t border-border/60 pt-1 font-mono text-xs leading-relaxed text-muted-foreground">
                          {f.disputeEvidence}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {isP0 ? (
                    <Alert variant="destructive">
                      <Icon name="Lock" className="size-4" />
                      <AlertTitle>P0 高危提示</AlertTitle>
                      <AlertDescription>
                        此条目为 P0 级缺陷：点「豁免」将弹出高危二次确认。
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  <div className="space-y-1">
                    <Label htmlFor={`sh-arb-note-${f.id}`} className="text-xs">
                      裁决依据 / 修复指导（豁免时建议填写原因，将透传给后续 Reviewer）
                    </Label>
                    <Textarea
                      id={`sh-arb-note-${f.id}`}
                      rows={2}
                      value={note}
                      onChange={(e) => setNote(f.id, e.target.value)}
                      placeholder="例如：这是既定异步架构取舍，无需改同步；或：确实存在空指针，请补边界守卫并加单测"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void onRunAction(`uphold-${f.id}`, async () => {
                          await rpc.call("upholdFinding", {
                            runId: run.id,
                            findingId: f.id,
                            ...(note.trim() ? { guidance: note.trim() } : {}),
                          });
                          setNote(f.id, "");
                        })
                      }
                    >
                      {busy === `uphold-${f.id}` ? "提交中..." : "维持原判，要求修复"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={isP0 ? "destructive" : "outline"}
                      disabled={busy !== null}
                      onClick={() => {
                        const waiveReason =
                          note.trim() ||
                          f.disputeRebuttal?.trim() ||
                          "Verified false positive / settled design trade-off.";
                        if (isP0) {
                          setConfirmP0Target({
                            finding: f,
                            mode: "direct_waive",
                            reason: waiveReason,
                          });
                          return;
                        }
                        void onRunAction(`waive-${f.id}`, async () => {
                          await rpc.call("waiveFinding", {
                            runId: run.id,
                            findingId: f.id,
                            reason: waiveReason,
                          });
                          setNote(f.id, "");
                        });
                      }}
                    >
                      {busy === `waive-${f.id}`
                        ? "豁免中..."
                        : isP0
                          ? "豁免此 P0（需二次确认）"
                          : "确认误报，豁免并入账"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      <ConfirmDeleteDialog
        open={confirmP0Target !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && busy === null) setConfirmP0Target(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title="高危确认：豁免 P0 阻断缺陷？"
          description={
            confirmP0Target
              ? `你将亲自豁免 P0 级缺陷「${confirmP0Target.finding.title}」（${confirmP0Target.finding.id}）。豁免后系统会将其记入「已裁决豁免清单」并不再阻塞交付。请确认已核实不存在数据损坏、安全越权或核心崩溃风险。`
              : ""
          }
          confirmLabel={busy ? "提交中..." : "确认豁免 P0"}
          pending={busy !== null}
          onCancel={() => setConfirmP0Target(null)}
          onConfirm={() => {
            if (!confirmP0Target) return;
            const target = confirmP0Target;
            void onRunAction(`confirm-p0-${target.finding.id}`, async () => {
              if (target.mode === "approve_pending") {
                await rpc.call("approveP0Waiver", {
                  runId: run.id,
                  findingId: target.finding.id,
                  ...(getNote(target.finding.id).trim()
                    ? { note: getNote(target.finding.id).trim() }
                    : {}),
                });
              } else {
                await rpc.call("waiveFinding", {
                  runId: run.id,
                  findingId: target.finding.id,
                  reason: target.reason,
                });
              }
              setNote(target.finding.id, "");
              setConfirmP0Target(null);
            });
          }}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
