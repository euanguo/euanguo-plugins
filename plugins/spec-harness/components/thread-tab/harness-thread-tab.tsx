import { useEffect, useRef, useState } from "react";
import {
  type ExperimentalThreadTabProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { Progress } from "@bb-ui/progress";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import {
  useHarnessDashboard,
  useHarnessThreadSnapshot,
} from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import {
  getDisplayedTrackStages,
  resolveEffectiveEfficiency,
} from "../../lib/schemas.ts";
import { FindingArbitrationPanel } from "../shared/finding-arbitration-panel.tsx";
import { ParentOversightPanel } from "../shared/parent-oversight-panel.tsx";
import { HorizontalFadeStrip } from "../shared/horizontal-fade-strip.tsx";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import { ProjectConfigDrawer } from "../shared/project-config-drawer.tsx";
import { ResponsiveModal } from "../shared/responsive-modal.tsx";
import {
  DifficultyTierBadge,
  FindingDisputeBadge,
  FindingStatusBadge,
  RUN_STAGE_LABELS,
  RunStatusBadge,
  SeverityBadge,
  TrackBadge,
  formatDurationMs,
  formatRelativeTime,
  formatTokens,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";
import { PlanAndClarificationPanel } from "../workbench/plan-and-clarification-panel.tsx";

export function HarnessThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const navigate = useBbNavigate();
  const { data: dash, refresh: refreshDash } = useHarnessDashboard();
  const { data, loading, error, refresh } = useHarnessThreadSnapshot({
    threadId,
    projectId: null,
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [amendmentModal, setAmendmentModal] = useState<{
    readonly amendmentId: string;
    readonly action: "approve" | "reject";
    readonly targetFile: string;
  } | null>(null);
  const [amendmentNote, setAmendmentNote] = useState("");

  const detail = data?.activeRun ?? null;
  const run = detail?.run ?? null;
  const resetScopeKey = `${threadId ?? ""}:${run?.id ?? ""}`;
  const prevResetScopeRef = useRef(resetScopeKey);

  useEffect(() => {
    if (prevResetScopeRef.current === resetScopeKey) return;
    prevResetScopeRef.current = resetScopeKey;
    setActionErr(null);
    setAmendmentModal(null);
    setAmendmentNote("");
  }, [resetScopeKey]);

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionErr(null);
    try {
      await fn();
      refresh();
      refreshDash();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const effectiveEfficiency = resolveEffectiveEfficiency(
    dash?.settings.efficiency,
    detail?.project.efficiencyOverride ?? data?.project?.efficiencyOverride,
    run?.optionsOverride?.efficiency,
  );
  const stages = run
    ? getDisplayedTrackStages(run, effectiveEfficiency, detail?.events)
    : [];
  const stageIdx = run ? Math.max(0, stages.indexOf(run.stage)) : 0;
  const progressPct =
    stages.length > 1 ? Math.round((stageIdx / (stages.length - 1)) * 100) : 0;
  const openFindings = (detail?.findings ?? []).filter((f) => f.status === "open");
  const pendingAmendments = (detail?.amendments ?? []).filter(
    (a) => a.status === "pending",
  );
  const pendingP0Waivers = (detail?.findings ?? []).filter(
    (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
  );
  const pendingArbitrations = (detail?.findings ?? []).filter(
    (f) => f.status === "open" && f.disputeStatus === "disputed",
  );
  const pendingClarifications = (detail?.clarifications ?? []).filter(
    (c) => c.status === "pending",
  );
  const awaitingParentOversight = Boolean(
    run &&
      run.status === "waiting_approval" &&
      (run.parentOversightStatus === "awaiting_milestone_review" ||
        run.parentOversightStatus === "awaiting_delivery_signoff"),
  );
  const awaitingPlanApproval = Boolean(
    run &&
      run.stage === "plan" &&
      run.planStatus === "draft" &&
      run.status === "waiting_approval",
  );
  const awaitingHumanAction =
    pendingP0Waivers.length > 0 ||
    pendingArbitrations.length > 0 ||
    awaitingParentOversight ||
    pendingClarifications.length > 0 ||
    awaitingPlanApproval ||
    pendingAmendments.length > 0;
  const blockMutationsForApproval =
    run?.status === "waiting_approval" ||
    pendingP0Waivers.length > 0 ||
    pendingArbitrations.length > 0;
  const mergedProjects = Array.from(
    new Map(
      [...(dash?.projects ?? []), ...(data?.project ? [data.project] : [])].map(
        (p) => [p.projectKey, p],
      ),
    ).values(),
  );

  const isAgentStage = Boolean(
    run &&
      (run.stage === "spec_review" ||
        run.stage === "preflight" ||
        run.stage === "plan" ||
        run.stage === "waves" ||
        run.stage === "review" ||
        run.stage === "remediation" ||
        run.stage === "simplify"),
  );

  return (
    <TooltipProvider>
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-sm"
        data-bb-plugin="spec-harness"
      >
        {/* Compact Sticky Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <SpecHarnessMarkGlyph className="size-4 shrink-0 text-primary" />
            <span className="truncate font-semibold">Spec Harness</span>
            {run ? <TrackBadge track={run.track} /> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="项目门禁与模型配置"
                  onClick={() => setProjectConfigOpen(true)}
                  className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                >
                  <Icon name="SlidersHorizontal" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>项目门禁与 Holdout 配置</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="新建交付 Run"
                  onClick={() => setNewRunOpen(true)}
                  className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                >
                  <Icon name="Plus" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>启动新交付 Run</TooltipContent>
            </Tooltip>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() =>
                navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, {
                  subPath: run ? run.id : undefined,
                })
              }
            >
              工作台
            </Button>
          </div>
        </div>

        {/* Single Main Scroll Container */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {loading && !data ? (
            <DelayedLoading>
              <div className="space-y-3">
                <Skeleton className="h-28 w-full rounded-lg" />
                <Skeleton className="h-9 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            </DelayedLoading>
          ) : error ? (
            <Alert variant="destructive">
              <Icon name="AlertCircle" className="size-4" />
              <AlertDescription className="sh-wrap-safe">{error}</AlertDescription>
            </Alert>
          ) : !run || !detail ? (
            <EmptyStatePanel className="space-y-3 py-6">
              <div className="text-sm font-medium text-foreground">
                当前项目暂无活跃交付 Run
              </div>
              <div className="text-xs text-muted-foreground">
                {data?.openspecChanges.length
                  ? `检测到 ${data.openspecChanges.length} 个活跃 OpenSpec 变更，可直接在此对话输入 @Spec Harness 或点击下方启动。`
                  : "可在此对话直接输入 @Spec Harness / /spec-harness，或点击下方启动确定性交付。"}
              </div>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <Button type="button" onClick={() => setNewRunOpen(true)}>
                  启动新交付 Run
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setProjectConfigOpen(true)}
                >
                  配置项目门禁
                </Button>
              </div>
            </EmptyStatePanel>
          ) : (
            <div className="space-y-3">
              {actionErr ? (
                <Alert variant="destructive">
                  <Icon name="AlertCircle" className="size-4" />
                  <AlertDescription className="sh-wrap-safe">
                    {actionErr}
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Active Run Status Card */}
              <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="sh-wrap-safe font-semibold text-foreground">
                      {run.changeId}
                    </span>
                    {run.originThreadId && run.originThreadId === threadId ? (
                      <Pill variant="secondary" size="sm" className="sh-badge-info">
                        已绑定本主对话
                      </Pill>
                    ) : null}
                    {run.ephemeralProfile ? (
                      <DifficultyTierBadge
                        tier={run.ephemeralProfile.difficultyTier}
                      />
                    ) : null}
                    {run.ephemeralProfile &&
                    run.ephemeralProfile.ratchets.length > 0 ? (
                      <Pill
                        variant="secondary"
                        size="sm"
                        className="sh-badge-warning"
                      >
                        E3 升档 ×{run.ephemeralProfile.ratchets.length}
                      </Pill>
                    ) : null}
                    {(run.handoffCount ?? 0) >= 5 ? (
                      <Pill
                        variant="secondary"
                        size="sm"
                        className="sh-badge-warning"
                      >
                        交接 {run.handoffCount} 次
                      </Pill>
                    ) : null}
                  </div>
                  <RunStatusBadge status={run.status} />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>当前阶段: {RUN_STAGE_LABELS[run.stage]}</span>
                    <span className="sh-tabular">{progressPct}%</span>
                  </div>
                  <Progress value={progressPct} />
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="sh-tabular">
                    Token: {formatTokens(run.tokensUsed)} /{" "}
                    {formatTokens(detail.budget?.maxTokens ?? 1_500_000)}
                  </span>
                  <span className="sh-tabular">
                    耗时:{" "}
                    {formatDurationMs(
                      (run.completedAt ?? Date.now()) - run.startedAt,
                    )}
                  </span>
                  <span className="sh-tabular">
                    审查轮次: {run.reviewRound}/{detail.budget?.maxReviewRounds ?? 3}
                  </span>
                </div>

                {run.activeProviderId && run.activeModel ? (
                  <div className="sh-wrap-safe text-xs text-muted-foreground">
                    当前模型: {run.activeProviderId}/{run.activeModel}
                  </div>
                ) : null}

                {run.blockedReason &&
                !(run.status === "waiting_approval" && awaitingHumanAction) ? (
                  <Alert variant="destructive">
                    <Icon name="AlertTriangle" className="size-4" />
                    <AlertDescription className="sh-wrap-safe">
                      {run.blockedReason}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {/* In-Place Decision Co-Pilot: P0 Waiver Lock, Review Single-Round Arbitration, Clarifications & Plan DAG */}
                {detail ? (
                  <FindingArbitrationPanel
                    key={`tab-arb-${threadId ?? ""}:${run.id}`}
                    detail={detail}
                    busy={busy}
                    compact
                    onRunAction={runAction}
                  />
                ) : null}

                {detail &&
                (awaitingParentOversight || (run.parentReviewFocus?.length ?? 0) > 0) ? (
                  <ParentOversightPanel
                    key={`tab-oversight-${threadId ?? ""}:${run.id}`}
                    detail={detail}
                    busy={busy}
                    compact
                    onRunAction={runAction}
                  />
                ) : null}

                {detail && (pendingClarifications.length > 0 || awaitingPlanApproval) ? (
                  <PlanAndClarificationPanel
                    key={`tab-pac-${threadId ?? ""}:${run.id}`}
                    detail={detail}
                    busy={busy}
                    onRunAction={runAction}
                  />
                ) : null}

                {/* Quick controls */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {run.activeThreadId && run.activeThreadId !== threadId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (run.activeThreadId) {
                          navigate.toThread(run.activeThreadId);
                        }
                      }}
                    >
                      <Icon name="ExternalLink" />
                      打开活跃线程
                    </Button>
                  ) : null}
                  {run.status === "paused" || run.status === "blocked" ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy !== null || blockMutationsForApproval}
                      onClick={() =>
                        void runAction("resume", () =>
                          rpc.call("resumeRun", { runId: run.id }),
                        )
                      }
                      className="flex-1"
                    >
                      恢复推进
                    </Button>
                  ) : run.status !== "completed" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction("pause", () =>
                          rpc.call("pauseRun", { runId: run.id }),
                        )
                      }
                      className="flex-1"
                    >
                      暂停
                    </Button>
                  ) : null}

                  {run.status !== "completed" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction("gate", () =>
                          rpc.call("runGatesNow", {
                            runId: run.id,
                            kind: "fast",
                          }),
                        )
                      }
                      className="flex-1"
                    >
                      {busy === "gate" ? "门禁运行中..." : "跑 Fast 门禁"}
                    </Button>
                  ) : null}

                  {run.status !== "completed" && isAgentStage ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy !== null || blockMutationsForApproval}
                      onClick={() =>
                        void runAction("switch-model", () =>
                          rpc.call("switchNextModel", { runId: run.id }),
                        )
                      }
                      className="w-full"
                    >
                      <Icon name="RotateCcw" />
                      {busy === "switch-model"
                        ? "切换候选模型中..."
                        : "手动切下一个候选模型"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {/* Compact tabs for thread right pane */}
              <Tabs defaultValue="findings" className="space-y-2.5">
                <HorizontalFadeStrip>
                  <TabsList className="inline-flex w-max min-w-full justify-start">
                    <TabsTrigger value="findings" className="shrink-0">
                      缺陷 ({openFindings.length})
                    </TabsTrigger>
                    <TabsTrigger value="models" className="shrink-0">
                      热调模型
                    </TabsTrigger>
                    <TabsTrigger value="amendments" className="shrink-0">
                      修订 ({pendingAmendments.length})
                    </TabsTrigger>
                  </TabsList>
                </HorizontalFadeStrip>

                <TabsContent value="findings" className="space-y-2">
                  {openFindings.length === 0 ? (
                    <EmptyStatePanel className="py-4">
                      当前无未关闭缺陷。
                    </EmptyStatePanel>
                  ) : (
                    openFindings.map((f) => (
                      <div
                        key={f.id}
                        className="space-y-1.5 rounded-lg border border-border bg-card p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <SeverityBadge severity={f.severity} />
                            <FindingStatusBadge status={f.status} />
                            <FindingDisputeBadge disputeStatus={f.disputeStatus} />
                            <span className="truncate text-sm font-medium">
                              {f.title}
                            </span>
                          </div>
                          <Pill variant="outline" size="sm">
                            {f.dimension}
                          </Pill>
                        </div>
                        {f.file ? (
                          <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                            {f.file}
                            {f.line ? `:${f.line}` : ""}
                          </div>
                        ) : null}
                        <p className="sh-wrap-safe text-xs text-muted-foreground">
                          {f.detail}
                        </p>
                      </div>
                    ))
                  )}
                </TabsContent>

                <TabsContent value="models">
                  <ModelCascadeEditor
                    cascades={detail.effectiveCascades}
                    modelHealth={detail.modelHealth}
                    projectKey={detail.project.projectKey}
                    projectOverrides={detail.project.cascadeOverrides}
                    hostId={run.hostId}
                    compact
                    onChanged={() => {
                      refresh();
                      refreshDash();
                    }}
                  />
                </TabsContent>

                <TabsContent value="amendments" className="space-y-2">
                  {detail.amendments.length === 0 ? (
                    <EmptyStatePanel className="py-4">
                      暂无 Spec 修订提案。
                    </EmptyStatePanel>
                  ) : (
                    detail.amendments.map((a) => (
                      <div
                        key={a.id}
                        className="space-y-2 rounded-lg border border-border bg-card p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="sh-wrap-safe font-mono text-xs font-medium">
                            {a.targetFile}
                          </span>
                          <Pill variant="outline" size="sm">
                            {a.status}
                          </Pill>
                        </div>
                        <p className="sh-wrap-safe text-xs text-muted-foreground">
                          {a.reason}
                        </p>
                        <div className="text-xs text-muted-foreground">
                          {formatRelativeTime(a.createdAt)}
                        </div>
                        {a.status === "pending" ? (
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => {
                                setAmendmentNote("");
                                setAmendmentModal({
                                  amendmentId: a.id,
                                  action: "approve",
                                  targetFile: a.targetFile,
                                });
                              }}
                              className="flex-1"
                            >
                              批准修订
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() => {
                                setAmendmentNote("");
                                setAmendmentModal({
                                  amendmentId: a.id,
                                  action: "reject",
                                  targetFile: a.targetFile,
                                });
                              }}
                              className="flex-1"
                            >
                              驳回
                            </Button>
                          </div>
                        ) : a.decisionNote ? (
                          <div className="text-xs text-muted-foreground">
                            审批备注: {a.decisionNote}
                          </div>
                        ) : null}
                      </div>
                    ))
                  )}
                </TabsContent>
              </Tabs>
            </div>
          )}
        </div>

        <NewRunDialog
          open={newRunOpen}
          onOpenChange={setNewRunOpen}
          projects={mergedProjects}
          bbProjects={dash?.bbProjects ?? []}
          globalCascades={dash?.settings.cascades ?? null}
          globalEfficiency={dash?.settings.efficiency ?? null}
          p0WaiverPolicy={dash?.settings.p0WaiverPolicy ?? "human_ui_only"}
          defaultBbProjectId={data?.project?.bbProjectId ?? null}
          defaultEntryMode={dash?.settings.defaultEntryMode ?? "auto"}
          defaultTrack={dash?.settings.defaultTrack ?? "standard"}
          defaultAutoApprovePlan={dash?.settings.autoApprovePlan ?? false}
          defaultOriginThreadId={threadId ?? null}
          onSettingsChanged={() => {
            refresh();
            refreshDash();
          }}
          onOpenProjectConfig={() => setProjectConfigOpen(true)}
          onCreated={() => {
            refresh();
            refreshDash();
          }}
        />

        <ProjectConfigDrawer
          open={projectConfigOpen}
          onOpenChange={setProjectConfigOpen}
          projects={mergedProjects}
          bbProjects={dash?.bbProjects ?? []}
          modelHealth={dash?.modelHealth ?? []}
          globalSettings={dash?.settings ?? null}
          initialBbProjectId={data?.project?.bbProjectId ?? null}
          onChanged={() => {
            refresh();
            refreshDash();
          }}
        />

        {/* Amendment Decision Modal with Note */}
        <ResponsiveModal
          open={amendmentModal !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setAmendmentModal(null);
          }}
          title={
            amendmentModal?.action === "approve"
              ? "批准 Spec 修订提案"
              : "驳回 Spec 修订提案"
          }
          description={
            amendmentModal
              ? `目标文件：${amendmentModal.targetFile}。填写的审批备注将直接发送给正在等待的 Worker 线程。`
              : undefined
          }
          desktopMaxWidthClass="sm:max-w-md"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAmendmentModal(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant={
                  amendmentModal?.action === "reject" ? "destructive" : "default"
                }
                disabled={busy !== null}
                onClick={() => {
                  if (!run || !amendmentModal) return;
                  const { amendmentId, action } = amendmentModal;
                  void runAction(`${action}-${amendmentId}`, async () => {
                    if (action === "approve") {
                      await rpc.call("approveAmendment", {
                        runId: run.id,
                        amendmentId,
                        ...(amendmentNote.trim()
                          ? { note: amendmentNote.trim() }
                          : {}),
                      });
                    } else {
                      await rpc.call("rejectAmendment", {
                        runId: run.id,
                        amendmentId,
                        ...(amendmentNote.trim()
                          ? { note: amendmentNote.trim() }
                          : {}),
                      });
                    }
                    setAmendmentModal(null);
                  });
                }}
              >
                {amendmentModal?.action === "approve" ? "确认批准" : "确认驳回"}
              </Button>
            </>
          }
        >
          <div className="space-y-1.5">
            <Label>
              {amendmentModal?.action === "reject"
                ? "驳回原因 / 修改指引（建议填写）"
                : "审批备注（可选）"}
            </Label>
            <Textarea
              value={amendmentNote}
              onChange={(e) => setAmendmentNote(e.target.value)}
              placeholder={
                amendmentModal?.action === "reject"
                  ? "例如: 请保持原 OpenSpec 契约接口不变，在实现层做适配..."
                  : "例如: 同意同步更新规格中的错误码说明"
              }
              rows={3}
            />
          </div>
        </ResponsiveModal>
      </div>
    </TooltipProvider>
  );
}
