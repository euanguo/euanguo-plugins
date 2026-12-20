import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { ReviewFindingRecord } from "../../belay-core/domain/index.ts";
import type { BelayFindingWaiver } from "../../lib/bb-domain.ts";
import {
  FINDING_STATUS_LABELS,
  GATE_STATUS_META,
  REVIEW_ROUND_META,
  REVIEW_SEAT_META,
  deriveProtectedViolations,
  formatDurationMs,
  formatTimeShort,
  gateDurationMs,
  shortDigest,
  shortSha,
  summarizeFindings,
} from "../../hooks/cockpit-logic.ts";
import type { BelayActionState, BelaySessionDetailView } from "../../hooks/use-belay-data.ts";
import { EventsBlock, GitLedgerBlock } from "./GitAndEventsBlocks.tsx";
import { ConfirmActionDialog } from "./WaiveAndSignoffDialogs.tsx";

/** Shared evidence blocks for both 360px Thread Cockpit and Full Workbench. */

export type EvidenceScope = "all" | "gates" | "reviews" | "git" | "events";

function ReviewsBlock({
  detail,
  actions,
}: {
  readonly detail: BelaySessionDetailView;
  readonly actions: BelayActionState;
}) {
  const navigate = useBbNavigate();
  const [cancelRoundId, setCancelRoundId] = useState<string | null>(null);
  if (detail.reviewRounds.length === 0) return <EmptyState message="暂无盲审轮次。" />;
  return (
    <div className="min-w-0 space-y-2">
      {detail.reviewRounds.map((round) => {
        const meta = REVIEW_ROUND_META[round.status];
        return (
          <Card key={round.roundId} className="min-w-0 space-y-2 p-2.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge variant={meta.variant}>{meta.label}</Badge>
                <Pill variant="outline" size="sm">
                  {round.isolationMode}
                </Pill>
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {shortSha(round.headSha)}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {round.status === "running" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={actions.pending !== null}
                    onClick={() => setCancelRoundId(round.roundId)}
                  >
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
                  <div
                    key={seat.seatKey}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-md border border-border px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className={`inline-block size-2 shrink-0 rounded-full ${seatMeta.dotClass}`} />
                        <span className="truncate text-xs font-medium text-foreground">{seat.seatKey}</span>
                        <Pill variant="outline" size="sm">
                          {seatMeta.label}
                        </Pill>
                        {seat.verdict ? (
                          <Badge variant={seat.verdict === "pass" ? "secondary" : "destructive"}>
                            {seat.verdict}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {seat.providerId}:{seat.model}
                      </p>
                      {seat.summary ? (
                        <p className="break-words text-[11px] text-muted-foreground">{seat.summary}</p>
                      ) : null}
                    </div>
                    {seat.actorId ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="shrink-0"
                        onClick={() => navigate.toThread(seat.actorId ?? "")}
                      >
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
        description="立即中止当前运行中的盲审席位线程并清理只读快照。"
        confirmLabel="确认取消"
        pending={actions.pending === "review.cancel"}
        error={actions.error}
        onResetError={actions.reset}
        onOpenChange={(open) => { if (!open) setCancelRoundId(null); }}
        onConfirm={() => {
          if (!cancelRoundId) return;
          void actions
            .call("review.cancel", {
              sessionId: detail.session.sessionId,
              roundId: cancelRoundId,
              reason: "Cancelled from BB UI",
            })
            .then((ok) => { if (ok) setCancelRoundId(null); });
        }}
      />
    </div>
  );
}

function GatesBlock({
  detail,
  actions,
}: {
  readonly detail: BelaySessionDetailView;
  readonly actions: BelayActionState;
}) {
  const [cancelLedgerId, setCancelLedgerId] = useState<string | null>(null);
  if (detail.gateLedgers.length === 0) return <EmptyState message="尚未执行宿主机门禁。" />;
  const protectedCount = deriveProtectedViolations(detail);
  return (
    <div className="min-w-0 space-y-2">
      {detail.gateLedgers.map((ledger) => {
        const meta = GATE_STATUS_META[ledger.status];
        const duration = gateDurationMs(ledger);
        const lastExit = ledger.commandResults.at(-1)?.exitCode ?? null;
        return (
          <Collapsible key={ledger.ledgerId}>
            <Card className="min-w-0 space-y-1.5 p-2.5">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                  <Pill variant="outline" size="sm">
                    {ledger.tier}
                  </Pill>
                  <span className="text-[11px] text-muted-foreground">
                    exit {lastExit ?? "—"} · {formatDurationMs(duration)}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    fp {shortDigest(ledger.treeFingerprintDigest)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {ledger.status === "running" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={actions.pending !== null}
                      onClick={() => setCancelLedgerId(ledger.ledgerId)}
                    >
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
                <p className="break-words text-[11px] text-destructive">
                  Anti-Goodhart / 受保护路径告警：{protectedCount} 处越界
                </p>
              ) : ledger.status === "passed" ? (
                <p className="text-[11px] text-muted-foreground">Anti-Goodhart / 受保护路径：当前无越界</p>
              ) : null}
              <CollapsibleContent className="space-y-1.5 pt-1">
                {ledger.logPath ? (
                  <p className="break-all font-mono text-[11px] text-muted-foreground">log: {ledger.logPath}</p>
                ) : null}
                {ledger.commandResults.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">暂无命令输出记录。</p>
                ) : (
                  ledger.commandResults.map((res) => (
                    <div
                      key={`${ledger.ledgerId}:${res.command}:${res.exitCode ?? "none"}:${res.durationMs}`}
                      className="space-y-1 rounded-md border border-border bg-muted/40 p-2"
                    >
                      <p className="break-all font-mono text-[11px] text-foreground">
                        $ {res.command} (exit {res.exitCode ?? "—"}, {formatDurationMs(res.durationMs)}
                        {res.timedOut ? ", timed out" : ""})
                      </p>
                      {res.failureExcerpt ? (
                        <pre className="belay-scroll max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-destructive">
                          {res.failureExcerpt}
                        </pre>
                      ) : null}
                    </div>
                  ))
                )}
              </CollapsibleContent>
            </Card>
          </Collapsible>
        );
      })}
      <ConfirmActionDialog
        open={cancelLedgerId !== null}
        title="取消门禁"
        description="立即中止当前运行中的宿主机门禁进程组并将账目标记为已取消。"
        confirmLabel="确认取消"
        pending={actions.pending === "gate.cancel"}
        error={actions.error}
        onResetError={actions.reset}
        onOpenChange={(open) => { if (!open) setCancelLedgerId(null); }}
        onConfirm={() => {
          if (!cancelLedgerId) return;
          void actions
            .call("gate.cancel", {
              sessionId: detail.session.sessionId,
              ledgerId: cancelLedgerId,
            })
            .then((ok) => { if (ok) setCancelLedgerId(null); });
        }}
      />
    </div>
  );
}

function FindingsBlock({
  findings,
  waivers,
  onWaive,
}: {
  readonly findings: readonly ReviewFindingRecord[];
  readonly waivers: readonly BelayFindingWaiver[];
  readonly onWaive: (finding: ReviewFindingRecord) => void;
}) {
  const counts = summarizeFindings(findings, waivers);
  const waiverByKey = new Map(waivers.map((w) => [w.findingKey, w]));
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
      ) : (
        findings.map((item) => {
          const waiver = item.status === "closed" ? waiverByKey.get(item.findingKey) : undefined;
          const isOpen = item.status === "open" || item.status === "disputed";
          return (
            <Collapsible key={item.findingKey}>
              <Card className="min-w-0 space-y-1.5 p-2.5">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <Badge variant={item.severity === "P0" || item.severity === "P1" ? "destructive" : "outline"}>
                        {item.severity}
                      </Badge>
                      <Pill variant={waiver ? "outline" : isOpen ? "secondary" : "outline"} size="sm">
                        {waiver ? "已豁免" : FINDING_STATUS_LABELS[item.status]}
                      </Pill>
                      <span className="min-w-0 break-words text-xs font-medium text-foreground">{item.title}</span>
                    </div>
                    {item.file ? (
                      <p className="break-all font-mono text-[11px] text-muted-foreground">
                        {item.file}
                        {item.line ? `:${item.line}` : ""}
                      </p>
                    ) : null}
                  </div>
                  {isOpen ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={item.severity === "P0" ? "destructive" : "outline"}
                      className="shrink-0"
                      onClick={() => onWaive(item)}
                    >
                      {item.severity === "P0" || item.severity === "P1" ? "豁免（仅限界面）" : "豁免"}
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
                  {item.evidence.length > 0 ? (
                    <p className="break-words">证据：{item.evidence.join(" | ")}</p>
                  ) : null}
                  {item.closureProof ? <p className="break-words">闭环证明：{item.closureProof}</p> : null}
                  {waiver ? <p className="break-words">豁免原因：{waiver.reason}</p> : null}
                  {item.disputeReason ? <p className="break-words">申诉理由：{item.disputeReason}</p> : null}
                  <p className="break-words">
                    提出：{item.raisedBy.join(", ") || "—"} · 关闭：{item.closedBy ?? "—"}
                  </p>
                </CollapsibleContent>
              </Card>
            </Collapsible>
          );
        })
      )}
    </div>
  );
}

export function EvidenceSections({
  detail,
  actions,
  onWaive,
  scope = "all",
}: {
  readonly detail: BelaySessionDetailView;
  readonly actions: BelayActionState;
  readonly onWaive: (finding: ReviewFindingRecord) => void;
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
          <FindingsBlock findings={detail.findings} waivers={detail.waivers} onWaive={onWaive} />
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
