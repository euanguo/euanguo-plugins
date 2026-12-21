import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Pill } from "@bb-ui/pill";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import type { DebtRecord, ReviewFindingRecord } from "../../belay-core/domain/index.ts";
import {
  BREAKER_STATE_META,
  SESSION_STATUS_BADGE,
  SESSION_STATUS_LABELS,
  deriveHeadSha,
  deriveProtectedViolations,
  filterSessions,
  filterSessionsByPaths,
  shortSha,
  type SessionFilterValue,
} from "../../hooks/cockpit-logic.ts";
import {
  useBelayActions,
  useBelayPolicy,
  useBelaySessionDetail,
  useBelaySessions,
} from "../../hooks/use-belay-data.ts";
import { ActionErrorBanner } from "../cockpit/ActionErrorBanner.tsx";
import { AuditStatusBanner } from "../cockpit/AuditStatusBanner.tsx";
import { EvidenceSections } from "../cockpit/EvidenceSections.tsx";
import { CopyResumeCapsuleButton, DecisionsTabPanel } from "../cockpit/ResumeAndDecisions.tsx";
import { ScenariosAndDebtPanel } from "../cockpit/ScenariosAndDebtPanel.tsx";
import {
  AddScenarioDialog,
  ConfirmActionDialog,
  SignoffDialog,
  WaiveDebtDialog,
  WaiveFindingDialog,
} from "../cockpit/WaiveAndSignoffDialogs.tsx";
import { SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS } from "../ui/catalog-pickers.tsx";

/** Space 1: Full session cockpit with desktop left rail, mobile selector, breaker controls, and tabbed evidence. */

const FILTERS: readonly { readonly id: SessionFilterValue; readonly label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "paused", label: "已暂停" },
  { id: "completed", label: "已完成" },
  { id: "abandoned", label: "已放弃" },
];

export function SessionCockpitView({
  projectId,
  projectPaths,
  selectedSessionId,
  onSelectSession,
}: {
  readonly projectId: string | null;
  readonly projectPaths: readonly string[] | null;
  readonly selectedSessionId: string | null;
  readonly onSelectSession: (sessionId: string) => void;
}) {
  const [filter, setFilter] = useState<SessionFilterValue>("all");
  const [evidenceTab, setEvidenceTab] = useState<
    "gates" | "reviews" | "decisions" | "git" | "events"
  >("gates");
  const [waiveTarget, setWaiveTarget] = useState<ReviewFindingRecord | null>(null);
  const [waiveDebtTarget, setWaiveDebtTarget] = useState<DebtRecord | null>(null);
  const [signoffOpen, setSignoffOpen] = useState(false);
  const [addScenarioOpen, setAddScenarioOpen] = useState(false);
  const [finishTarget, setFinishTarget] = useState<"completed" | "abandoned" | null>(null);
  const [resetBreakerOpen, setResetBreakerOpen] = useState(false);
  const isCompact = useIsCompactViewport();

  const sessionsQuery = useBelaySessions({ limit: 200 });
  const visibleSessions = useMemo(() => {
    const byProject = filterSessionsByPaths(sessionsQuery.data?.sessions ?? [], projectPaths);
    return filterSessions(byProject, filter);
  }, [sessionsQuery.data?.sessions, projectPaths, filter]);

  const activeId = useMemo(() => {
    if (selectedSessionId && visibleSessions.some((s) => s.sessionId === selectedSessionId)) {
      return selectedSessionId;
    }
    return selectedSessionId ?? visibleSessions[0]?.sessionId ?? null;
  }, [selectedSessionId, visibleSessions]);

  const detailQuery = useBelaySessionDetail(activeId);
  const detail = detailQuery.data ?? null;
  const policyQuery = useBelayPolicy(detail?.meta.projectId ?? projectId);
  const actions = useBelayActions();
  const isTerminal = detail?.session.status === "completed" || detail?.session.status === "abandoned";
  const activeWorktreeCount = detail ? detail.worktrees.filter((w) => w.status !== "cleaned").length : 0;
  const headSha = detail ? deriveHeadSha(detail) : null;
  const protectedViolations = detail ? deriveProtectedViolations(detail) : 0;
  const breakerMeta = detail ? BREAKER_STATE_META[detail.breaker.status] : null;
  const anyDialogOpen =
    waiveTarget !== null ||
    waiveDebtTarget !== null ||
    signoffOpen ||
    addScenarioOpen ||
    finishTarget !== null ||
    resetBreakerOpen;

  return (
    <div className={`flex min-h-0 min-w-0 flex-1 gap-3 ${isCompact ? "flex-col" : "flex-row"}`}>
      {!isCompact ? (
        <aside className="flex min-h-0 w-80 shrink-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1 pb-0.5">
            {FILTERS.map((entry) => (
              <Button
                key={entry.id}
                type="button"
                size="sm"
                className="shrink-0"
                variant={filter === entry.id ? "secondary" : "ghost"}
                onClick={() => setFilter(entry.id)}
              >
                {entry.label}
              </Button>
            ))}
          </div>
          <div className="belay-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {sessionsQuery.loading && visibleSessions.length === 0 ? (
              <EmptyState message="正在加载会话…" className="p-2" />
            ) : visibleSessions.length === 0 ? (
              <EmptyState message="没有匹配的会话。" className="p-2" />
            ) : (
              visibleSessions.map((session) => {
                const isActive = session.sessionId === activeId;
                return (
                  <Card
                    key={session.sessionId}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isActive}
                    onClick={() => onSelectSession(session.sessionId)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      onSelectSession(session.sessionId);
                    }}
                    className={`min-w-0 cursor-pointer space-y-1 px-2.5 py-2 transition-colors ${
                      isActive ? "border-primary bg-secondary/70 ring-1 ring-primary/30" : "hover:border-primary/50"
                    }`}
                  >
                    <span className="line-clamp-2 block w-full text-xs font-medium text-foreground">
                      {session.title}
                    </span>
                    <span className="flex w-full min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                      <Badge variant={SESSION_STATUS_BADGE[session.status]}>
                        {SESSION_STATUS_LABELS[session.status]}
                      </Badge>
                      <span className="truncate font-mono">{session.targetBranch}</span>
                    </span>
                  </Card>
                );
              })
            )}
          </div>
        </aside>
      ) : (
        <div className="space-y-1.5">
          <div className="belay-scroll flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5">
            {FILTERS.map((entry) => (
              <Button
                key={entry.id}
                type="button"
                size="sm"
                className="shrink-0"
                variant={filter === entry.id ? "secondary" : "ghost"}
                onClick={() => setFilter(entry.id)}
              >
                {entry.label}
              </Button>
            ))}
          </div>
          {visibleSessions.length > 0 ? (
            <Select value={activeId ?? ""} onValueChange={onSelectSession}>
              <SelectTrigger aria-label="选择会话" className={SELECT_TRIGGER_CLASS}>
                <SelectValue placeholder="选择会话" />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {visibleSessions.map((session) => (
                  <SelectItem key={session.sessionId} value={session.sessionId}>
                    {session.title} · {SESSION_STATUS_LABELS[session.status]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      )}

      <div className="belay-scroll min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto">
        {sessionsQuery.error ? (
          <EmptyState message={sessionsQuery.error} />
        ) : activeId === null ? (
          <EmptyStatePanel className="space-y-1.5 text-left">
            <p className="text-sm font-medium text-foreground">暂无 Belay 会话</p>
            <p className="text-xs text-muted-foreground">
              在任意线程按 ⌘⇧B 插入校验配方或原子技能，或让 Agent 调用 belay_session(init) 创建会话。
            </p>
          </EmptyStatePanel>
        ) : detailQuery.loading && !detail ? (
          <EmptyState message="正在读取会话详情…" />
        ) : detailQuery.error && !detail ? (
          <EmptyState message={detailQuery.error} />
        ) : detail ? (
          <>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-card p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <h2 className="min-w-0 break-words text-sm font-semibold text-foreground">
                    {detail.session.title}
                  </h2>
                  <Badge variant={SESSION_STATUS_BADGE[detail.session.status]}>
                    {SESSION_STATUS_LABELS[detail.session.status]}
                  </Badge>
                  <Pill variant="outline" size="sm">
                    {detail.meta.playbookId ?? detail.session.targetBranch}
                  </Pill>
                  {breakerMeta ? (
                    <Badge variant={breakerMeta.variant}>{breakerMeta.label}</Badge>
                  ) : null}
                </div>
                <p
                  className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] text-muted-foreground"
                  title={`${detail.session.repoPath} · ${detail.session.targetBranch} · base ${shortSha(detail.session.baseSha)} → head ${shortSha(headSha)}`}
                >
                  <span>{detail.session.targetBranch}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {shortSha(detail.session.baseSha)} → {shortSha(headSha)}
                  </span>
                  {detail.session.waveBaseSha && detail.session.waveBaseSha !== detail.session.baseSha ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">wave {shortSha(detail.session.waveBaseSha)}</span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">迭代 {detail.breaker.totalIterations}</span>
                </p>
                {detail.breaker.status === "TRIPPED" && detail.breaker.tripReason ? (
                  <p className="break-words text-[11px] text-destructive">
                    熔断原因：{detail.breaker.tripReason}
                    {detail.breaker.tripDetail ? ` · ${detail.breaker.tripDetail}` : ""}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <CopyResumeCapsuleButton sessionId={detail.session.sessionId} actions={actions} />
                {detail.breaker.status === "TRIPPED" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={actions.pending !== null}
                    onClick={() => setResetBreakerOpen(true)}
                  >
                    重置熔断器（仅限界面）
                  </Button>
                ) : null}
                {!isTerminal ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      disabled={actions.pending !== null}
                      onClick={() => setFinishTarget("completed")}
                    >
                      完成
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={actions.pending !== null}
                      onClick={() =>
                        void actions.call("session.finish", {
                          sessionId: detail.session.sessionId,
                          status: "paused",
                        })
                      }
                    >
                      暂停
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={actions.pending !== null}
                      onClick={() => setFinishTarget("abandoned")}
                    >
                      放弃
                    </Button>
                  </>
                ) : null}
              </div>
            </div>

            <AuditStatusBanner
              audit={detail.audit}
              headSha={headSha}
              baseSha={detail.session.baseSha}
              waveBaseSha={detail.session.waveBaseSha ?? null}
              protectedViolations={protectedViolations}
              signoffRequired={policyQuery.data?.effective.requireSignoff ?? false}
              onRequestSignoff={() => { actions.reset(); setSignoffOpen(true); }}
            />

            <ActionErrorBanner error={anyDialogOpen ? null : actions.error} onDismiss={actions.reset} />

            <ScenariosAndDebtPanel
              sessionId={detail.session.sessionId}
              scenarios={detail.scenarios}
              debts={detail.debts}
              actions={actions}
              onAddScenario={() => { actions.reset(); setAddScenarioOpen(true); }}
              onWaiveDebt={(debt) => { actions.reset(); setWaiveDebtTarget(debt); }}
            />

            <Tabs value={evidenceTab} onValueChange={(v) => setEvidenceTab(v as typeof evidenceTab)}>
              <TabsList className="belay-scroll w-full justify-start overflow-x-auto">
                <TabsTrigger value="gates" className="shrink-0 data-[state=active]:border data-[state=active]:border-border">
                  门禁 ({detail.gateLedgers.length})
                </TabsTrigger>
                <TabsTrigger value="reviews" className="shrink-0 data-[state=active]:border data-[state=active]:border-border">
                  盲审 ({detail.reviewRounds.length}/{detail.findings.length})
                </TabsTrigger>
                <TabsTrigger value="decisions" className="shrink-0 data-[state=active]:border data-[state=active]:border-border">
                  决策 ({detail.decisions.length})
                </TabsTrigger>
                <TabsTrigger value="git" className="shrink-0 data-[state=active]:border data-[state=active]:border-border">
                  提交 ({detail.commits.length + activeWorktreeCount})
                </TabsTrigger>
                <TabsTrigger value="events" className="shrink-0 data-[state=active]:border data-[state=active]:border-border">
                  事件 ({detail.events.length})
                </TabsTrigger>
              </TabsList>
              <TabsContent value="gates" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={(f) => { actions.reset(); setWaiveTarget(f); }} scope="gates" />
              </TabsContent>
              <TabsContent value="reviews" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={(f) => { actions.reset(); setWaiveTarget(f); }} scope="reviews" />
              </TabsContent>
              <TabsContent value="decisions" className="min-w-0">
                <DecisionsTabPanel decisions={detail.decisions} />
              </TabsContent>
              <TabsContent value="git" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={(f) => { actions.reset(); setWaiveTarget(f); }} scope="git" />
              </TabsContent>
              <TabsContent value="events" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={(f) => { actions.reset(); setWaiveTarget(f); }} scope="events" />
              </TabsContent>
            </Tabs>

            <WaiveFindingDialog
              sessionId={detail.session.sessionId}
              finding={waiveTarget}
              actions={actions}
              onClose={() => setWaiveTarget(null)}
            />
            <WaiveDebtDialog
              sessionId={detail.session.sessionId}
              debt={waiveDebtTarget}
              actions={actions}
              onClose={() => setWaiveDebtTarget(null)}
            />
            <SignoffDialog
              sessionId={detail.session.sessionId}
              open={signoffOpen}
              audit={detail.audit}
              headSha={headSha}
              actions={actions}
              onClose={() => setSignoffOpen(false)}
            />
            <AddScenarioDialog
              sessionId={detail.session.sessionId}
              open={addScenarioOpen}
              actions={actions}
              onClose={() => setAddScenarioOpen(false)}
            />
            <ConfirmActionDialog
              open={finishTarget !== null}
              title={finishTarget === "completed" ? "结束并标记会话已完成" : "放弃此会话"}
              description={
                finishTarget === "completed"
                  ? "确认交付已完成？后续仍可在事件流中查看全部证据。"
                  : "确认放弃当前会话？工作树和历史记录会被保留供审计。"
              }
              confirmLabel={finishTarget === "completed" ? "确认完成" : "确认放弃"}
              destructive={finishTarget === "abandoned"}
              pending={actions.pending === "session.finish"}
              error={actions.error}
              onResetError={actions.reset}
              onOpenChange={(open) => { if (!open) setFinishTarget(null); }}
              onConfirm={() => {
                if (!finishTarget) return;
                void actions
                  .call("session.finish", {
                    sessionId: detail.session.sessionId,
                    status: finishTarget,
                  })
                  .then((ok) => { if (ok) setFinishTarget(null); });
              }}
            />
            <ConfirmActionDialog
              open={resetBreakerOpen}
              title="重置熔断器（仅限界面）"
              description="仅在人工排查完震荡、无进展或重复错误根因后重置 CircuitBreaker。该操作会写入事件流。"
              confirmLabel="确认重置"
              destructive
              pending={actions.pending === "loop.reset_breaker"}
              error={actions.error}
              onResetError={actions.reset}
              onOpenChange={setResetBreakerOpen}
              onConfirm={() => {
                void actions
                  .resetBreaker(detail.session.sessionId)
                  .then((ok) => { if (ok) setResetBreakerOpen(false); });
              }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
