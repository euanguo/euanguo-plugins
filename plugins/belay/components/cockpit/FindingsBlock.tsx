import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import type { ReviewFindingRecord } from "../../belay-core/domain/index.ts";
import type { BelayFindingWaiver } from "../../lib/bb-domain.ts";
import { FINDING_STATUS_LABELS, summarizeFindings } from "../../hooks/cockpit-logic.ts";

const RESOLUTION_KIND_LABELS: Readonly<
  Record<NonNullable<ReviewFindingRecord["resolutionKind"]>, string>
> = {
  fixed_closure: "评审闭环",
  disproved: "反证关闭",
  ui_waiver: "界面豁免",
};

function resolutionLabel(finding: ReviewFindingRecord): string {
  return finding.resolutionKind ? RESOLUTION_KIND_LABELS[finding.resolutionKind] : "-";
}

function DisproofEvidenceBlock({ finding }: { readonly finding: ReviewFindingRecord }) {
  const evidence = finding.disproofEvidence ?? [];
  const disprovedBy = finding.disprovedBy ?? [];
  if (evidence.length === 0 && disprovedBy.length === 0) return null;
  return (
    <div className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 p-2">
      <p className="font-medium text-foreground">已验证反证证据（仍阻断）</p>
      <p className="break-words">反证席位：{disprovedBy.join(", ") || "—"}</p>
      {evidence.map((item) => (
        <div
          key={`${item.kind}:${item.file}:${item.quote}:${item.rationale}`}
          className="space-y-0.5 rounded border border-border/60 bg-background/60 p-1.5"
        >
          <p className="break-all font-mono">
            {item.kind} · {item.file}
          </p>
          <p className="whitespace-pre-wrap break-words">引用：{item.quote}</p>
          <p className="break-words">理由：{item.rationale}</p>
          {item.commandExcerpt ? (
            <p className="break-all font-mono">命令：{item.commandExcerpt}</p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export function FindingsBlock({
  findings,
  waivers,
  onWaive,
}: {
  readonly findings: readonly ReviewFindingRecord[];
  readonly waivers: readonly BelayFindingWaiver[];
  readonly onWaive: (finding: ReviewFindingRecord) => void;
}) {
  const counts = summarizeFindings(findings, waivers);
  const waiverByKey = new Map(waivers.map((waiver) => [waiver.findingKey, waiver]));
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Pill variant={counts.openP0 > 0 ? "destructive" : "outline"} size="sm">
          P0 {counts.openP0}
        </Pill>
        <Pill variant={counts.openP1 > 0 ? "destructive" : "outline"} size="sm">
          P1 {counts.openP1}
        </Pill>
        <Pill variant="outline" size="sm">
          P2 {counts.openP2}
        </Pill>
        <Pill variant="outline" size="sm">
          P3 {counts.openP3}
        </Pill>
        <span className="ml-auto text-[11px] text-muted-foreground">
          已闭环 {counts.closedTotal} · 已豁免 {counts.waivedTotal}
        </span>
      </div>
      {findings.length === 0 ? (
        <EmptyState message="当前没有审查 Finding。" />
      ) : (
        findings.map((item) => {
          const waiver = item.status === "closed" ? waiverByKey.get(item.findingKey) : undefined;
          const isDisprovedCandidate = item.status === "disproved_candidate";
          const isOpen =
            item.status === "open" || item.status === "disputed" || isDisprovedCandidate;
          const highRiskP0 = item.severity === "P0" && (item.corroboratedCount ?? 1) >= 2;
          const waiverLabel = isDisprovedCandidate
            ? "确认反证（仅限界面）"
            : item.severity === "P0" || item.severity === "P1"
              ? "豁免（仅限界面）"
              : "豁免";
          return (
            <Collapsible key={item.findingKey}>
              <Card className="min-w-0 space-y-1.5 p-2.5">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <Badge variant={item.severity === "P0" || item.severity === "P1" ? "destructive" : "outline"}>
                        {item.severity}
                      </Badge>
                      {isDisprovedCandidate ? (
                        <Badge variant="destructive">仍阻断 · 待人工确认</Badge>
                      ) : (
                        <Pill variant={waiver ? "outline" : isOpen ? "secondary" : "outline"} size="sm">
                          {waiver ? "已豁免" : FINDING_STATUS_LABELS[item.status]}
                        </Pill>
                      )}
                      <span className="min-w-0 break-words text-xs font-medium text-foreground">
                        {item.title}
                      </span>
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
                      {waiverLabel}
                    </Button>
                  ) : null}
                </div>
                {highRiskP0 ? (
                  <Alert variant="destructive">
                    <AlertTitle>高风险 P0 · 多席位独立佐证</AlertTitle>
                    <AlertDescription>
                      该 P0 已由 {item.corroboratedCount ?? 1} 个独立席位佐证；即使出现反证候选也必须人工确认，不会自动关闭。
                    </AlertDescription>
                  </Alert>
                ) : null}
                <CollapsibleTrigger asChild>
                  <Button type="button" size="sm" variant="ghost" className="gap-1 [&[data-state=open]>svg]:rotate-180">
                    <span>详情与证据</span>
                    <Icon name="ChevronDown" className="size-3.5 transition-transform" aria-hidden="true" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-1 pt-1 text-[11px] text-muted-foreground">
                  <p className="break-words text-foreground">{item.detail}</p>
                  <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2">
                    <p className="font-medium text-foreground">原 Finding 证据</p>
                    {item.evidence.length > 0 ? (
                      <p className="break-words">证据：{item.evidence.join(" | ")}</p>
                    ) : (
                      <p>无附加证据。</p>
                    )}
                  </div>
                  <DisproofEvidenceBlock finding={item} />
                  <p className="break-words">
                    处理方式：{resolutionLabel(item)} · 反证轮次：{item.disproveAttempts ?? 0}
                  </p>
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
