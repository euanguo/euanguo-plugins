import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { FindingState, SessionWorktreeRecord } from "../../lib/domain-types.ts";
import {
  GATE_STATUS_META, REVIEW_ROUND_META, REVIEW_SEAT_META, WORKTREE_STATE_LABELS,
  formatDurationMs, formatTimeShort, shortDigest, shortSha, summarizeFindings,
} from "../../hooks/cockpit-logic.ts";
import type { SessionDetailView, WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import { ConfirmActionDialog } from "./WaiveAndSignoffDialogs.tsx";

/** Shared evidence blocks for both 360px Thread Sidebar and Full Workbench. */

export type EvidenceScope = "all" | "gates" | "reviews" | "git" | "events";

function ReviewsBlock({
  detail, actions,
}: {
  readonly detail: SessionDetailView;
  readonly actions: WorkflowActionState;
}) {
  const navigate = useBbNavigate();
  const [cancelRoundId, setCancelRoundId] = useState<string | null>(null);
  if (detail.reviewRounds.length === 0) return <EmptyState message="暂无盲审轮次。" />;
  return (
    <div className="min-w-0 space-y-2">
      {detail.reviewRounds.map((round) => {
        const meta = REVIEW_ROUND_META[round.status];
        return (
          <Card key={round.id} className="min-w-0 space-y-2 p-2.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge variant={meta.variant}>{meta.label}</Badge>
                <span className="truncate font-mono text-[11px] text-muted-foreground">{round.diffBaseRef}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {round.status === "running" ? (
                  <Button type="button" size="sm" variant="outline"
                    className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={actions.pending !== null}
                    onClick={() => setCancelRoundId(round.id)}>
                    取消轮次
                  </Button>
                ) : null}
                <span className="text-[11px] text-muted-foreground">{formatTimeShort(round.createdAt)}</span>
              </div>
            </div>
            {round.summary ? <p className="break-words text-xs text-muted-foreground">{round.summary}</p> : null}
            <div className="space-y-1.5">
              {round.seats.map((seat) => {
                const seatMeta = REVIEW_SEAT_META[seat.status];
                return (
                  <div key={seat.id} className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-md border border-border px-2 py-1.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className={`inline-block size-2 shrink-0 rounded-full ${seatMeta.dotClass}`} />
                        <span className="truncate text-xs font-medium text-foreground">{seat.seatKey}</span>
                        <Pill variant="outline" size="sm">{seatMeta.label}</Pill>
                        {seat.degraded ? <Badge variant="destructive">已降级</Badge> : null}
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {seat.providerId ?? "—"}{seat.model ? `:${seat.model}` : ""}
                      </p>
                      {seat.error ? <p className="break-words text-[11px] text-destructive">{seat.error}</p> : null}
                    </div>
                    {seat.threadId ? (
                      <Button type="button" size="sm" variant="ghost" className="shrink-0"
                        onClick={() => navigate.toThread(seat.threadId ?? "")}>
                        子线程 ↗
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}
      <ConfirmActionDialog
        open={cancelRoundId !== null}
        title="取消盲审轮次"
        description="立即中止当前运行中的盲审席位线程并将该轮次标记为已取消。"
        confirmLabel="确认取消"
        pending={actions.pending === "review.cancel"}
        onOpenChange={(open) => { if (!open) setCancelRoundId(null); }}
        onConfirm={() => {
          if (!cancelRoundId) return;
          void actions.call("review.cancel", {
            sessionId: detail.session.sessionId,
            roundId: cancelRoundId,
            reason: "Cancelled from BB UI",
          }).then((ok) => { if (ok) setCancelRoundId(null); });
        }}
      />
    </div>
  );
}

function GatesBlock({
  detail, actions,
}: {
  readonly detail: SessionDetailView;
  readonly actions: WorkflowActionState;
}) {
  const [cancelLedgerId, setCancelLedgerId] = useState<string | null>(null);
  if (detail.gateLedgers.length === 0) return <EmptyState message="尚未执行宿主机门禁。" />;
  const protectedCount = detail.audit.protectedViolations.length;
  return (
    <div className="min-w-0 space-y-2">
      {detail.gateLedgers.map((ledger) => {
        const meta = GATE_STATUS_META[ledger.status];
        return (
          <Collapsible key={ledger.id}>
            <Card className="min-w-0 space-y-1.5 p-2.5">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                  <Pill variant="outline" size="sm">{ledger.tier}</Pill>
                  <span className="text-[11px] text-muted-foreground">exit {ledger.exitCode ?? "—"} · {formatDurationMs(ledger.durationMs)}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">fp {shortDigest(ledger.treeFingerprint)}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {ledger.status === "running" ? (
                    <Button type="button" size="sm" variant="outline"
                      className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={actions.pending !== null}
                      onClick={() => setCancelLedgerId(ledger.id)}>
                      取消门禁
                    </Button>
                  ) : null}
                  <CollapsibleTrigger asChild>
                    <Button type="button" size="sm" variant="ghost" className="gap-1 [&[data-state=open]>svg]:rotate-180">
                      <span>日志</span>
                      <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
                    </Button>
                  </CollapsibleTrigger>
                </div>
              </div>
              {protectedCount > 0 ? (
                <p className="break-words text-[11px] text-destructive">Anti-Goodhart / 受保护路径告警：{protectedCount} 处越界</p>
              ) : ledger.status === "passed" ? (
                <p className="text-[11px] text-muted-foreground">Anti-Goodhart / 受保护路径：当前无越界</p>
              ) : null}
              <CollapsibleContent className="space-y-1 pt-1">
                {ledger.spillPath ? (
                  <p className="break-all font-mono text-[11px] text-muted-foreground">spill: {ledger.spillPath}</p>
                ) : null}
                <pre className="wh-scroll max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground">
                  {ledger.outputTail.trim() || "（无输出）"}
                </pre>
              </CollapsibleContent>
            </Card>
          </Collapsible>
        );
      })}
      <ConfirmActionDialog
        open={cancelLedgerId !== null}
        title="取消门禁"
        description="立即中止当前运行中的宿主机门禁进程组并将该账目标记为已取消。"
        confirmLabel="确认取消"
        pending={actions.pending === "gate.cancel"}
        onOpenChange={(open) => { if (!open) setCancelLedgerId(null); }}
        onConfirm={() => {
          if (!cancelLedgerId) return;
          void actions.call("gate.cancel", {
            sessionId: detail.session.sessionId,
            ledgerId: cancelLedgerId,
            reason: "Cancelled from BB UI",
          }).then((ok) => { if (ok) setCancelLedgerId(null); });
        }}
      />
    </div>
  );
}

function FindingsBlock({
  findings, onWaive,
}: {
  readonly findings: readonly FindingState[];
  readonly onWaive: (finding: FindingState) => void;
}) {
  const counts = summarizeFindings(findings);
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Pill variant={counts.openP0 > 0 ? "destructive" : "outline"} size="sm">P0 {counts.openP0}</Pill>
        <Pill variant={counts.openP1 > 0 ? "destructive" : "outline"} size="sm">P1 {counts.openP1}</Pill>
        <Pill variant="outline" size="sm">P2 {counts.openP2}</Pill>
        <Pill variant="outline" size="sm">P3 {counts.openP3}</Pill>
        <span className="ml-auto text-[11px] text-muted-foreground">
          已闭环 {counts.closedTotal} · 已豁免 {counts.waivedTotal}
        </span>
      </div>
      {findings.length === 0 ? (
        <EmptyState message="当前没有审查 Finding。" />
      ) : findings.map((item) => (
        <Collapsible key={item.findingKey}>
          <Card className="min-w-0 space-y-1.5 p-2.5">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <Badge variant={item.severity === "P0" || item.severity === "P1" ? "destructive" : "outline"}>
                    {item.severity}
                  </Badge>
                  <Pill variant={item.status === "open" ? "secondary" : "outline"} size="sm">{item.status}</Pill>
                  <span className="min-w-0 break-words text-xs font-medium text-foreground">{item.title}</span>
                </div>
                {item.file ? (
                  <p className="break-all font-mono text-[11px] text-muted-foreground">
                    {item.file}{item.line ? `:${item.line}` : ""}
                  </p>
                ) : null}
              </div>
              {item.status === "open" ? (
                <Button type="button" size="sm" variant={item.severity === "P0" ? "destructive" : "outline"}
                  className="shrink-0" onClick={() => onWaive(item)}>
                  {item.severity === "P0" ? "豁免（仅限界面）" : "豁免"}
                </Button>
              ) : null}
            </div>
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="gap-1 [&[data-state=open]>svg]:rotate-180">
                <span>详情与证据</span>
                <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-1 pt-1 text-[11px] text-muted-foreground">
              <p className="break-words text-foreground">{item.detail}</p>
              {item.proof ? <p className="break-words">证据：{item.proof}</p> : null}
              {item.waiveReason ? <p className="break-words">豁免原因：{item.waiveReason}</p> : null}
              <p className="break-words">
                提出：{item.raisedBy.join(", ") || "—"} · 关闭：{item.closedBy ?? "—"}
              </p>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      ))}
    </div>
  );
}

function GitLedgerBlock({
  detail, actions,
}: {
  readonly detail: SessionDetailView;
  readonly actions: WorkflowActionState;
}) {
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [cleanupTarget, setCleanupTarget] = useState<SessionWorktreeRecord | null>(null);
  const hasRollback = Boolean(detail.session.baseSha || detail.audit.headSha);
  const activeWorktrees = detail.worktrees.filter((w) => w.state !== "cleaned");
  const isTerminal = detail.session.status === "completed" || detail.session.status === "abandoned";

  return (
    <div className="min-w-0 space-y-2.5">
      <Card className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-2.5">
        <div className="min-w-0 space-y-0.5 text-xs">
          <p className="font-medium text-foreground">检查点与回滚</p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            base {shortSha(detail.session.baseSha)} → head {shortSha(detail.audit.headSha)}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={!hasRollback || actions.pending !== null}
          onClick={() => setConfirmRollback(true)}>
          回滚
        </Button>
      </Card>

      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">Worktrees（{detail.worktrees.length}）</p>
        {detail.worktrees.length === 0 ? <EmptyState message="无隔离 Worktree。" /> : activeWorktrees.length === 0 ? (
          <EmptyState message="全部 Worktree 已清理。" />
        ) : activeWorktrees.map((wt) => (
          <Card key={wt.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate text-xs font-medium">{wt.label}</span>
                <Pill variant="outline" size="sm">{WORKTREE_STATE_LABELS[wt.state]}</Pill>
                {isTerminal ? <Badge variant="destructive">会话已结束 · 待清理</Badge> : null}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">{wt.branch}</p>
            </div>
            <Button type="button" size="sm" variant="outline" className="shrink-0"
              disabled={actions.pending !== null} onClick={() => setCleanupTarget(wt)}>
              清理
            </Button>
          </Card>
        ))}
      </div>

      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">本地提交（{detail.commits.length}）</p>
        {detail.commits.length === 0 ? <EmptyState message="尚未记录本地提交。" /> : detail.commits.map((cmt) => (
          <Card key={cmt.id} className="min-w-0 space-y-0.5 p-2.5 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Pill variant="secondary" size="sm">{cmt.sha.slice(0, 7)}</Pill>
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{cmt.message}</span>
            </div>
            <p className="text-[11px] text-muted-foreground">变更路径数：{cmt.paths.length || "全部"}</p>
          </Card>
        ))}
      </div>

      <ConfirmActionDialog
        open={confirmRollback}
        title="回滚工作树"
        description={`回滚至会话最新检查点（若无检查点则回退到 base ${shortSha(detail.session.baseSha)}，仅本地 reset）。请确认无未备份改动。`}
        confirmLabel="确认回滚"
        pending={actions.pending === "workspace.rollback"}
        onOpenChange={setConfirmRollback}
        onConfirm={() => {
          void actions.call("workspace.rollback", {
            sessionId: detail.session.sessionId,
          }).then((ok) => { if (ok) setConfirmRollback(false); });
        }}
      />
      <ConfirmActionDialog
        open={cleanupTarget !== null}
        title="清理 Worktree"
        description={`移除隔离工作树「${cleanupTarget?.label ?? ""}」并尝试删除其分支。`}
        confirmLabel="确认清理"
        pending={actions.pending === "workspace.worktree_cleanup"}
        onOpenChange={(open) => { if (!open) setCleanupTarget(null); }}
        onConfirm={() => {
          if (!cleanupTarget) return;
          void actions.call("workspace.worktree_cleanup", {
            sessionId: detail.session.sessionId,
            worktreeId: cleanupTarget.id,
            deleteBranch: true,
          }).then((ok) => { if (ok) setCleanupTarget(null); });
        }}
      />
    </div>
  );
}

function EventsBlock({ detail }: { readonly detail: SessionDetailView }) {
  if (detail.events.length === 0) return <EmptyState message="暂无事件记录。" />;
  return (
    <div className="min-w-0 space-y-1">
      {detail.events.slice(0, 50).map((evt) => (
        <div key={evt.seq} className="flex min-w-0 flex-wrap items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px]">
          <span className="shrink-0 font-mono text-muted-foreground">{formatTimeShort(evt.createdAt)}</span>
          <Pill variant="outline" size="sm">{evt.eventType}</Pill>
          <span className="shrink-0 text-muted-foreground">{evt.actor}</span>
        </div>
      ))}
    </div>
  );
}

export function EvidenceSections({
  detail, actions, onWaive, scope = "all",
}: {
  readonly detail: SessionDetailView;
  readonly actions: WorkflowActionState;
  readonly onWaive: (finding: FindingState) => void;
  readonly scope?: EvidenceScope;
}) {
  return (
    <div className="min-w-0 space-y-4">
      {scope === "all" || scope === "gates" ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">宿主机门禁</h3>
          <GatesBlock detail={detail} actions={actions} />
        </section>
      ) : null}
      {scope === "all" || scope === "reviews" ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">盲审轮次与席位</h3>
          <ReviewsBlock detail={detail} actions={actions} />
        </section>
      ) : null}
      {scope === "all" || scope === "reviews" ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">Findings 账本</h3>
          <FindingsBlock findings={detail.findings} onWaive={onWaive} />
        </section>
      ) : null}
      {scope === "all" || scope === "git" ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">检查点、Worktree 与提交</h3>
          <GitLedgerBlock detail={detail} actions={actions} />
        </section>
      ) : null}
      {scope === "events" ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">事件流</h3>
          <EventsBlock detail={detail} />
        </section>
      ) : null}
    </div>
  );
}
