import { useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import type { AcceptanceScenario, DebtRecord } from "../../belay-core/domain/index.ts";
import {
  DEBT_KIND_LABELS,
  SCENARIO_VERDICT_META,
  formatTimeShort,
  shortDigest,
} from "../../hooks/cockpit-logic.ts";
import type { BelayActionState } from "../../hooks/use-belay-data.ts";

/** Flat Acceptance Scenarios (PASS/FAIL/BLOCKED, zero DAG) + Cross-Session Branch Debt panel. */

export function ScenariosAndDebtPanel({
  sessionId,
  scenarios,
  debts,
  actions,
  onAddScenario,
  onWaiveDebt,
}: {
  readonly sessionId: string;
  readonly scenarios: readonly AcceptanceScenario[];
  readonly debts: readonly DebtRecord[];
  readonly actions: BelayActionState;
  readonly onAddScenario: () => void;
  readonly onWaiveDebt: (debt: DebtRecord) => void;
}) {
  const [runningScenarioId, setRunningScenarioId] = useState<string | null>(null);
  const [lastRunNote, setLastRunNote] = useState<{
    readonly text: string;
    readonly variant: "default" | "destructive";
  } | null>(null);
  const openDebts = debts.filter((d) => d.resolvedAt === null);
  const resolvedDebts = debts.filter((d) => d.resolvedAt !== null);

  const runScenario = async (scenario: AcceptanceScenario) => {
    setRunningScenarioId(scenario.scenarioId);
    setLastRunNote(null);
    const res = await actions.runAccept({
      sessionId,
      scenarioId: scenario.scenarioId,
      producerId: scenario.expectedProducer,
    });
    setRunningScenarioId((cur) => (cur === scenario.scenarioId ? null : cur));
    if (res) {
      const extra = res.reasons.length > 0 ? ` · ${res.reasons.join(", ")}` : "";
      setLastRunNote({
        text: `${scenario.scenarioId}: ${res.verdict}${extra}`,
        variant: res.verdict === "PASS" ? "default" : "destructive",
      });
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      <section className="space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <h3 className="text-xs font-semibold text-foreground">验收场景（{scenarios.length}）</h3>
          <Button type="button" size="sm" variant="outline" disabled={actions.pending !== null} onClick={onAddScenario}>
            + 添加场景
          </Button>
        </div>
        {lastRunNote ? (
          <Alert variant={lastRunNote.variant} className="min-w-0 py-2">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <AlertDescription className="min-w-0 flex-1 break-words font-mono text-[11px]">
                {lastRunNote.text}
              </AlertDescription>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="shrink-0"
                aria-label="关闭验收结果提示"
                onClick={() => setLastRunNote(null)}
              >
                <Icon name="X" className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </Alert>
        ) : null}
        {scenarios.length === 0 ? (
          <EmptyState message="尚未登记验收场景。点击「+ 添加场景」定义 PASS / FAIL / BLOCKED 契约。" />
        ) : (
          <div className="space-y-1.5">
            {scenarios.map((scenario) => {
              const meta = SCENARIO_VERDICT_META[scenario.verdict];
              const isRunning = runningScenarioId === scenario.scenarioId;
              return (
                <Card key={scenario.scenarioId} className="min-w-0 space-y-1.5 p-2.5">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                        <span className="min-w-0 break-words text-xs font-medium text-foreground">{scenario.title}</span>
                      </div>
                      <p className="break-all font-mono text-[11px] text-muted-foreground">
                        {scenario.scenarioId} · producer: {scenario.expectedProducer}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      disabled={actions.pending !== null || isRunning}
                      onClick={() => void runScenario(scenario)}
                    >
                      {isRunning ? "验收中…" : "运行验收"}
                    </Button>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {scenario.requiredChecks.map((check) => (
                      <Pill key={check} variant="outline" size="sm">
                        {check}
                      </Pill>
                    ))}
                    {scenario.lastReceiptDigest ? (
                      <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                        receipt {shortDigest(scenario.lastReceiptDigest)}
                      </span>
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <h3 className="text-xs font-semibold text-foreground">
            跨会话分支债务（待偿 {openDebts.length} / 总计 {debts.length}）
          </h3>
        </div>
        {debts.length === 0 ? (
          <EmptyState message="当前分支无跨会话延迟债务。" />
        ) : (
          <div className="space-y-1.5">
            {openDebts.map((debt) => (
              <Card key={debt.debtId} className="min-w-0 space-y-1.5 border-amber-500/40 bg-amber-500/5 p-2.5">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-1.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{DEBT_KIND_LABELS[debt.kind]}</Badge>
                      <span className="truncate font-mono text-xs font-medium text-foreground">{debt.scopeRef}</span>
                    </div>
                    <p className="break-words text-[11px] text-muted-foreground">{debt.reason}</p>
                    <p className="break-all font-mono text-[11px] text-muted-foreground">
                      {debt.targetBranch} · {formatTimeShort(debt.createdAt)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={actions.pending !== null}
                    onClick={() => onWaiveDebt(debt)}
                  >
                    豁免债务（仅限界面）
                  </Button>
                </div>
              </Card>
            ))}
            {resolvedDebts.map((debt) => (
              <Card key={debt.debtId} className="min-w-0 space-y-0.5 p-2.5 opacity-80">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">已结清</Badge>
                  <Pill variant="outline" size="sm">
                    {DEBT_KIND_LABELS[debt.kind]}
                  </Pill>
                  <span className="truncate font-mono text-[11px] text-foreground">{debt.scopeRef}</span>
                </div>
                <p className="break-words text-[11px] text-muted-foreground">
                  {debt.resolvedBy ?? "—"} · {debt.resolvedAt ? formatTimeShort(debt.resolvedAt) : "—"}
                </p>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
