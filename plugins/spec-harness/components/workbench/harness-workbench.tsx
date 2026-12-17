import { useEffect, useMemo, useRef, useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { Progress } from "@bb-ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SETTINGS_CARD_CLASS,
  SettingsListItem,
  SettingsListRows,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { TooltipProvider } from "@bb-ui/tooltip";
import {
  useHarnessDashboard,
  useHarnessRunDetail,
  useLiveGateProgress,
  useRunWorkspacePreview,
} from "../../hooks/use-harness-data.ts";
import { getSpecHarnessClientStore } from "../../lib/client-cache.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import {
  type CheckpointRecord,
  type FindingRecord,
  type WaveRecord,
  getDisplayedTrackStages,
  resolveEffectiveEfficiency,
} from "../../lib/schemas.ts";
import { FindingArbitrationPanel } from "../shared/finding-arbitration-panel.tsx";
import { ParentOversightPanel } from "../shared/parent-oversight-panel.tsx";
import { HorizontalFadeStrip } from "../shared/horizontal-fade-strip.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import { LiveRunPipelineStrip } from "../shared/pipeline-flow-preview.tsx";
import {
  ProjectConfigDrawer,
  type ProjectConfigDrawerTab,
} from "../shared/project-config-drawer.tsx";
import { ResponsiveModal } from "../shared/responsive-modal.tsx";
import {
  DifficultyTierBadge,
  FindingDisputeBadge,
  FindingStatusBadge,
  GateResultCard,
  RATCHET_TRIGGER_LABELS,
  RUN_STAGE_LABELS,
  RunStatusBadge,
  SeverityBadge,
  TrackBadge,
  WAVE_EXECUTION_MODE_LABELS,
  WaveMergeStatusBadge,
  WaveStatusBadge,
  WaveWorkerTierBadge,
  formatDurationMs,
  formatRelativeTime,
  formatTokens,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";
import {
  PlanAndClarificationPanel,
  ReviewPanelVotesCard,
  SettledDecisionsCard,
} from "./plan-and-clarification-panel.tsx";

type WorkbenchTab = "progress" | "review" | "activity";

const SEVERITY_ORDER: Record<FindingRecord["severity"], number> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

function FindingCard({
  finding,
  busy,
  onWaive,
  onReopen,
}: {
  readonly finding: FindingRecord;
  readonly busy: string | null;
  readonly onWaive: (findingId: string) => void;
  readonly onReopen: (findingId: string) => void;
}) {
  return (
    <Card>
      <CardContent className="space-y-2.5 p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <SeverityBadge severity={finding.severity} />
              <Pill variant="outline" size="sm">
                {finding.dimension}
              </Pill>
              <FindingStatusBadge status={finding.status} />
              <FindingDisputeBadge disputeStatus={finding.disputeStatus} />
              <span className="sh-wrap-safe text-sm font-semibold">
                {finding.title}
              </span>
            </div>
            {finding.file ? (
              <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                {finding.file}
                {finding.line ? `:${finding.line}` : ""}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {finding.status === "open" ? (
              finding.disputeStatus === "disputed" ||
              finding.disputeStatus === "pending_p0_waiver" ? (
                <Pill variant="outline" size="sm">
                  请在上方仲裁面板处理
                </Pill>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onWaive(finding.id)}
                >
                  人工豁免
                </Button>
              )
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => onReopen(finding.id)}
              >
                重新打开
              </Button>
            )}
          </div>
        </div>
        <p className="sh-wrap-safe text-sm text-muted-foreground">
          {finding.detail}
        </p>
        {finding.fix ? (
          <div className="sh-wrap-safe rounded-md bg-muted/50 px-3 py-2 text-xs">
            <span className="font-medium text-foreground">建议修复：</span>
            {finding.fix}
          </div>
        ) : null}
        {finding.arbitrationNote ? (
          <div className="sh-wrap-safe rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">仲裁结论：</span>
            {finding.arbitrationNote}
          </div>
        ) : null}
        {finding.closureProof ? (
          <Alert className="sh-surface-success">
            <AlertDescription className="sh-wrap-safe text-xs">
              <span className="font-medium">关闭证据：</span>
              {finding.closureProof}
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

function extractEventThreadId(payload: Record<string, unknown>): string | null {
  for (const key of ["newThreadId", "threadId", "previousThreadId"]) {
    const val = payload[key];
    if (typeof val === "string" && val.trim().length > 0 && val !== "none") {
      return val;
    }
  }
  return null;
}

export function HarnessWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const navigate = useBbNavigate();
  const {
    data: dash,
    error: dashError,
    refresh: refreshDash,
  } = useHarnessDashboard();
  const routeRunId = subPath?.replace(/^\/+/, "").split("/")[0] || null;
  const activeRunId = routeRunId ?? dash?.runs[0]?.run.id ?? null;

  const [activeTab, setActiveTab] = useState<WorkbenchTab>("progress");
  const { data: detail, loading, error, refresh } =
    useHarnessRunDetail(activeRunId);
  const gateProgress = useLiveGateProgress(activeRunId);
  // Lazy-load git diff & OpenSpec tasks preview only when inspecting Activity tab
  const preview = useRunWorkspacePreview(activeRunId, activeTab === "activity");

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [projectConfigBbId, setProjectConfigBbId] = useState<string | null>(null);
  const [projectConfigTab, setProjectConfigTab] =
    useState<ProjectConfigDrawerTab>("gates");

  // Waive finding dialog state
  const [waiveTargetId, setWaiveTargetId] = useState<string | null>(null);
  const [waiveReason, setWaiveReason] = useState("");

  // Amendment approve / reject modal with decision note
  const [amendmentDecision, setAmendmentDecision] = useState<{
    readonly amendmentId: string;
    readonly action: "approve" | "reject";
    readonly targetFile: string;
  } | null>(null);
  const [amendmentNote, setAmendmentNote] = useState("");

  // Unified destructive / high-risk confirmation dialog
  const [confirmAction, setConfirmAction] = useState<
    | { readonly type: "rollback"; readonly checkpoint: CheckpointRecord }
    | { readonly type: "delete-run"; readonly runId: string; readonly changeId: string }
    | {
        readonly type: "cleanup-worktree";
        readonly wave: WaveRecord;
        readonly force: boolean;
      }
    | null
  >(null);

  const prevActiveRunIdRef = useRef<string | null>(activeRunId);
  // Reset per-run transient dialogs, drafts & alerts when switching activeRunId.
  useEffect(() => {
    if (prevActiveRunIdRef.current === activeRunId) return;
    prevActiveRunIdRef.current = activeRunId;
    setActionError(null);
    setActionNotice(null);
    setWaiveTargetId(null);
    setWaiveReason("");
    setAmendmentDecision(null);
    setAmendmentNote("");
    setConfirmAction(null);
  }, [activeRunId]);

  const openProjectConfig = (
    bbProjectId: string | null,
    tab: ProjectConfigDrawerTab = "gates",
  ) => {
    setProjectConfigBbId(bbProjectId);
    setProjectConfigTab(tab);
    setProjectConfigOpen(true);
  };

  const runAction = async (
    key: string,
    fn: () => Promise<unknown>,
    options?: { readonly skipDetailRefresh?: boolean },
  ): Promise<boolean> => {
    setBusy(key);
    setActionError(null);
    setActionNotice(null);
    try {
      await fn();
      if (!options?.skipDetailRefresh) {
        refresh();
      }
      refreshDash();
      if (!options?.skipDetailRefresh && activeTab === "activity") {
        preview.refresh();
      }
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const run = detail?.run ?? null;
  const effectiveEfficiency = resolveEffectiveEfficiency(
    dash?.settings.efficiency,
    detail?.project.efficiencyOverride,
    run?.optionsOverride?.efficiency,
  );
  const stages = run
    ? getDisplayedTrackStages(run, effectiveEfficiency, detail?.events)
    : [];
  const currentStageIndex = run ? Math.max(0, stages.indexOf(run.stage)) : 0;
  const progressPct =
    stages.length > 1
      ? Math.round((currentStageIndex / (stages.length - 1)) * 100)
      : 0;

  const { openFindings, resolvedFindings, openBlocking } = useMemo(() => {
    const all = detail?.findings ?? [];
    const open = all
      .filter((f) => f.status === "open")
      .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
    const resolved = all.filter((f) => f.status !== "open");
    const blocking = open.filter(
      (f) => f.severity === "P0" || f.severity === "P1",
    );
    return { openFindings: open, resolvedFindings: resolved, openBlocking: blocking };
  }, [detail?.findings]);

  const pendingAmendments = useMemo(
    () => (detail?.amendments ?? []).filter((a) => a.status === "pending"),
    [detail?.amendments],
  );
  const pendingClarifications = useMemo(
    () => (detail?.clarifications ?? []).filter((c) => c.status === "pending"),
    [detail?.clarifications],
  );
  const pendingP0Waivers = useMemo(
    () =>
      (detail?.findings ?? []).filter(
        (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
      ),
    [detail?.findings],
  );
  const pendingArbitrations = useMemo(
    () =>
      (detail?.findings ?? []).filter(
        (f) => f.status === "open" && f.disputeStatus === "disputed",
      ),
    [detail?.findings],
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

  const activeWave =
    detail && detail.waves.length > 0
      ? (detail.waves[detail.run.currentWaveIndex] ?? detail.waves[0])
      : null;
  const failedWaves = useMemo(
    () =>
      (detail?.waves ?? []).filter(
        (w) => w.status === "failed" || w.status === "rolled_back",
      ),
    [detail?.waves],
  );
  const runningWaves = useMemo(
    () => (detail?.waves ?? []).filter((w) => w.status === "running"),
    [detail?.waves],
  );

  const attentionRuns = useMemo(
    () =>
      (dash?.runs ?? []).filter(
        (item) =>
          item.run.status === "blocked" ||
          item.run.status === "waiting_approval" ||
          item.run.status === "failed" ||
          item.pendingAmendments > 0 ||
          item.pendingClarifications > 0 ||
          (item.pendingArbitrations ?? 0) > 0 ||
          (item.pendingP0Waivers ?? 0) > 0 ||
          Boolean(item.awaitingParentOversight) ||
          item.awaitingPlanApproval,
      ),
    [dash?.runs],
  );
  const otherAttentionRun = useMemo(
    () => attentionRuns.find((item) => item.run.id !== activeRunId) ?? null,
    [activeRunId, attentionRuns],
  );

  const globalWorkerCount = useMemo(
    () =>
      (dash?.settings?.cascades?.worker ?? []).filter((c) => c.enabled).length,
    [dash?.settings?.cascades?.worker],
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

  const budgetMetrics = useMemo(() => {
    if (!run || !detail?.budget) return null;
    const elapsedMs = Math.max(0, (run.completedAt ?? Date.now()) - run.startedAt);
    const maxDurationMs = (detail.budget.maxDurationMin || 120) * 60_000;
    const tokenPct = Math.min(
      100,
      Math.round((run.tokensUsed / Math.max(1, detail.budget.maxTokens || 1)) * 100),
    );
    const timePct = Math.min(
      100,
      Math.round((elapsedMs / Math.max(1, maxDurationMs)) * 100),
    );
    return { elapsedMs, tokenPct, timePct };
  }, [detail, run]);

  const handleExecuteConfirmAction = async () => {
    if (!confirmAction) return;
    if (confirmAction.type === "rollback" && run) {
      const cp = confirmAction.checkpoint;
      const ok = await runAction(`rollback-${cp.id}`, () =>
        rpc.call("rollbackWave", {
          runId: run.id,
          checkpointId: cp.id,
        }),
      );
      if (ok) setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "delete-run") {
      const targetId = confirmAction.runId;
      const ok = await runAction(
        `delete-run-${targetId}`,
        async () => {
          await rpc.call("deleteRun", { runId: targetId });
          getSpecHarnessClientStore().evictRun(targetId);
          const nextRun = (dash?.runs ?? []).find((s) => s.run.id !== targetId);
          navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, {
            subPath: nextRun?.run.id,
          });
        },
        { skipDetailRefresh: true },
      );
      if (ok) setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "cleanup-worktree" && run) {
      const { wave, force } = confirmAction;
      const ok = await runAction(`cleanup-wt-${wave.id}`, async () => {
        const res = await rpc.call("cleanupWaveWorktree", {
          runId: run.id,
          waveId: wave.id,
          force,
        });
        if (res.removed) {
          setActionNotice(
            `已清理波次 ${wave.waveKey || `w${wave.seq}`} 的隔离 Worktree。`,
          );
        } else {
          throw new Error(
            res.retainedReason ??
              "Worktree 因包含未提交/未合并变更而被安全保留。",
          );
        }
      });
      if (ok) setConfirmAction(null);
    }
  };

  const totalRuns = dash?.runs.length ?? 0;

  return (
    <TooltipProvider>
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-sm"
        data-bb-plugin="spec-harness"
      >
        {/* Mobile / Narrow-Screen Top Run Switcher (hidden on lg where sidebar is always visible) */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2 lg:hidden">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SpecHarnessMarkGlyph className="size-4 shrink-0 text-primary" />
            {totalRuns > 0 ? (
              <Select
                value={activeRunId ?? ""}
                onValueChange={(id) =>
                  navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: id })
                }
              >
                <SelectTrigger className="min-w-0 flex-1">
                  <SelectValue placeholder="切换交付 Run" />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {(dash?.runs ?? []).map((s) => (
                    <SelectItem key={s.run.id} value={s.run.id}>
                      {s.run.changeId} · {RUN_STAGE_LABELS[s.run.stage]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <span className="truncate font-semibold">Spec Harness</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="项目门禁与配置"
              onClick={() => openProjectConfig(run?.bbProjectId ?? null, "gates")}
              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            >
              <Icon name="SlidersHorizontal" />
            </Button>
            {totalRuns > 0 ? (
              <Button
                type="button"
                onClick={() => setNewRunOpen(true)}
                className="shrink-0"
              >
                <Icon name="Plus" />
                新建
              </Button>
            ) : null}
          </div>
        </div>

        {/* Mobile Global Attention Bar when another Run is blocked or waiting approval */}
        {otherAttentionRun ? (
          <div className="sh-surface-warning flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2 lg:hidden">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <Icon name="AlertTriangle" className="size-4 shrink-0" />
              <span className="truncate">
                另有 {attentionRuns.length} 条交付待处理（{otherAttentionRun.run.changeId}）
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, {
                  subPath: otherAttentionRun.run.id,
                })
              }
            >
              立即处理
            </Button>
          </div>
        ) : null}

        {/* Single Main Scroll Container */}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
          <div className="mx-auto min-w-0 max-w-5xl space-y-4">
            {loading && !detail ? (
              <DelayedLoading>
                <div className="space-y-4">
                  <Skeleton className="h-36 w-full rounded-lg" />
                  <Skeleton className="h-9 w-full max-w-sm rounded-lg" />
                  <Skeleton className="h-44 w-full rounded-lg" />
                </div>
              </DelayedLoading>
            ) : error || (!run && !detail && dashError) ? (
              <Alert variant="destructive">
                <Icon name="AlertCircle" className="size-4" />
                <AlertTitle>加载失败</AlertTitle>
                <AlertDescription className="space-y-2">
                  <div className="sh-wrap-safe">{error ?? dashError}</div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      refreshDash();
                      refresh();
                    }}
                  >
                    重试加载
                  </Button>
                </AlertDescription>
              </Alert>
            ) : !run || !detail ? (
              <EmptyStatePanel className="space-y-4 py-12">
                <SpecHarnessMarkGlyph className="mx-auto size-8 text-primary/80" />
                <div className="text-base font-semibold text-foreground">
                  Spec Harness 确定性交付硬闸门
                </div>
                <p className="mx-auto max-w-lg text-sm text-muted-foreground">
                  无需离开对话：在任意 BB 对话中输入{" "}
                  <span className="font-mono text-foreground">@Spec Harness</span>、
                  <span className="font-mono text-foreground">#</span> 或{" "}
                  <span className="font-mono text-foreground">/spec-harness</span>{" "}
                  即可直接发起；或点击下方从工作台启动。
                </p>
                {actionNotice ? (
                  <Alert className="sh-surface-success mx-auto max-w-md text-left">
                    <Icon name="Info" className="size-4" />
                    <AlertDescription>{actionNotice}</AlertDescription>
                  </Alert>
                ) : null}
                {actionError ? (
                  <Alert
                    variant="destructive"
                    className="mx-auto max-w-md text-left"
                  >
                    <Icon name="AlertCircle" className="size-4" />
                    <AlertDescription className="sh-wrap-safe">
                      {actionError}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <div className="flex flex-wrap justify-center gap-2 pt-1">
                  <Button type="button" onClick={() => setNewRunOpen(true)}>
                    <Icon name="Plus" />
                    启动首次交付
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => openProjectConfig(null, "gates")}
                  >
                    <Icon name="SlidersHorizontal" />
                    配置项目与模型
                  </Button>
                  {globalWorkerCount === 0 ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy === "seed-global"}
                      onClick={() =>
                        void runAction("seed-global", async () => {
                          const res = await rpc.call("seedRecommendedCascades", {
                            overwrite: false,
                          });
                          setActionNotice(res.summary);
                        })
                      }
                    >
                      <Icon name="Play" />
                      {busy === "seed-global"
                        ? "初始化中..."
                        : "一键初始化推荐模型池"}
                    </Button>
                  ) : null}
                </div>
              </EmptyStatePanel>
            ) : (
              <>
                {actionError ? (
                  <Alert variant="destructive">
                    <Icon name="AlertCircle" className="size-4" />
                    <AlertDescription className="sh-wrap-safe">
                      {actionError}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {actionNotice ? (
                  <Alert className="sh-surface-success">
                    <Icon name="Info" className="size-4" />
                    <AlertDescription>{actionNotice}</AlertDescription>
                  </Alert>
                ) : null}

                {/* Compact Hero Header Card */}
                <Card>
                  <CardHeader className="space-y-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h1 className="sh-wrap-safe text-base font-semibold text-foreground">
                            {run.title}
                          </h1>
                          <TrackBadge track={run.track} />
                          <RunStatusBadge status={run.status} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                          <span>{run.projectName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{run.changeId}</span>
                          {run.activeProviderId && run.activeModel ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="sh-wrap-safe font-mono">
                                {run.activeProviderId}/{run.activeModel}
                              </span>
                            </>
                          ) : null}
                          {run.commitSha ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">
                                commit {run.commitSha.slice(0, 8)}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      {/* Focused Header Controls (Single Primary CTA + Secondary + Overflow) */}
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {run.status === "paused" || run.status === "blocked" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null || blockMutationsForApproval}
                            onClick={() =>
                              void runAction("resume", () =>
                                rpc.call("resumeRun", {
                                  runId: run.id,
                                  resetPremiseStrikes: true,
                                }),
                              )
                            }
                          >
                            {busy === "resume" ? "恢复中..." : "恢复推进"}
                          </Button>
                        ) : run.status !== "completed" && !awaitingHumanAction ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("advance", () =>
                                rpc.call("advanceRun", {
                                  runId: run.id,
                                  forceDispatch: true,
                                }),
                              )
                            }
                          >
                            {busy === "advance" ? "推进中..." : "手动推进"}
                          </Button>
                        ) : null}

                        {run.activeThreadId ? (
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
                            打开线程
                          </Button>
                        ) : null}

                        {run.status !== "completed" &&
                        run.status !== "paused" &&
                        run.status !== "blocked" ? (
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
                          >
                            安全暂停
                          </Button>
                        ) : null}

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              aria-label="更多交付操作"
                              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            >
                              <Icon name="MoreHorizontal" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            data-bb-plugin="spec-harness"
                          >
                            {run.status !== "completed" && isAgentStage ? (
                              <DropdownMenuItem
                                disabled={busy !== null || blockMutationsForApproval}
                                onSelect={() =>
                                  void runAction("switch-next", () =>
                                    rpc.call("switchNextModel", {
                                      runId: run.id,
                                    }),
                                  )
                                }
                              >
                                <Icon name="RotateCcw" className="mr-2 size-4" />
                                手动切换下一个候选模型
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem
                              onSelect={() =>
                                openProjectConfig(run.bbProjectId, "models")
                              }
                            >
                              <Icon name="Settings" className="mr-2 size-4" />
                              热调项目模型池
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() =>
                                openProjectConfig(run.bbProjectId, "gates")
                              }
                            >
                              <Icon
                                name="SlidersHorizontal"
                                className="mr-2 size-4"
                              />
                              项目门禁与 Holdout 配置
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => setNewRunOpen(true)}
                            >
                              <Icon name="Plus" className="mr-2 size-4" />
                              启动新的交付 Run
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onSelect={() =>
                                setConfirmAction({
                                  type: "delete-run",
                                  runId: run.id,
                                  changeId: run.changeId,
                                })
                              }
                            >
                              <Icon name="Trash2" className="mr-2 size-4" />
                              删除此 Run 记录
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    {/* Live Host Gate Progress */}
                    {gateProgress && gateProgress.phase === "starting" ? (
                      <Alert className="sh-surface-warning">
                        <Icon name="Loading" className="size-4 animate-spin" />
                        <AlertDescription>
                          Host 正在执行 {gateProgress.kind} 门禁：
                          {gateProgress.gateName}...
                        </AlertDescription>
                      </Alert>
                    ) : null}

                    {/* Compact Inline Budget & Stage Strip (expandable for full bars) */}
                    <Collapsible defaultOpen={false}>
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="font-medium text-foreground">
                              {RUN_STAGE_LABELS[run.stage]} ({currentStageIndex + 1}/
                              {stages.length})
                            </span>
                            {budgetMetrics ? (
                              <>
                                <span className="sh-tabular">
                                  Token {formatTokens(run.tokensUsed)}/
                                  {formatTokens(detail.budget.maxTokens)}
                                </span>
                                <span className="sh-tabular">
                                  耗时 {formatDurationMs(budgetMetrics.elapsedMs)}/
                                  {detail.budget.maxDurationMin}m
                                </span>
                                <span className="sh-tabular">
                                  审查 {run.reviewRound}/
                                  {detail.budget.maxReviewRounds}
                                </span>
                              </>
                            ) : null}
                            {run.premiseStrikes > 0 ? (
                              <Pill
                                variant="secondary"
                                size="sm"
                                className="sh-badge-warning sh-tabular"
                              >
                                同前提连败 {run.premiseStrikes}/
                                {detail.budget.maxPremiseStrikes}
                              </Pill>
                            ) : null}
                            {run.effectiveConcurrency < run.maxWaveConcurrency ? (
                              <Pill
                                variant="secondary"
                                size="sm"
                                className="sh-badge-warning sh-tabular"
                              >
                                429 退避 {run.effectiveConcurrency}/
                                {run.maxWaveConcurrency}
                              </Pill>
                            ) : null}
                          </div>
                          {budgetMetrics ? (
                            <CollapsibleTrigger asChild>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="shrink-0"
                              >
                                预算详情
                              </Button>
                            </CollapsibleTrigger>
                          ) : null}
                        </div>

                        <Progress value={progressPct} />

                        <LiveRunPipelineStrip
                          detail={detail}
                          stages={stages}
                          onSelectStage={(st) => {
                            if (
                              st === "review" ||
                              st === "spec_review" ||
                              st === "remediation"
                            ) {
                              setActiveTab("review");
                            } else if (
                              st === "archive_commit" ||
                              st === "completed"
                            ) {
                              setActiveTab("activity");
                            } else {
                              setActiveTab("progress");
                            }
                          }}
                        />

                        {budgetMetrics ? (
                          <CollapsibleContent>
                            <div className="grid grid-cols-1 gap-2.5 pt-2 sm:grid-cols-3">
                              <div className="space-y-1 rounded-md border border-border bg-muted/20 p-2.5">
                                <div className="flex items-center justify-between text-xs text-muted-foreground">
                                  <span>Token 预算</span>
                                  <span className="sh-tabular">
                                    {budgetMetrics.tokenPct}%
                                  </span>
                                </div>
                                <Progress value={budgetMetrics.tokenPct} />
                              </div>
                              <div className="space-y-1 rounded-md border border-border bg-muted/20 p-2.5">
                                <div className="flex items-center justify-between text-xs text-muted-foreground">
                                  <span>累计耗时</span>
                                  <span className="sh-tabular">
                                    {budgetMetrics.timePct}%
                                  </span>
                                </div>
                                <Progress value={budgetMetrics.timePct} />
                              </div>
                              <div className="flex items-center justify-between rounded-md border border-border bg-muted/20 p-2.5 text-xs text-muted-foreground">
                                <span>
                                  阻断缺陷:{" "}
                                  <strong className="sh-tabular text-foreground">
                                    {openBlocking.length}
                                  </strong>
                                </span>
                                <span>
                                  托管线程:{" "}
                                  <strong className="sh-tabular text-foreground">
                                    {detail.threads.length}
                                  </strong>
                                </span>
                              </div>
                            </div>
                          </CollapsibleContent>
                        ) : null}
                      </div>
                    </Collapsible>
                  </CardHeader>
                </Card>

                {/* Handoff Cliff Warning & Compact Ephemeral Workflow Profile + E3 Upgrade Ratchet Strip */}
                {(run.handoffCount ?? 0) >= 5 ? (
                  <Alert className="sh-surface-warning">
                    <Icon name="AlertTriangle" className="size-4" />
                    <AlertTitle>
                      交接次数已达 {run.handoffCount} 次（接近 6-Handoff 悬崖阈值）
                    </AlertTitle>
                    <AlertDescription className="sh-wrap-safe">
                      若某切片反复失败，请优先在对话中调用{" "}
                      <code className="font-mono">wave.replan_slice</code>{" "}
                      诊断并重写切片 brief 或拆小波次，并适当对主对话执行{" "}
                      <code className="font-mono">/compact</code>，避免盲目继续重试。
                    </AlertDescription>
                  </Alert>
                ) : null}

                {run.ephemeralProfile &&
                !(
                  run.stage === "plan" &&
                  run.planStatus === "draft" &&
                  run.status === "waiting_approval"
                ) ? (
                  <Collapsible defaultOpen={run.ephemeralProfile.ratchets.length > 0}>
                    <div className="rounded-lg border border-border bg-card px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">
                            临时工作流预设
                          </span>
                          <DifficultyTierBadge
                            tier={run.ephemeralProfile.difficultyTier}
                          />
                          {run.entryMode === "auto" ? (
                            <Pill variant="outline" size="sm">
                              Auto 入口
                            </Pill>
                          ) : null}
                          {run.ephemeralProfile.floorClamps.length > 0 ? (
                            <Pill variant="outline" size="sm">
                              底线钳制 ×{run.ephemeralProfile.floorClamps.length}
                            </Pill>
                          ) : null}
                          {run.ephemeralProfile.ratchets.length > 0 ? (
                            <Pill
                              variant="secondary"
                              size="sm"
                              className="sh-badge-warning"
                            >
                              E3 风险提示 ×{run.ephemeralProfile.ratchets.length}
                            </Pill>
                          ) : null}
                        </div>
                        <CollapsibleTrigger asChild>
                          <Button type="button" size="sm" variant="ghost">
                            展开依据与风险记录
                          </Button>
                        </CollapsibleTrigger>
                      </div>
                      <CollapsibleContent className="space-y-2 pt-2.5">
                        <p className="sh-wrap-safe text-xs text-muted-foreground">
                          {run.ephemeralProfile.rationale}
                        </p>
                        {run.ephemeralProfile.difficultySignals.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {run.ephemeralProfile.difficultySignals.map((sig) => (
                              <Pill
                                key={sig}
                                variant="outline"
                                size="sm"
                                className="max-w-full truncate"
                              >
                                {sig}
                              </Pill>
                            ))}
                          </div>
                        ) : null}
                        {run.ephemeralProfile.ratchets.length > 0 ? (
                          <div className="space-y-1.5 rounded-md border border-border bg-muted/25 p-2.5 text-xs">
                            <div className="font-medium text-foreground">
                              E3 运行期风险提示（Advisory）
                            </div>
                            {run.ephemeralProfile.ratchets.map((rat) => (
                              <div
                                key={rat.id}
                                className="flex flex-wrap items-baseline justify-between gap-2 text-muted-foreground"
                              >
                                <span className="sh-wrap-safe">
                                  <strong className="text-foreground">
                                    {RATCHET_TRIGGER_LABELS[rat.trigger]}
                                  </strong>
                                  ：{rat.appliedChanges.join("；")} — {rat.reason}
                                </span>
                                <span className="shrink-0">
                                  {formatRelativeTime(rat.triggeredAt)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </CollapsibleContent>
                    </div>
                  </Collapsible>
                ) : null}

                {/* ACTION-FIRST FOCUS AREA: Surface blocking arbitration/P0/plan/clarification/amendment actions above tabs */}
                <FindingArbitrationPanel
                  key={`arb-${run.id}`}
                  detail={detail}
                  busy={busy}
                  onRunAction={async (key, fn) => {
                    await runAction(key, fn);
                  }}
                />

                <ParentOversightPanel
                  key={`oversight-${run.id}`}
                  detail={detail}
                  busy={busy}
                  onRunAction={async (key, fn) => {
                    await runAction(key, fn);
                  }}
                />

                <PlanAndClarificationPanel
                  key={`pac-${run.id}`}
                  detail={detail}
                  busy={busy}
                  onRunAction={async (key, fn) => {
                    await runAction(key, fn);
                  }}
                />

                {pendingAmendments.length > 0 ? (
                  <Card className="sh-surface-warning">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="flex items-center gap-1.5 text-sm">
                          <Icon name="AlertTriangle" className="size-4" />
                          待审批 Spec 双向修订提案 ({pendingAmendments.length})
                        </CardTitle>
                        <Pill variant="secondary" size="sm" className="sh-badge-warning">
                          需确认后继续
                        </Pill>
                      </div>
                      <CardDescription>
                        实现线程发现代码与 OpenSpec 存在冲突，审批结论会直接回传唤醒等待中的线程。
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3 pt-0">
                      {pendingAmendments.map((a) => (
                        <div
                          key={a.id}
                          className="space-y-2 rounded-md border border-border/80 bg-background/90 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="sh-wrap-safe font-mono text-xs font-semibold">
                              {a.targetFile}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {formatRelativeTime(a.createdAt)}
                            </span>
                          </div>
                          <p className="sh-wrap-safe text-xs text-muted-foreground">
                            {a.reason}
                          </p>
                          <pre className="max-h-36 max-w-full overflow-auto rounded bg-muted/60 p-2.5 font-mono text-xs leading-relaxed">
                            {a.proposedChange}
                          </pre>
                          {a.scopeAdditions && a.scopeAdditions.length > 0 ? (
                            <div className="sh-wrap-safe rounded-md border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">
                                批准后自动扩充范围 ({a.targetWaveKey ?? "当前波次"}):
                              </span>{" "}
                              <span className="font-mono">{a.scopeAdditions.join(", ")}</span>
                            </div>
                          ) : null}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => {
                                setAmendmentNote("");
                                setAmendmentDecision({
                                  amendmentId: a.id,
                                  action: "approve",
                                  targetFile: a.targetFile,
                                });
                              }}
                            >
                              批准修订并解除阻塞
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() => {
                                setAmendmentNote("");
                                setAmendmentDecision({
                                  amendmentId: a.id,
                                  action: "reject",
                                  targetFile: a.targetFile,
                                });
                              }}
                            >
                              驳回修订
                            </Button>
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                ) : null}

                {run.blockedReason &&
                !(run.status === "waiting_approval" && awaitingHumanAction) ? (
                  <Alert variant="destructive">
                    <Icon name="AlertTriangle" className="size-4" />
                    <AlertTitle>阻塞 / 熔断原因</AlertTitle>
                    <AlertDescription className="space-y-2.5">
                      <p className="sh-wrap-safe">{run.blockedReason}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy !== null || blockMutationsForApproval}
                          onClick={() =>
                            void runAction("resume", () =>
                              rpc.call("resumeRun", {
                                runId: run.id,
                                resetPremiseStrikes: true,
                              }),
                            )
                          }
                        >
                          恢复推进
                        </Button>
                        {isAgentStage ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy !== null || blockMutationsForApproval}
                            onClick={() =>
                              void runAction("switch-next", () =>
                                rpc.call("switchNextModel", { runId: run.id }),
                              )
                            }
                          >
                            <Icon name="RotateCcw" />
                            切换下一个模型
                          </Button>
                        ) : null}
                        {failedWaves.length === 1 && failedWaves[0] ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy !== null || blockMutationsForApproval}
                            onClick={() => {
                              const target = failedWaves[0];
                              if (!target) return;
                              void runAction(`retry-wave-${target.id}`, () =>
                                rpc.call("retryFailedWave", {
                                  runId: run.id,
                                  waveId: target.id,
                                }),
                              );
                            }}
                          >
                            重试失败波次 ({failedWaves[0].waveKey || `w${failedWaves[0].seq}`})
                          </Button>
                        ) : null}
                      </div>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {failedWaves.length > 0 &&
                !run.blockedReason &&
                !blockMutationsForApproval ? (
                  <Card className="sh-surface-warning">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="flex items-center gap-1.5 text-sm">
                          <Icon name="AlertTriangle" className="size-4" />
                          有 {failedWaves.length} 个失败/已回滚波次待恢复
                        </CardTitle>
                        <Pill variant="secondary" size="sm" className="sh-badge-warning">
                          一键重试
                        </Pill>
                      </div>
                      <CardDescription>
                        隔离 Worktree 与前置上下文已保留，可直接重试受影响波次。
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 pt-0">
                      {failedWaves.map((fw) => (
                        <div
                          key={fw.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-background/90 px-3 py-2"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                              <Pill variant="outline" size="sm" className="font-mono">
                                {fw.waveKey || `w${fw.seq}`}
                              </Pill>
                              <span className="sh-wrap-safe">{fw.title}</span>
                            </div>
                            {fw.summary ? (
                              <p className="sh-wrap-safe text-xs text-muted-foreground">
                                {fw.summary}
                              </p>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {fw.threadId ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  if (fw.threadId) navigate.toThread(fw.threadId);
                                }}
                              >
                                <Icon name="ExternalLink" />
                                线程
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(`retry-wave-${fw.id}`, () =>
                                  rpc.call("retryFailedWave", {
                                    runId: run.id,
                                    waveId: fw.id,
                                  }),
                                )
                              }
                            >
                              <Icon name="RotateCcw" />
                              {busy === `retry-wave-${fw.id}`
                                ? "重试中..."
                                : "重试此波次"}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                ) : null}
                {!awaitingHumanAction &&
                !run.blockedReason &&
                run.status === "waiting_agent" &&
                runningWaves.length > 1 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill variant="secondary" size="sm" className="sh-badge-info">
                        并行推进中 ×{runningWaves.length}
                      </Pill>
                      <span className="text-muted-foreground">
                        正在并发执行：
                        {runningWaves
                          .map((w) => w.waveKey || `w${w.seq}`)
                          .join(" · ")}
                      </span>
                    </div>
                  </div>
                ) : null}

                {/* Streamlined 3 Focused Tabs (Project Config moved cleanly to ProjectConfigDrawer) */}
                <Tabs
                  value={activeTab}
                  onValueChange={(v) => setActiveTab(v as WorkbenchTab)}
                  className="space-y-3"
                >
                  <HorizontalFadeStrip>
                    <TabsList className="inline-flex w-max min-w-full justify-start sm:w-fit sm:min-w-0">
                      <TabsTrigger value="progress" className="shrink-0 gap-1.5">
                        执行进度
                        <Badge
                          variant="outline"
                          className="sh-tabular px-1.5 py-0"
                        >
                          {detail.waves.filter((w) => w.status === "passed").length}/
                          {detail.waves.length}
                        </Badge>
                      </TabsTrigger>
                      <TabsTrigger value="review" className="shrink-0 gap-1.5">
                        审查与缺陷
                        {openBlocking.length > 0 ? (
                          <Badge
                            variant="secondary"
                            className="sh-badge-danger border-0 px-1.5 py-0"
                          >
                            {openBlocking.length}
                          </Badge>
                        ) : openFindings.length > 0 ? (
                          <Badge
                            variant="outline"
                            className="sh-tabular px-1.5 py-0"
                          >
                            {openFindings.length}
                          </Badge>
                        ) : null}
                      </TabsTrigger>
                      <TabsTrigger value="activity" className="shrink-0">
                        记录与回滚
                      </TabsTrigger>
                    </TabsList>
                  </HorizontalFadeStrip>

                  {/* Tab 1: Execution Progress (Wave DAG + Worktrees + Diff Guard) */}
                  <TabsContent value="progress" className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-semibold text-foreground">
                        Wave DAG 波次规划 ({detail.waves.length})
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {run.stage === "waves" &&
                        run.status === "waiting_agent" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("probe-liveness", async () => {
                                const res = await rpc.call(
                                  "probeWaveLiveness",
                                  { runId: run.id },
                                );
                                setActionNotice(
                                  res.stalledWaveIds.length > 0
                                    ? `探活完成：检查 ${res.checked} 个波次，发现 ${res.stalledWaveIds.length} 个疑似停滞。`
                                    : `探活完成：${res.checked} 个运行中波次状态正常。`,
                                );
                              })
                            }
                          >
                            <Icon name="Activity" />
                            {busy === "probe-liveness" ? "探活中..." : "探活检查"}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            openProjectConfig(run.bbProjectId, "models")
                          }
                        >
                          <Icon name="SlidersHorizontal" />
                          模型池与门禁配置
                        </Button>
                      </div>
                    </div>

                    {detail.waves.map((w) => {
                      const hasWorktreeDetails = Boolean(
                        w.worktreePath || w.branchName || w.mergedSha,
                      );
                      return (
                        <Card key={w.id}>
                          <CardContent className="space-y-2.5 p-4">
                            {/* Focused 3-Signal Header: Identity + Chinese Status + Execution Mode */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-foreground">
                                <Pill variant="outline" size="sm" className="font-mono">
                                  {w.waveKey || `w${w.seq}`}
                                </Pill>
                                <span className="sh-wrap-safe">{w.title}</span>
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                <WaveStatusBadge status={w.status} />
                                <WaveWorkerTierBadge tier={w.workerTier} />
                                {(w.replanCount ?? 0) > 0 ? (
                                  <Pill
                                    variant="secondary"
                                    size="sm"
                                    className="sh-badge-info"
                                  >
                                    重拆 ×{w.replanCount}
                                  </Pill>
                                ) : null}
                                <Pill
                                  variant="secondary"
                                  size="sm"
                                  className={
                                    w.executionMode === "parallel_slices"
                                      ? "sh-badge-info"
                                      : w.executionMode === "exclusive_singleton"
                                        ? "sh-badge-warning"
                                        : undefined
                                  }
                                >
                                  {WAVE_EXECUTION_MODE_LABELS[w.executionMode]}
                                  {w.executionMode === "parallel_slices"
                                    ? ` ×${w.maxConcurrency}`
                                    : ""}
                                </Pill>
                                {w.mergeStatus !== "none" &&
                                w.mergeStatus !== "merged" ? (
                                  <WaveMergeStatusBadge status={w.mergeStatus} />
                                ) : null}
                                {w.stalledAt ? (
                                  <Pill
                                    variant="secondary"
                                    size="sm"
                                    className="sh-badge-warning"
                                  >
                                    疑似停滞
                                  </Pill>
                                ) : null}
                              </div>
                            </div>

                            {/* Secondary Metadata Strip (Dependencies, Model, Thread Link) */}
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                                {w.dependsOn.length > 0 ? (
                                  <span>
                                    前置依赖：
                                    <span className="font-mono text-foreground">
                                      {w.dependsOn.join(", ")}
                                    </span>
                                  </span>
                                ) : null}
                                {w.activeModel ? (
                                  <span className="max-w-[240px] truncate font-mono">
                                    模型：{w.activeProviderId}/{w.activeModel}
                                  </span>
                                ) : null}
                                {w.mergedSha ? (
                                  <span className="font-mono">
                                    已合并 {w.mergedSha.slice(0, 8)}
                                  </span>
                                ) : null}
                                {w.shapeReason ? (
                                  <span className="sh-wrap-safe">
                                    分档：{w.shapeReason}
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                {w.threadId ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => {
                                      if (w.threadId) navigate.toThread(w.threadId);
                                    }}
                                  >
                                    <Icon name="ExternalLink" />
                                    打开线程
                                  </Button>
                                ) : null}
                                {w.status === "failed" ||
                                w.status === "rolled_back" ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy !== null || blockMutationsForApproval}
                                    onClick={() =>
                                      void runAction(`retry-wave-${w.id}`, () =>
                                        rpc.call("retryFailedWave", {
                                          runId: run.id,
                                          waveId: w.id,
                                        }),
                                      )
                                    }
                                  >
                                    <Icon name="RotateCcw" />
                                    {busy === `retry-wave-${w.id}`
                                      ? "重试中..."
                                      : "重试此波次"}
                                  </Button>
                                ) : null}
                              </div>
                            </div>

                            {w.allowedScope.length > 0 ? (
                              <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                                名义范围：{w.allowedScope.join(", ")}
                              </div>
                            ) : null}

                            {w.outOfScopeJustifications && w.outOfScopeJustifications.length > 0 ? (
                              <div className="space-y-1 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs">
                                <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                                  <span>
                                    跨范围架构改动申报（{w.outOfScopeJustifications.length} 项）
                                  </span>
                                  {w.scopeJudgeStatus && w.scopeJudgeStatus !== "none" ? (
                                    <Pill variant="outline" size="sm">
                                      Scope Judge:{" "}
                                      {w.scopeJudgeStatus === "running"
                                        ? "快审中"
                                        : w.scopeJudgeStatus === "approved"
                                          ? "已放行"
                                          : "已打回"}
                                    </Pill>
                                  ) : null}
                                </div>
                                <ul className="space-y-0.5 text-muted-foreground">
                                  {w.outOfScopeJustifications.map((j) => (
                                    <li key={j.file} className="sh-wrap-safe">
                                      <span className="font-mono text-foreground">{j.file}</span>{" "}
                                      ({j.category}): {j.reason}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}

                            {hasWorktreeDetails ? (
                              <Collapsible defaultOpen={w.mergeStatus === "conflict"}>
                                <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-muted-foreground">
                                      Worktree / 分支技术详情
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      {w.worktreePath && w.status !== "running" ? (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          disabled={busy !== null}
                                          onClick={() =>
                                            setConfirmAction({
                                              type: "cleanup-worktree",
                                              wave: w,
                                              force: w.status !== "passed",
                                            })
                                          }
                                        >
                                          <Icon name="Trash2" />
                                          清理 Worktree
                                        </Button>
                                      ) : null}
                                      <CollapsibleTrigger asChild>
                                        <Button type="button" size="sm" variant="ghost">
                                          详情
                                        </Button>
                                      </CollapsibleTrigger>
                                    </div>
                                  </div>
                                  <CollapsibleContent className="mt-1.5 space-y-0.5 border-t border-border/60 pt-1.5 font-mono text-muted-foreground">
                                    {w.branchName ? (
                                      <div className="sh-wrap-safe">
                                        分支：{w.branchName}
                                      </div>
                                    ) : null}
                                    {w.worktreePath ? (
                                      <div className="sh-wrap-safe">
                                        路径：{w.worktreePath}
                                      </div>
                                    ) : null}
                                  </CollapsibleContent>
                                </div>
                              </Collapsible>
                            ) : null}

                          {w.summary ? (
                            <p className="sh-wrap-safe text-xs text-muted-foreground">
                              {w.summary}
                            </p>
                          ) : null}

                          {w.diffGuard && !w.diffGuard.passed ? (
                            <Alert variant="destructive">
                              <Icon name="AlertTriangle" className="size-4" />
                              <AlertTitle>
                                Anti-Goodhart Diff Guard 拦截 (
                                {w.diffGuard.violations.length})
                              </AlertTitle>
                              <AlertDescription className="space-y-1">
                                {w.diffGuard.violations.slice(0, 5).map((v) => (
                                  <div
                                    key={`${v.ruleId}-${v.file}-${v.line ?? "x"}-${v.message}`}
                                    className="sh-wrap-safe text-xs"
                                  >
                                    [{v.ruleId}] {v.file}
                                    {v.line ? `:${v.line}` : ""} — {v.message}
                                  </div>
                                ))}
                              </AlertDescription>
                            </Alert>
                          ) : null}
                        </CardContent>
                      </Card>
                      );
                    })}
                  </TabsContent>

                  {/* Tab 2: Review Votes, Findings Ledger & Amendments History */}
                  <TabsContent value="review" className="space-y-4">
                    <ReviewPanelVotesCard
                      key={`votes-${run.id}`}
                      votes={detail.reviewVotes}
                    />

                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-foreground">
                          未关闭缺陷 ({openFindings.length})
                        </div>
                        {resolvedFindings.length > 0 ? (
                          <span className="text-xs text-muted-foreground">
                            已闭环/豁免 {resolvedFindings.length} 条
                          </span>
                        ) : null}
                      </div>

                      {openFindings.length === 0 ? (
                        <EmptyStatePanel className="py-6">
                          {detail.findings.length === 0
                            ? "尚无审查缺陷记录。独立异构盲审会将所有结构化缺陷写入此账本。"
                            : "所有缺陷均已闭环或豁免。"}
                        </EmptyStatePanel>
                      ) : (
                        openFindings.map((f) => (
                          <FindingCard
                            key={f.id}
                            finding={f}
                            busy={busy}
                            onWaive={(id) => {
                              setWaiveTargetId(id);
                              setWaiveReason("");
                            }}
                            onReopen={(id) =>
                              void runAction(`reopen-${id}`, () =>
                                rpc.call("reopenFinding", {
                                  runId: run.id,
                                  findingId: id,
                                }),
                              )
                            }
                          />
                        ))
                      )}

                      {resolvedFindings.length > 0 ? (
                        <Collapsible defaultOpen={openFindings.length === 0}>
                          <div className="flex items-center justify-between pt-1">
                            <span className="text-xs font-medium text-muted-foreground">
                              已修复 / 已豁免缺陷 ({resolvedFindings.length})
                            </span>
                            <CollapsibleTrigger asChild>
                              <Button type="button" size="sm" variant="ghost">
                                展开 / 收起
                              </Button>
                            </CollapsibleTrigger>
                          </div>
                          <CollapsibleContent className="space-y-2 pt-2">
                            {resolvedFindings.map((f) => (
                              <FindingCard
                                key={f.id}
                                finding={f}
                                busy={busy}
                                onWaive={(id) => {
                                  setWaiveTargetId(id);
                                  setWaiveReason("");
                                }}
                                onReopen={(id) =>
                                  void runAction(`reopen-${id}`, () =>
                                    rpc.call("reopenFinding", {
                                      runId: run.id,
                                      findingId: id,
                                    }),
                                  )
                                }
                              />
                            ))}
                          </CollapsibleContent>
                        </Collapsible>
                      ) : null}
                    </div>

                    {/* Spec Amendments Ledger */}
                    {detail.amendments.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-sm font-semibold text-foreground">
                          Spec 双向修订记录 ({detail.amendments.length})
                        </div>
                        <div className={SETTINGS_CARD_CLASS}>
                          <SettingsListRows label="Spec 修订历史">
                            {detail.amendments.map((a) => (
                              <SettingsListItem
                                key={a.id}
                                title={
                                  <span className="sh-wrap-safe font-mono">
                                    {a.targetFile}
                                  </span>
                                }
                                badge={a.status}
                                meta={[formatRelativeTime(a.createdAt)]}
                                description={
                                  <div className="space-y-0.5">
                                    <div className="sh-wrap-safe">{a.reason}</div>
                                    {a.decisionNote ? (
                                      <div className="sh-wrap-safe">
                                        审批备注: {a.decisionNote}
                                      </div>
                                    ) : null}
                                  </div>
                                }
                              />
                            ))}
                          </SettingsListRows>
                        </div>
                      </div>
                    ) : null}
                  </TabsContent>

                  {/* Tab 3: Activity, Lazy Workspace Diff, Host Gates, Decisions, Threads & Rollback */}
                  <TabsContent value="activity" className="space-y-4">
                    {/* Lazy-Loaded OpenSpec Tasks & Live Git Diff Preview */}
                    <Collapsible defaultOpen={false}>
                      <Card>
                        <CardHeader className="pb-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <CardTitle className="text-sm">
                                OpenSpec 任务进度 & 实时工作区 Diff
                              </CardTitle>
                              <CardDescription className="flex flex-wrap items-center gap-2">
                                {preview.data?.changeInfo ? (
                                  <span className="sh-tabular">
                                    tasks.md:{" "}
                                    {preview.data.changeInfo.tasksCompleted} /{" "}
                                    {preview.data.changeInfo.tasksTotal} 完成
                                  </span>
                                ) : (
                                  <span>Change: {run.changeId}</span>
                                )}
                                <span className="sh-tabular">
                                  改动文件:{" "}
                                  {preview.data?.changedFiles.length ?? 0}
                                </span>
                              </CardDescription>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={preview.loading || preview.refreshing}
                                onClick={() => preview.refresh()}
                              >
                                <Icon
                                  name={
                                    preview.loading || preview.refreshing
                                      ? "Loading"
                                      : "RotateCcw"
                                  }
                                  className={
                                    preview.loading || preview.refreshing
                                      ? "animate-spin"
                                      : undefined
                                  }
                                />
                                刷新
                              </Button>
                              <CollapsibleTrigger asChild>
                                <Button type="button" size="sm" variant="outline">
                                  展开 / 收起
                                </Button>
                              </CollapsibleTrigger>
                            </div>
                          </div>
                        </CardHeader>
                        <CollapsibleContent>
                          <CardContent className="space-y-3 pt-0">
                            {preview.loading && !preview.data ? (
                              <DelayedLoading>
                                <Skeleton className="h-24 w-full" />
                              </DelayedLoading>
                            ) : preview.error ? (
                              <Alert variant="destructive">
                                <Icon name="AlertCircle" className="size-4" />
                                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="sh-wrap-safe">
                                    工作区预览加载失败：{preview.error}
                                  </span>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => preview.refresh()}
                                  >
                                    重试
                                  </Button>
                                </AlertDescription>
                              </Alert>
                            ) : preview.data ? (
                              <>
                                {preview.data.changeInfo &&
                                preview.data.changeInfo.taskItems.length > 0 ? (
                                  <div className="space-y-1.5">
                                    <div className="text-xs font-medium text-muted-foreground">
                                      OpenSpec 任务清单 (
                                      {preview.data.changeInfo.tasksCompleted}/
                                      {preview.data.changeInfo.tasksTotal})
                                    </div>
                                    <ul className="space-y-1 rounded-md border border-border bg-muted/25 p-2.5 text-xs">
                                      {preview.data.changeInfo.taskItems
                                        .slice(0, 15)
                                        .map((task) => (
                                          <li
                                            key={task}
                                            className="sh-wrap-safe text-foreground"
                                          >
                                            • {task}
                                          </li>
                                        ))}
                                    </ul>
                                  </div>
                                ) : null}

                                <div className="space-y-1.5">
                                  <div className="text-xs font-medium text-muted-foreground">
                                    Git Diff 摘要（基准{" "}
                                    {run.baseSha ? run.baseSha.slice(0, 8) : "HEAD"}）
                                  </div>
                                  {preview.data.diffStat ||
                                  preview.data.statusShort ? (
                                    <pre className="max-h-48 max-w-full overflow-auto rounded-md bg-muted/60 p-2.5 font-mono text-xs leading-relaxed">
                                      {[
                                        preview.data.diffStat,
                                        preview.data.statusShort
                                          ? `\n--- git status ---\n${preview.data.statusShort}`
                                          : "",
                                      ]
                                        .filter(Boolean)
                                        .join("\n")}
                                    </pre>
                                  ) : (
                                    <div className="text-xs text-muted-foreground">
                                      当前工作区暂无未提交差异。
                                    </div>
                                  )}
                                </div>
                              </>
                            ) : (
                              <div className="text-xs text-muted-foreground">
                                暂未读取到工作区预览。
                              </div>
                            )}
                          </CardContent>
                        </CollapsibleContent>
                      </Card>
                    </Collapsible>

                    {/* Host Gates On-Demand Runner & Reports */}
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-foreground">
                          Host 独立验收门禁报告
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("run-fast", () =>
                                rpc.call("runGatesNow", {
                                  runId: run.id,
                                  kind: "fast",
                                }),
                              )
                            }
                          >
                            {busy === "run-fast" ? "运行中..." : "跑 Fast"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("run-holdout", () =>
                                rpc.call("runGatesNow", {
                                  runId: run.id,
                                  kind: "holdout",
                                }),
                              )
                            }
                          >
                            {busy === "run-holdout" ? "运行中..." : "跑 Holdout"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("run-milestone", () =>
                                rpc.call("runGatesNow", {
                                  runId: run.id,
                                  kind: "milestone",
                                }),
                              )
                            }
                          >
                            {busy === "run-milestone"
                              ? "运行中..."
                              : "跑 Milestone"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              openProjectConfig(run.bbProjectId, "gates")
                            }
                          >
                            <Icon name="SlidersHorizontal" />
                            配置门禁
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <GateResultCard
                          title="最新 Fast Gate 报告"
                          summary={activeWave?.fastGate ?? null}
                          obligation={(run.gateObligations ?? []).find((o) => o.kind === "fast") ?? null}
                        />
                        <GateResultCard
                          title="最新外置 Holdout 报告"
                          summary={run.holdoutGate}
                          obligation={(run.gateObligations ?? []).find((o) => o.kind === "holdout") ?? null}
                        />
                      </div>
                      <GateResultCard
                        title="最新 Milestone 里程碑验收报告"
                        summary={run.milestoneGate}
                        obligation={(run.gateObligations ?? []).find((o) => o.kind === "milestone") ?? null}
                      />
                      <Card className="min-w-0">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm">验收义务清单</CardTitle>
                          <CardDescription className="text-xs">
                            必选项未执行任何检查会阻断；预声明不适用必须带理由，且零项永远不记为通过。
                          </CardDescription>
                        </CardHeader>
                        <CardContent className="min-w-0 space-y-1.5 pt-0">
                          {(run.gateObligations ?? []).length === 0 ? (
                            <div className="text-xs text-muted-foreground">
                              尚未登记义务（首次执行对应门禁时自动登记并保留）。
                            </div>
                          ) : (
                            (run.gateObligations ?? []).map((obligation) => (
                              <div
                                key={obligation.kind}
                                className="flex flex-wrap items-center gap-2 text-xs"
                              >
                                <span className="font-medium text-foreground">
                                  {obligation.kind === "fast"
                                    ? "Fast Gate"
                                    : obligation.kind === "milestone"
                                      ? "Milestone"
                                      : "Holdout"}
                                </span>
                                <Pill
                                  variant="secondary"
                                  size="sm"
                                  className={
                                    obligation.required
                                      ? "sh-badge-danger"
                                      : "sh-badge-success"
                                  }
                                >
                                  {obligation.required ? "必选" : "不适用"}
                                </Pill>
                                <span className="text-muted-foreground">
                                  {obligation.reason ??
                                    (obligation.required
                                      ? "已配置检查，零项执行将阻断"
                                      : "未配置检查命令")}
                                </span>
                              </div>
                            ))
                          )}
                          {(run.checkLedger?.entries ?? []).some(
                            (entry) =>
                              entry.pending &&
                              entry.kind !== "spec_review" &&
                              entry.kind !== "plan",
                          ) ? (
                            <div className="text-xs text-muted-foreground">
                              待重跑失败项：
                              {(run.checkLedger?.entries ?? [])
                                .filter(
                                  (entry) =>
                                    entry.pending &&
                                    entry.kind !== "spec_review" &&
                                    entry.kind !== "plan",
                                )
                                .map((entry) => `${entry.label}（${entry.strikes} 次同因失败）`)
                                .join("、")}
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    </div>

                    {/* Settled Decisions Ledger */}
                    <SettledDecisionsCard
                      key={`sd-${run.id}`}
                      runId={run.id}
                      decisions={detail.settledDecisions}
                      busy={busy}
                      onRunAction={async (key, fn) => {
                        await runAction(key, fn);
                      }}
                    />

                    {/* Managed Thread Chain */}
                    {detail.threads.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-sm font-semibold text-foreground">
                          托管线程链路 ({detail.threads.length})
                        </div>
                        <div className={SETTINGS_CARD_CLASS}>
                          <SettingsListRows label="托管线程列表">
                            {detail.threads.map((th, idx) => (
                              <SettingsListItem
                                key={th.threadId}
                                title={
                                  <span className="inline-flex flex-wrap items-center gap-1.5">
                                    <Pill variant="outline" size="sm">
                                      #{idx + 1} · {RUN_STAGE_LABELS[th.stage]}
                                    </Pill>
                                    <span className="sh-wrap-safe">
                                      {th.providerId} / {th.model}
                                    </span>
                                  </span>
                                }
                                badge={
                                  th.threadId === run.activeThreadId
                                    ? "当前活跃"
                                    : undefined
                                }
                                meta={[formatRelativeTime(th.createdAt)]}
                                control={
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => navigate.toThread(th.threadId)}
                                  >
                                    <Icon name="ExternalLink" />
                                    打开线程
                                  </Button>
                                }
                              />
                            ))}
                          </SettingsListRows>
                        </div>
                      </div>
                    ) : null}

                    {/* Pre-Wave Git Checkpoints */}
                    <div className="space-y-2">
                      <div className="text-sm font-semibold text-foreground">
                        波次前 Git 检查点 ({detail.checkpoints.length})
                      </div>
                      {detail.checkpoints.length === 0 ? (
                        <EmptyStatePanel className="py-5">
                          波次派发时将自动拍摄无损 Git 检查点，支持一键回滚。
                        </EmptyStatePanel>
                      ) : (
                        <div className={SETTINGS_CARD_CLASS}>
                          <SettingsListRows label="Git 检查点列表">
                            {detail.checkpoints.map((cp) => (
                              <SettingsListItem
                                key={cp.id}
                                title={
                                  <span className="font-mono">
                                    {cp.headSha.slice(0, 10)}
                                  </span>
                                }
                                badge={
                                  cp.restoredAt ? (
                                    <Pill
                                      variant="secondary"
                                      size="sm"
                                      className="sh-badge-warning"
                                    >
                                      已回滚
                                    </Pill>
                                  ) : undefined
                                }
                                meta={[
                                  cp.branchName ?? null,
                                  cp.stashTreeSha ? "含未提交快照" : null,
                                  formatRelativeTime(cp.createdAt),
                                ]}
                                description={
                                  <span className="font-mono">{cp.id}</span>
                                }
                                control={
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={busy !== null}
                                    onClick={() =>
                                      setConfirmAction({
                                        type: "rollback",
                                        checkpoint: cp,
                                      })
                                    }
                                  >
                                    {busy === `rollback-${cp.id}`
                                      ? "回滚中..."
                                      : "回滚到此检查点"}
                                  </Button>
                                }
                              />
                            ))}
                          </SettingsListRows>
                        </div>
                      )}
                    </div>

                    {/* Audit Events Timeline */}
                    <div className="space-y-2">
                      <div className="text-sm font-semibold text-foreground">
                        状态机与故障切换审计日志 ({detail.events.length})
                      </div>
                      <div className={SETTINGS_CARD_CLASS}>
                        <SettingsListRows label="审计事件列表">
                          {detail.events.slice(0, 25).map((evt) => {
                            const linkedThreadId = extractEventThreadId(
                              evt.payload,
                            );
                            return (
                              <SettingsListItem
                                key={evt.id}
                                title={
                                  <span className="sh-wrap-safe font-normal">
                                    {evt.message}
                                  </span>
                                }
                                badge={evt.kind}
                                meta={[formatRelativeTime(evt.createdAt)]}
                                control={
                                  linkedThreadId ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() =>
                                        navigate.toThread(linkedThreadId)
                                      }
                                    >
                                      <Icon name="ExternalLink" />
                                      线程
                                    </Button>
                                  ) : undefined
                                }
                              />
                            );
                          })}
                        </SettingsListRows>
                      </div>
                    </div>
                  </TabsContent>
                </Tabs>
              </>
            )}
          </div>
        </div>

        {/* Mobile Sticky Bottom Action Bar (thumb-friendly single-hand control with safe-area inset) */}
        {run && run.status !== "completed" ? (
          <div className="flex shrink-0 items-center gap-2 border-t border-border bg-background/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden">
            {run.activeThreadId ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="打开活跃线程"
                onClick={() => {
                  if (run.activeThreadId) navigate.toThread(run.activeThreadId);
                }}
              >
                <Icon name="ExternalLink" />
              </Button>
            ) : null}
            {run.status === "paused" || run.status === "blocked" ? (
              <Button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("resume", () =>
                    rpc.call("resumeRun", {
                      runId: run.id,
                      resetPremiseStrikes: true,
                    }),
                  )
                }
                className="flex-1"
              >
                {busy === "resume" ? "恢复中..." : "恢复推进"}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction("advance", () =>
                      rpc.call("advanceRun", {
                        runId: run.id,
                        forceDispatch: true,
                      }),
                    )
                  }
                  className="flex-1"
                >
                  {busy === "advance" ? "推进中..." : "推进阶段"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction("pause", () =>
                      rpc.call("pauseRun", { runId: run.id }),
                    )
                  }
                >
                  暂停
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={() =>
                void runAction("run-fast", () =>
                  rpc.call("runGatesNow", { runId: run.id, kind: "fast" }),
                )
              }
            >
              {busy === "run-fast" ? "门禁中..." : "跑门禁"}
            </Button>
          </div>
        ) : null}

        {/* New Run Dialog */}
        <NewRunDialog
          open={newRunOpen}
          onOpenChange={setNewRunOpen}
          projects={dash?.projects ?? []}
          bbProjects={dash?.bbProjects ?? []}
          globalCascades={dash?.settings.cascades ?? null}
          globalEfficiency={dash?.settings.efficiency ?? null}
          p0WaiverPolicy={dash?.settings.p0WaiverPolicy ?? "human_ui_only"}
          defaultEntryMode={dash?.settings.defaultEntryMode ?? "auto"}
          defaultTrack={dash?.settings.defaultTrack ?? "standard"}
          defaultAutoApprovePlan={dash?.settings.autoApprovePlan ?? false}
          onSettingsChanged={() => {
            refreshDash();
            refresh();
          }}
          onOpenProjectConfig={(bbId) => openProjectConfig(bbId, "gates")}
          onCreated={(runId) => {
            refreshDash();
            navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: runId });
          }}
        />

        {/* Standalone Project Config Drawer (Models, Gates, Holdouts, Skills, Basics) */}
        <ProjectConfigDrawer
          open={projectConfigOpen}
          onOpenChange={setProjectConfigOpen}
          projects={dash?.projects ?? []}
          bbProjects={dash?.bbProjects ?? []}
          modelHealth={dash?.modelHealth ?? []}
          globalSettings={dash?.settings ?? null}
          initialBbProjectId={projectConfigBbId}
          initialTab={projectConfigTab}
          onChanged={() => {
            refreshDash();
            refresh();
          }}
        />

        {/* Unified Confirm Delete / Rollback Dialog */}
        <ConfirmDeleteDialog
          open={confirmAction !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen && busy === null) setConfirmAction(null);
          }}
        >
          <ConfirmDeleteDialogContent
            title={
              confirmAction?.type === "rollback"
                ? "确认回滚工作区到检查点"
                : confirmAction?.type === "delete-run"
                  ? "删除交付 Run 记录"
                  : "清理隔离切片 Worktree"
            }
            description={
              <div className="space-y-2">
                <div>
                  {confirmAction?.type === "rollback"
                    ? `将把工作区重置回 ${confirmAction.checkpoint.headSha.slice(0, 10)} 并清理该波次新增的未跟踪文件（波次前原有未跟踪文件会安全保留），Run 将暂停在波次起点。确认继续？`
                    : confirmAction?.type === "delete-run"
                      ? `确认从 Spec Harness 删除“${confirmAction.changeId}”的运行记录、缺陷账本与审计日志？将同时停止仍在运行中的托管线程，并清理已合并/干净的隔离 Worktree（含未合并改动的 Worktree 将安全保留在磁盘上）；目标代码仓库和 BB 历史对话不会被删除。`
                      : confirmAction?.type === "cleanup-worktree"
                        ? confirmAction.force
                          ? `波次 ${confirmAction.wave.waveKey || `w${confirmAction.wave.seq}`} 尚未合并通过。强制清理将删除其隔离 Worktree (${confirmAction.wave.worktreePath ?? ""}) 及其未合并修改，不可恢复。确认继续？`
                          : `确认移除已合并波次 ${confirmAction.wave.waveKey || `w${confirmAction.wave.seq}`} 的隔离 Worktree？`
                        : ""}
                </div>
                {actionError ? (
                  <div className="sh-wrap-safe rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                    {actionError}
                  </div>
                ) : null}
              </div>
            }
            confirmLabel={
              busy !== null
                ? "执行中..."
                : confirmAction?.type === "rollback"
                  ? "确认回滚"
                  : confirmAction?.type === "cleanup-worktree"
                    ? confirmAction.force
                      ? "确认强制清理"
                      : "确认清理"
                    : "确认删除"
            }
            pending={busy !== null}
            onCancel={() => setConfirmAction(null)}
            onConfirm={() => void handleExecuteConfirmAction()}
          />
        </ConfirmDeleteDialog>

        {/* Amendment Decision Modal with Note */}
        <ResponsiveModal
          open={amendmentDecision !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setAmendmentDecision(null);
          }}
          title={
            amendmentDecision?.action === "approve"
              ? "批准 Spec 修订提案"
              : "驳回 Spec 修订提案"
          }
          description={
            amendmentDecision
              ? `目标文件：${amendmentDecision.targetFile}。审批备注会同步回传给等待中的 Worker 线程并记入审计日志。`
              : undefined
          }
          desktopMaxWidthClass="sm:max-w-md"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAmendmentDecision(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant={
                  amendmentDecision?.action === "reject"
                    ? "destructive"
                    : "default"
                }
                disabled={busy !== null}
                onClick={() => {
                  if (!run || !amendmentDecision) return;
                  const { amendmentId, action } = amendmentDecision;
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
                    setAmendmentDecision(null);
                  });
                }}
              >
                {amendmentDecision?.action === "approve"
                  ? "批准并解除阻塞"
                  : "确认驳回"}
              </Button>
            </>
          }
        >
          <div className="space-y-1.5">
            <Label>
              {amendmentDecision?.action === "reject"
                ? "驳回原因 / 修正要求（建议填写）"
                : "审批备注（可选）"}
            </Label>
            <Textarea
              value={amendmentNote}
              onChange={(e) => setAmendmentNote(e.target.value)}
              placeholder={
                amendmentDecision?.action === "reject"
                  ? "例如: 请保持原 OpenSpec 契约不变，在适配器层做兼容..."
                  : "例如: 同意同步放宽该边界条件说明"
              }
              rows={3}
            />
          </div>
        </ResponsiveModal>

        {/* Waive Finding Modal */}
        {(() => {
          const waiveTargetFinding = waiveTargetId
            ? (detail?.findings.find((f) => f.id === waiveTargetId) ?? null)
            : null;
          const isP0Target = Boolean(
            waiveTargetFinding &&
              (waiveTargetFinding.severity === "P0" ||
                waiveTargetFinding.maxSeverity === "P0"),
          );
          return (
            <ResponsiveModal
              open={waiveTargetId !== null}
              onOpenChange={(open) => {
                if (!open) setWaiveTargetId(null);
              }}
              title={isP0Target ? "高危确认：人工豁免 P0 缺陷" : "人工豁免缺陷"}
              description="请填写明确的豁免理由，系统将永久留存审计记录并写入「已裁决豁免清单」防止后续 Reviewer 重报。"
              desktopMaxWidthClass="sm:max-w-md"
              footer={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setWaiveTargetId(null)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    variant={isP0Target ? "destructive" : "default"}
                    disabled={!waiveReason.trim() || busy !== null}
                    onClick={() => {
                      if (!run || !waiveTargetId) return;
                      void runAction("waive", async () => {
                        await rpc.call("waiveFinding", {
                          runId: run.id,
                          findingId: waiveTargetId,
                          reason: waiveReason.trim(),
                        });
                        setWaiveTargetId(null);
                      });
                    }}
                  >
                    {isP0Target ? "确认豁免此 P0" : "确认豁免"}
                  </Button>
                </>
              }
            >
              <div className="space-y-3">
                {isP0Target ? (
                  <Alert variant="destructive">
                    <Icon name="Lock" className="size-4" />
                    <AlertTitle>P0 高危安全/稳定性缺陷</AlertTitle>
                    <AlertDescription>
                      请确认已人工核实不存在数据损坏、权限绕过或崩溃风险再放行。
                    </AlertDescription>
                  </Alert>
                ) : null}
                <Textarea
                  value={waiveReason}
                  onChange={(e) => setWaiveReason(e.target.value)}
                  placeholder="例如: 属于既定架构取舍 / 经实测为误报，理由是..."
                  rows={3}
                />
              </div>
            </ResponsiveModal>
          );
        })()}
      </div>
    </TooltipProvider>
  );
}
