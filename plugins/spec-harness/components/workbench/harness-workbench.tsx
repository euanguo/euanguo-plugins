import { useMemo, useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import {
  useHarnessDashboard,
  useHarnessRunDetail,
  useLiveGateProgress,
  useRunWorkspacePreview,
} from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import {
  type CheckpointRecord,
  type GateCommand,
  type GateRunSummary,
  type HoldoutSlot,
  TRACK_STAGES,
  type WaveRecord,
} from "../../lib/schemas.ts";
import { HorizontalFadeStrip } from "../shared/horizontal-fade-strip.tsx";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import { ProjectConfigDrawer } from "../shared/project-config-drawer.tsx";
import { ResponsiveModal } from "../shared/responsive-modal.tsx";
import {
  RUN_STAGE_LABELS,
  RunStatusBadge,
  SeverityBadge,
  TrackBadge,
  WAVE_EXECUTION_MODE_LABELS,
  WaveMergeStatusBadge,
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

function GateResultCard({
  title,
  summary,
}: {
  readonly title: string;
  readonly summary: GateRunSummary | null;
}) {
  if (!summary) {
    return (
      <Card className="min-w-0">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">{title}</CardTitle>
          <CardDescription>尚未执行</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const ok = summary.passed && !summary.treeTampered;
  return (
    <Card className={`min-w-0 ${ok ? "sh-surface-success" : "sh-surface-danger"}`}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm">{title}</CardTitle>
          <div className="flex flex-wrap items-center gap-1.5">
            {summary.treeTampered ? (
              <Pill variant="secondary" size="sm" className="sh-badge-danger">
                工作区被篡改
              </Pill>
            ) : null}
            <Pill
              variant="secondary"
              size="sm"
              className={ok ? "sh-badge-success" : "sh-badge-danger"}
            >
              {ok ? "通过" : "失败"} · {formatRelativeTime(summary.ranAt)}
            </Pill>
          </div>
        </div>
      </CardHeader>
      <CardContent className="min-w-0 space-y-2 pt-0">
        {summary.results.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            未配置检查命令（已验证工作区树完整性）。
          </div>
        ) : (
          summary.results.map((r) => (
            <Collapsible key={`${r.id}-${r.name}`} defaultOpen={!r.passed}>
              <div className="min-w-0 space-y-1.5 rounded-md border border-border/70 bg-background/85 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="sh-wrap-safe font-medium text-foreground">
                    {r.name}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="sh-tabular text-muted-foreground">
                      exit={r.exitCode} · {(r.durationMs / 1000).toFixed(1)}s
                      {r.timedOut ? " [超时]" : ""}
                    </span>
                    {r.outputTail ? (
                      <CollapsibleTrigger asChild>
                        <Button type="button" size="sm" variant="ghost">
                          输出日志
                        </Button>
                      </CollapsibleTrigger>
                    ) : null}
                  </div>
                </div>
                <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                  $ {r.command}
                </div>
                {r.outputTail ? (
                  <CollapsibleContent>
                    <pre className="mt-1.5 max-h-44 max-w-full overflow-auto rounded bg-muted/60 p-2.5 font-mono text-xs leading-relaxed">
                      {r.outputTail}
                    </pre>
                  </CollapsibleContent>
                ) : null}
              </div>
            </Collapsible>
          ))
        )}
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
  const { data: dash, refresh: refreshDash } = useHarnessDashboard();
  const routeRunId = subPath?.replace(/^\/+/, "").split("/")[0] || null;
  const activeRunId = routeRunId ?? dash?.runs[0]?.run.id ?? null;

  const { data: detail, loading, error, refresh } =
    useHarnessRunDetail(activeRunId);
  const gateProgress = useLiveGateProgress(activeRunId);
  const preview = useRunWorkspacePreview(activeRunId);

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [projectConfigBbId, setProjectConfigBbId] = useState<string | null>(null);

  // Holdout modal state
  const [holdoutOpen, setHoldoutOpen] = useState(false);
  const [holdoutName, setHoldoutName] = useState("");
  const [holdoutCmd, setHoldoutCmd] = useState('sh "$HOLDOUT_SCRIPT"');
  const [holdoutScript, setHoldoutScript] = useState("#!/usr/bin/env sh\nset -e\n");
  const [holdoutDesc, setHoldoutDesc] = useState("");

  // Project Gate modal state
  const [gateModalOpen, setGateModalOpen] = useState(false);
  const [gateKind, setGateKind] = useState<"fast" | "milestone">("fast");
  const [gateName, setGateName] = useState("");
  const [gateCommand, setGateCommand] = useState("");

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
        readonly type: "delete-gate";
        readonly kind: "fast" | "milestone";
        readonly gate: GateCommand;
      }
    | { readonly type: "delete-holdout"; readonly slot: HoldoutSlot }
    | {
        readonly type: "cleanup-worktree";
        readonly wave: WaveRecord;
        readonly force: boolean;
      }
    | null
  >(null);

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionError(null);
    setActionNotice(null);
    try {
      await fn();
      refresh();
      refreshDash();
      preview.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const run = detail?.run ?? null;
  const stages = run ? TRACK_STAGES[run.track] : [];
  const currentStageIndex = run ? Math.max(0, stages.indexOf(run.stage)) : 0;
  const progressPct =
    stages.length > 1
      ? Math.round((currentStageIndex / (stages.length - 1)) * 100)
      : 0;
  const openBlocking = (detail?.findings ?? []).filter(
    (f) => f.status === "open" && (f.severity === "P0" || f.severity === "P1"),
  );
  const pendingAmendments = (detail?.amendments ?? []).filter(
    (a) => a.status === "pending",
  );
  const activeWave =
    detail && detail.waves.length > 0
      ? (detail.waves[detail.run.currentWaveIndex] ?? detail.waves[0])
      : null;

  const attentionRuns = useMemo(
    () =>
      (dash?.runs ?? []).filter(
        (item) =>
          item.run.status === "blocked" ||
          item.run.status === "waiting_approval" ||
          item.run.status === "failed" ||
          item.pendingAmendments > 0 ||
          item.pendingClarifications > 0 ||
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
      (dash?.settings.cascades.worker ?? []).filter((c) => c.enabled).length,
    [dash?.settings.cascades.worker],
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
    if (!run || !detail) return null;
    const elapsedMs = Math.max(0, (run.completedAt ?? Date.now()) - run.startedAt);
    const maxDurationMs = detail.budget.maxDurationMin * 60_000;
    const tokenPct = Math.min(
      100,
      Math.round((run.tokensUsed / Math.max(1, detail.budget.maxTokens)) * 100),
    );
    const timePct = Math.min(
      100,
      Math.round((elapsedMs / Math.max(1, maxDurationMs)) * 100),
    );
    return {
      elapsedMs,
      tokenPct,
      timePct,
    };
  }, [detail, run]);

  const handleSaveHoldout = async () => {
    if (!detail || !holdoutName.trim() || !holdoutCmd.trim()) return;
    await runAction("save-holdout", async () => {
      await rpc.call("saveHoldout", {
        projectKey: detail.project.projectKey,
        slot: {
          id: `ho_${Date.now().toString(36)}`,
          name: holdoutName.trim(),
          description: holdoutDesc.trim(),
          command: holdoutCmd.trim(),
          scriptContent: holdoutScript,
          timeoutSec: 180,
          enabled: true,
        },
      });
      setHoldoutOpen(false);
      setHoldoutName("");
      setHoldoutDesc("");
    });
  };

  const handleAddProjectGate = async () => {
    if (!detail || !gateName.trim() || !gateCommand.trim()) return;
    const nextItem: GateCommand = {
      id: `gate_${Date.now().toString(36)}`,
      name: gateName.trim(),
      command: gateCommand.trim(),
      timeoutSec: 180,
      required: true,
      enabled: true,
    };
    const nextFast =
      gateKind === "fast"
        ? [...detail.project.fastGates, nextItem]
        : detail.project.fastGates;
    const nextMilestone =
      gateKind === "milestone"
        ? [...detail.project.milestoneGates, nextItem]
        : detail.project.milestoneGates;

    await runAction("add-gate", async () => {
      await rpc.call("updateProjectConfig", {
        projectKey: detail.project.projectKey,
        fastGates: nextFast,
        milestoneGates: nextMilestone,
      });
      setGateModalOpen(false);
      setGateName("");
      setGateCommand("");
    });
  };

  const handleExecuteConfirmAction = async () => {
    if (!confirmAction) return;
    if (confirmAction.type === "rollback" && run) {
      const cp = confirmAction.checkpoint;
      await runAction(`rollback-${cp.id}`, () =>
        rpc.call("rollbackWave", {
          runId: run.id,
          checkpointId: cp.id,
        }),
      );
      setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "delete-run") {
      const targetId = confirmAction.runId;
      await runAction(`delete-run-${targetId}`, async () => {
        await rpc.call("deleteRun", { runId: targetId });
        const nextRun = (dash?.runs ?? []).find((s) => s.run.id !== targetId);
        navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, {
          subPath: nextRun?.run.id,
        });
      });
      setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "delete-gate" && detail) {
      const { kind, gate } = confirmAction;
      await runAction(`del-gate-${gate.id}`, () =>
        rpc.call("updateProjectConfig", {
          projectKey: detail.project.projectKey,
          fastGates:
            kind === "fast"
              ? detail.project.fastGates.filter((g) => g.id !== gate.id)
              : detail.project.fastGates,
          milestoneGates:
            kind === "milestone"
              ? detail.project.milestoneGates.filter((g) => g.id !== gate.id)
              : detail.project.milestoneGates,
        }),
      );
      setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "delete-holdout" && detail) {
      const { slot } = confirmAction;
      await runAction(`del-ho-${slot.id}`, () =>
        rpc.call("deleteHoldout", {
          projectKey: detail.project.projectKey,
          holdoutId: slot.id,
        }),
      );
      setConfirmAction(null);
      return;
    }
    if (confirmAction.type === "cleanup-worktree" && run) {
      const { wave, force } = confirmAction;
      await runAction(`cleanup-wt-${wave.id}`, async () => {
        const res = await rpc.call("cleanupWaveWorktree", {
          runId: run.id,
          waveId: wave.id,
          force,
        });
        if (res.removed) {
          setActionNotice(`已清理波次 ${wave.waveKey || `w${wave.seq}`} 的隔离 Worktree。`);
        } else {
          setActionError(
            res.retainedReason ??
              "Worktree 因包含未提交/未合并变更而被安全保留。",
          );
        }
      });
      setConfirmAction(null);
    }
  };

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
            {(dash?.runs.length ?? 0) > 0 ? (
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
              onClick={() => {
                setProjectConfigBbId(run?.bbProjectId ?? null);
                setProjectConfigOpen(true);
              }}
              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            >
              <Icon name="SlidersHorizontal" />
            </Button>
            <Button
              type="button"
              onClick={() => setNewRunOpen(true)}
              className="shrink-0"
            >
              <Icon name="Plus" />
              新建
            </Button>
          </div>
        </div>

        {/* Mobile Global Attention Bar when another Run is blocked or waiting approval */}
        {otherAttentionRun ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2 lg:hidden sh-surface-warning">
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
              <div className="space-y-4">
                <Skeleton className="h-44 w-full rounded-lg" />
                <Skeleton className="h-9 w-full max-w-md rounded-lg" />
                <Skeleton className="h-48 w-full rounded-lg" />
              </div>
            ) : error ? (
              <Alert variant="destructive">
                <Icon name="AlertCircle" className="size-4" />
                <AlertTitle>加载失败</AlertTitle>
                <AlertDescription className="sh-wrap-safe">{error}</AlertDescription>
              </Alert>
            ) : !run || !detail ? (
              <EmptyStatePanel className="space-y-4 py-12">
                <SpecHarnessMarkGlyph className="mx-auto size-8 text-primary/80" />
                <div className="text-base font-semibold text-foreground">
                  欢迎使用 Spec Harness 确定性交付硬闸门
                </div>
                <p className="mx-auto max-w-lg text-sm text-muted-foreground">
                  桥接 OpenSpec 规格与 BB 线程编排：三档自适应轨、每阶段有序模型池热调、同供应商无损切模 / 跨供应商 Handoff、Host 独立验收与 Anti-Goodhart Diff 守卫。
                </p>
                {actionNotice ? (
                  <Alert className="mx-auto max-w-md text-left sh-surface-success">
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
                    启动第一个硬闸门交付
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setProjectConfigBbId(null);
                      setProjectConfigOpen(true);
                    }}
                  >
                    <Icon name="SlidersHorizontal" />
                    配置项目门禁与模型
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
                        : "一键按在线模型初始化默认队列"}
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

                {/* Hero Header Card */}
                <Card>
                  <CardHeader className="space-y-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h1 className="sh-wrap-safe text-base font-semibold text-foreground">
                            {run.title}
                          </h1>
                          <TrackBadge track={run.track} />
                          <RunStatusBadge status={run.status} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>项目: {run.projectName}</span>
                          <span className="font-mono">Change: {run.changeId}</span>
                          {run.activeProviderId && run.activeModel ? (
                            <span className="sh-wrap-safe">
                              活跃模型: {run.activeProviderId}/{run.activeModel}
                            </span>
                          ) : null}
                          {run.commitSha ? (
                            <span className="font-mono">
                              本地 Commit: {run.commitSha.slice(0, 8)}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Responsive Action Controls */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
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

                        {run.status === "paused" || run.status === "blocked" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null}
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
                        ) : run.status !== "completed" ? (
                          <>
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
                          </>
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
                            {run.stage === "waves" &&
                            run.status === "waiting_agent" ? (
                              <DropdownMenuItem
                                disabled={busy !== null}
                                onSelect={() =>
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
                                <Icon name="Activity" className="mr-2 size-4" />
                                执行波次副作用探活
                              </DropdownMenuItem>
                            ) : null}
                            {run.status !== "completed" && isAgentStage ? (
                              <DropdownMenuItem
                                disabled={busy !== null}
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
                              onSelect={() => {
                                setProjectConfigBbId(run.bbProjectId);
                                setProjectConfigOpen(true);
                              }}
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

                    {/* Blocked / Attention Alert */}
                    {run.blockedReason ? (
                      <Alert variant="destructive">
                        <Icon name="AlertTriangle" className="size-4" />
                        <AlertTitle>阻塞 / 熔断原因</AlertTitle>
                        <AlertDescription className="sh-wrap-safe">
                          {run.blockedReason}
                        </AlertDescription>
                      </Alert>
                    ) : null}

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

                    {/* Live Budget & Circuit Breaker Strip */}
                    {budgetMetrics ? (
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                        <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                          <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>Token 预算</span>
                            <span className="sh-tabular">
                              {budgetMetrics.tokenPct}%
                            </span>
                          </div>
                          <div className="sh-tabular text-sm font-semibold text-foreground">
                            {formatTokens(run.tokensUsed)}{" "}
                            <span className="text-xs font-normal text-muted-foreground">
                              / {formatTokens(detail.budget.maxTokens)}
                            </span>
                          </div>
                          <Progress value={budgetMetrics.tokenPct} className="h-1" />
                        </div>

                        <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                          <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span>累计耗时</span>
                            <span className="sh-tabular">
                              {budgetMetrics.timePct}%
                            </span>
                          </div>
                          <div className="sh-tabular text-sm font-semibold text-foreground">
                            {formatDurationMs(budgetMetrics.elapsedMs)}{" "}
                            <span className="text-xs font-normal text-muted-foreground">
                              / {detail.budget.maxDurationMin}m
                            </span>
                          </div>
                          <Progress value={budgetMetrics.timePct} className="h-1" />
                        </div>

                        <div className="space-y-1 rounded-md border border-border bg-muted/20 p-2.5">
                          <div className="text-xs text-muted-foreground">
                            审查修复轮次
                          </div>
                          <div className="sh-tabular text-sm font-semibold text-foreground">
                            {run.reviewRound}{" "}
                            <span className="text-xs font-normal text-muted-foreground">
                              / {detail.budget.maxReviewRounds} 轮
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            未关闭阻断: {openBlocking.length}
                          </div>
                        </div>

                        <div
                          className={`space-y-1 rounded-md border p-2.5 ${
                            run.premiseStrikes > 0
                              ? "sh-surface-warning"
                              : "border-border bg-muted/20"
                          }`}
                        >
                          <div className="text-xs text-muted-foreground">
                            2-Strike 同前提熔断
                          </div>
                          <div className="sh-tabular text-sm font-semibold text-foreground">
                            {run.premiseStrikes}{" "}
                            <span className="text-xs font-normal text-muted-foreground">
                              / {detail.budget.maxPremiseStrikes} 次
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            托管线程: {detail.threads.length}
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {/* Stage Stepper with native OverflowFade */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>阶段进度 · {RUN_STAGE_LABELS[run.stage]}</span>
                        <span className="sh-tabular">
                          {currentStageIndex + 1} / {stages.length} ({progressPct}%)
                        </span>
                      </div>
                      <Progress value={progressPct} className="h-1.5" />
                      <HorizontalFadeStrip tone="surface-raised">
                        <div className="flex w-max items-center gap-1.5 pt-0.5">
                          {stages.map((st, idx) => {
                            const isDone =
                              idx < currentStageIndex ||
                              run.stage === "completed";
                            const isCurrent =
                              idx === currentStageIndex &&
                              run.stage !== "completed";
                            return (
                              <Pill
                                key={st}
                                size="default"
                                variant={
                                  isCurrent
                                    ? "emphasis"
                                    : isDone
                                      ? "secondary"
                                      : "outline"
                                }
                                className={
                                  isDone && !isCurrent
                                    ? "sh-badge-success shrink-0"
                                    : "shrink-0"
                                }
                              >
                                {idx + 1}. {RUN_STAGE_LABELS[st]}
                              </Pill>
                            );
                          })}
                        </div>
                      </HorizontalFadeStrip>
                    </div>
                  </CardHeader>
                </Card>

                {/* M1 Action Surfaces: Clarification Gate & Wave DAG Plan Approval */}
                <PlanAndClarificationPanel
                  detail={detail}
                  busy={busy}
                  onRunAction={runAction}
                />

                {/* Main Tabs with native OverflowFade */}
                <Tabs defaultValue="pipeline" className="space-y-3">
                  <HorizontalFadeStrip>
                    <TabsList className="inline-flex w-max min-w-full justify-start sm:w-fit sm:min-w-0">
                      <TabsTrigger value="pipeline" className="shrink-0">
                        流水线与检查点
                      </TabsTrigger>
                      <TabsTrigger value="findings" className="shrink-0 gap-1.5">
                        缺陷账本
                        {openBlocking.length > 0 ? (
                          <Badge
                            variant="secondary"
                            className="sh-badge-danger border-0 px-1.5 py-0"
                          >
                            {openBlocking.length}
                          </Badge>
                        ) : null}
                      </TabsTrigger>
                      <TabsTrigger value="models" className="shrink-0">
                        模型池热调
                      </TabsTrigger>
                      <TabsTrigger value="gates" className="shrink-0">
                        门禁与 Holdout
                      </TabsTrigger>
                      <TabsTrigger value="amendments" className="shrink-0 gap-1.5">
                        规格修订
                        {pendingAmendments.length > 0 ? (
                          <Badge
                            variant="secondary"
                            className="sh-badge-warning border-0 px-1.5 py-0"
                          >
                            {pendingAmendments.length}
                          </Badge>
                        ) : null}
                      </TabsTrigger>
                    </TabsList>
                  </HorizontalFadeStrip>

                  {/* Tab 1: Pipeline, Workspace Preview, Waves, Threads, Checkpoints & Audit Log */}
                  <TabsContent value="pipeline" className="space-y-4">
                    {/* Embedded OpenSpec Tasks & Live Git Diff Preview */}
                    <Collapsible defaultOpen={false}>
                      <Card>
                        <CardHeader className="pb-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <CardTitle className="text-sm">
                                OpenSpec 任务进度 & 实时工作区 Diff 速览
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
                                disabled={preview.loading}
                                onClick={() => preview.refresh()}
                              >
                                <Icon
                                  name={preview.loading ? "Loading" : "RotateCcw"}
                                  className={
                                    preview.loading ? "animate-spin" : undefined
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
                              <Skeleton className="h-24 w-full" />
                            ) : preview.data ? (
                              <>
                                {preview.data.changeInfo &&
                                preview.data.changeInfo.taskItems.length > 0 ? (
                                  <div className="space-y-1.5">
                                    <div className="text-xs font-medium text-muted-foreground">
                                      OpenSpec 任务清单 ({preview.data.changeInfo.tasksCompleted}/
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

                    {/* Parallel Blind Review Panel Votes */}
                    <ReviewPanelVotesCard votes={detail.reviewVotes} />

                    {/* Settled Decisions Ledger */}
                    <SettledDecisionsCard
                      runId={run.id}
                      decisions={detail.settledDecisions}
                      busy={busy}
                      onRunAction={runAction}
                    />

                    {/* Waves */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="text-sm font-semibold text-foreground">
                            Wave DAG 波次规划 ({detail.waves.length})
                          </div>
                          {run.effectiveConcurrency < run.maxWaveConcurrency ? (
                            <Pill
                              variant="secondary"
                              size="sm"
                              className="sh-badge-warning sh-tabular"
                            >
                              429 并发退避: {run.effectiveConcurrency} /{" "}
                              {run.maxWaveConcurrency}
                            </Pill>
                          ) : null}
                        </div>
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
                      </div>
                      {detail.waves.map((w) => (
                        <Card key={w.id}>
                          <CardContent className="space-y-2.5 p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-foreground">
                                <Pill variant="outline" size="sm" className="font-mono">
                                  {w.waveKey || `w${w.seq}`}
                                </Pill>
                                <span className="sh-wrap-safe">
                                  Wave #{w.seq}: {w.title}
                                </span>
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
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
                                <WaveMergeStatusBadge status={w.mergeStatus} />
                                {w.stalledAt ? (
                                  <Pill
                                    variant="secondary"
                                    size="sm"
                                    className="sh-badge-warning"
                                  >
                                    疑似停滞
                                  </Pill>
                                ) : null}
                                {w.activeModel ? (
                                  <Pill
                                    variant="outline"
                                    size="sm"
                                    className="max-w-[200px] truncate font-mono"
                                  >
                                    {w.activeProviderId}/{w.activeModel}
                                  </Pill>
                                ) : null}
                                {w.dependsOn.length > 0 ? (
                                  <Pill variant="outline" size="sm" className="font-mono">
                                    依赖: {w.dependsOn.join(", ")}
                                  </Pill>
                                ) : null}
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
                                    查看线程
                                  </Button>
                                ) : null}
                                <Pill variant="outline" size="sm" className="uppercase">
                                  {w.status}
                                </Pill>
                              </div>
                            </div>
                            {w.allowedScope.length > 0 ? (
                              <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                                Scope: {w.allowedScope.join(", ")}
                              </div>
                            ) : null}
                            {w.worktreePath || w.branchName || w.mergedSha ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-2 text-xs">
                                <div className="min-w-0 space-y-0.5 font-mono text-muted-foreground">
                                  {w.branchName ? (
                                    <div className="sh-wrap-safe">
                                      分支: {w.branchName}
                                      {w.mergedSha
                                        ? ` · 已合并 ${w.mergedSha.slice(0, 8)}`
                                        : ""}
                                    </div>
                                  ) : null}
                                  {w.worktreePath ? (
                                    <div className="sh-wrap-safe">
                                      Worktree: {w.worktreePath}
                                    </div>
                                  ) : null}
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                  {w.status === "failed" ||
                                  w.status === "rolled_back" ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={busy !== null}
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
                                  {w.worktreePath && w.status !== "running" ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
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
                                </div>
                              </div>
                            ) : w.status === "failed" ||
                              w.status === "rolled_back" ? (
                              <div className="flex justify-end">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busy !== null}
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
                              </div>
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
                      ))}
                    </div>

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

                  {/* Tab 2: Fail-Closed Multi-Finding Ledger */}
                  <TabsContent value="findings" className="space-y-2.5">
                    {detail.findings.length === 0 ? (
                      <EmptyStatePanel className="py-8">
                        尚无审查缺陷记录。独立异构盲审会将所有 P0/P1/P2 结构化缺陷写入此账本。
                      </EmptyStatePanel>
                    ) : (
                      detail.findings.map((f) => (
                        <Card key={f.id}>
                          <CardContent className="space-y-2.5 p-4">
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <SeverityBadge severity={f.severity} />
                                  <Pill variant="outline" size="sm">
                                    {f.dimension}
                                  </Pill>
                                  <Pill
                                    variant="secondary"
                                    size="sm"
                                    className={
                                      f.status === "open"
                                        ? "sh-badge-danger"
                                        : f.status === "fixed"
                                          ? "sh-badge-success"
                                          : undefined
                                    }
                                  >
                                    {f.status}
                                  </Pill>
                                  <span className="sh-wrap-safe text-sm font-semibold">
                                    {f.title}
                                  </span>
                                </div>
                                {f.file ? (
                                  <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                                    {f.file}
                                    {f.line ? `:${f.line}` : ""}
                                  </div>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {f.status === "open" ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setWaiveTargetId(f.id);
                                      setWaiveReason("");
                                    }}
                                  >
                                    人工豁免
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy !== null}
                                    onClick={() =>
                                      void runAction(`reopen-${f.id}`, () =>
                                        rpc.call("reopenFinding", {
                                          runId: run.id,
                                          findingId: f.id,
                                        }),
                                      )
                                    }
                                  >
                                    重开
                                  </Button>
                                )}
                              </div>
                            </div>
                            <p className="sh-wrap-safe text-sm text-muted-foreground">
                              {f.detail}
                            </p>
                            {f.fix ? (
                              <div className="sh-wrap-safe rounded-md bg-muted/50 px-3 py-2 text-xs">
                                <span className="font-medium text-foreground">
                                  建议修复：
                                </span>
                                {f.fix}
                              </div>
                            ) : null}
                            {f.closureProof ? (
                              <Alert className="sh-surface-success">
                                <AlertDescription className="sh-wrap-safe text-xs">
                                  <span className="font-medium">关闭证据：</span>
                                  {f.closureProof}
                                </AlertDescription>
                              </Alert>
                            ) : null}
                          </CardContent>
                        </Card>
                      ))
                    )}
                  </TabsContent>

                  {/* Tab 3: Hot-Reorderable Per-Stage Model Cascades */}
                  <TabsContent value="models">
                    <Card>
                      <CardHeader>
                        <CardTitle className="text-base">
                          项目实时模型池热调 ({detail.project.displayName})
                        </CardTitle>
                        <CardDescription>
                          调整顺序即刻对下一次派发与故障切换生效；盲审阶段会自动避开与主 Worker 相同的模型。
                        </CardDescription>
                      </CardHeader>
                      <CardContent>
                        <ModelCascadeEditor
                          cascades={detail.effectiveCascades}
                          modelHealth={detail.modelHealth}
                          projectKey={detail.project.projectKey}
                          projectOverrides={detail.project.cascadeOverrides}
                          hostId={run.hostId}
                          surfaceTone="surface-raised"
                          onChanged={() => {
                            refresh();
                            refreshDash();
                          }}
                        />
                      </CardContent>
                    </Card>
                  </TabsContent>

                  {/* Tab 4: Host Gates & External Holdout Slots */}
                  <TabsContent value="gates" className="space-y-4">
                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center gap-2">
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
                        {busy === "run-fast" ? "运行中..." : "立即跑 Fast 门禁"}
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
                        {busy === "run-holdout"
                          ? "运行中..."
                          : "立即跑外置 Holdout"}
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
                          : "立即跑里程碑验收"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setProjectConfigBbId(run.bbProjectId);
                          setProjectConfigOpen(true);
                        }}
                      >
                        <Icon name="SlidersHorizontal" />
                        自动探测推荐命令
                      </Button>
                    </div>

                    {/* Configured Fast / Milestone Gates */}
                    <Card>
                      <CardHeader>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-1">
                            <CardTitle className="text-base">
                              项目级 Host 验收命令（外置配置，不侵入仓库）
                            </CardTitle>
                            <CardDescription>
                              Fast 门禁每波次运行；Milestone 门禁在审查收敛后统一执行。
                            </CardDescription>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setGateModalOpen(true)}
                          >
                            <Icon name="Plus" />
                            添加检查命令
                          </Button>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        {(["fast", "milestone"] as const).map((kind) => {
                          const list =
                            kind === "fast"
                              ? detail.project.fastGates
                              : detail.project.milestoneGates;
                          return (
                            <div key={kind} className="space-y-2">
                              <div className="text-xs font-medium text-muted-foreground">
                                {kind === "fast"
                                  ? "Fast 门禁命令"
                                  : "Milestone 里程碑命令"}{" "}
                                ({list.length})
                              </div>
                              {list.length === 0 ? (
                                <div className="text-xs text-muted-foreground">
                                  尚未配置，可点击右上角手动添加或使用“自动探测推荐命令”。
                                </div>
                              ) : (
                                <div className="rounded-lg border border-border px-3.5 py-1">
                                  <SettingsListRows label={`${kind} 门禁命令`}>
                                    {list.map((g) => (
                                      <SettingsListItem
                                        key={g.id}
                                        title={g.name}
                                        description={
                                          <span className="sh-wrap-safe font-mono">
                                            $ {g.command}
                                          </span>
                                        }
                                        control={
                                          <Tooltip>
                                            <TooltipTrigger asChild>
                                              <Button
                                                type="button"
                                                size="icon"
                                                variant="ghost"
                                                aria-label={`删除 ${g.name}`}
                                                disabled={busy !== null}
                                                onClick={() =>
                                                  setConfirmAction({
                                                    type: "delete-gate",
                                                    kind,
                                                    gate: g,
                                                  })
                                                }
                                                className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                                              >
                                                <Icon name="Trash2" />
                                              </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>删除检查命令</TooltipContent>
                                          </Tooltip>
                                        }
                                      />
                                    ))}
                                  </SettingsListRows>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </CardContent>
                    </Card>

                    {/* External Holdout Slots */}
                    <Card>
                      <CardHeader>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-1">
                            <CardTitle className="text-base">
                              外置 Holdout 验收场景槽 ({detail.holdouts.length})
                            </CardTitle>
                            <CardDescription>
                              存放于插件私有 Host 目录，目标仓库与 Worker 均不可见，彻底杜绝面向测试硬编码作弊。
                            </CardDescription>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setHoldoutOpen(true)}
                          >
                            <Icon name="Plus" />
                            新增 Holdout 槽
                          </Button>
                        </div>
                      </CardHeader>
                      <CardContent>
                        {detail.holdouts.length === 0 ? (
                          <EmptyStatePanel className="py-5">
                            尚未配置外置 Holdout 脚本（Strict 轨会自动执行所有启用的 Holdout 槽）。
                          </EmptyStatePanel>
                        ) : (
                          <div className="rounded-lg border border-border px-3.5 py-1">
                            <SettingsListRows label="外置 Holdout 槽">
                              {detail.holdouts.map((slot) => (
                                <SettingsListItem
                                  key={slot.id}
                                  title={slot.name}
                                  description={
                                    <div className="space-y-0.5">
                                      {slot.description ? (
                                        <div className="sh-wrap-safe">
                                          {slot.description}
                                        </div>
                                      ) : null}
                                      <div className="sh-wrap-safe font-mono">
                                        $ {slot.command}
                                      </div>
                                    </div>
                                  }
                                  control={
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          type="button"
                                          size="icon"
                                          variant="ghost"
                                          aria-label={`删除 ${slot.name}`}
                                          disabled={busy !== null}
                                          onClick={() =>
                                            setConfirmAction({
                                              type: "delete-holdout",
                                              slot,
                                            })
                                          }
                                          className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                                        >
                                          <Icon name="Trash2" />
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent>删除 Holdout 槽</TooltipContent>
                                    </Tooltip>
                                  }
                                />
                              ))}
                            </SettingsListRows>
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    {/* Latest Gate Reports */}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <GateResultCard
                        title="最新 Fast Gate 报告"
                        summary={activeWave?.fastGate ?? null}
                      />
                      <GateResultCard
                        title="最新外置 Holdout 报告"
                        summary={run.holdoutGate}
                      />
                    </div>
                    <GateResultCard
                      title="最新 Milestone 里程碑验收报告"
                      summary={run.milestoneGate}
                    />
                  </TabsContent>

                  {/* Tab 5: Controlled Spec Bidirectional Amendments */}
                  <TabsContent value="amendments" className="space-y-2.5">
                    {detail.amendments.length === 0 ? (
                      <EmptyStatePanel className="py-8">
                        暂无 Spec 双向修订提案。当 Worker 发现现实代码与 OpenSpec 存在冲突时，会通过 `spec_harness_propose_amendment` 提交审批。
                      </EmptyStatePanel>
                    ) : (
                      detail.amendments.map((a) => (
                        <Card key={a.id} className="min-w-0">
                          <CardContent className="min-w-0 space-y-2.5 p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="sh-wrap-safe font-mono text-sm font-semibold">
                                {a.targetFile}
                              </span>
                              <Pill
                                variant="secondary"
                                size="sm"
                                className={
                                  a.status === "pending"
                                    ? "sh-badge-warning"
                                    : a.status === "approved"
                                      ? "sh-badge-success"
                                      : "sh-badge-danger"
                                }
                              >
                                {a.status}
                              </Pill>
                            </div>
                            <div className="sh-wrap-safe text-sm text-muted-foreground">
                              <span className="font-medium text-foreground">
                                原因：
                              </span>
                              {a.reason}
                            </div>
                            <pre className="max-h-48 max-w-full overflow-auto rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed">
                              {a.proposedChange}
                            </pre>
                            {a.impact ? (
                              <div className="sh-wrap-safe text-xs text-muted-foreground">
                                影响范围: {a.impact}
                              </div>
                            ) : null}
                            {a.status === "pending" ? (
                              <div className="flex flex-wrap gap-2 pt-1">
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
                                  className="flex-1 sm:flex-none"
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
                                  className="flex-1 sm:flex-none"
                                >
                                  驳回修订
                                </Button>
                              </div>
                            ) : a.decisionNote ? (
                              <div className="text-xs text-muted-foreground">
                                审批备注: {a.decisionNote}
                              </div>
                            ) : null}
                          </CardContent>
                        </Card>
                      ))
                    )}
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
          defaultTrack={dash?.settings.defaultTrack ?? "standard"}
          defaultAutoApprovePlan={dash?.settings.autoApprovePlan ?? false}
          onSettingsChanged={() => {
            refreshDash();
            refresh();
          }}
          onOpenProjectConfig={(bbId) => {
            setProjectConfigBbId(bbId);
            setProjectConfigOpen(true);
          }}
          onCreated={(runId) => {
            refreshDash();
            navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: runId });
          }}
        />

        {/* Standalone Project Config Drawer */}
        <ProjectConfigDrawer
          open={projectConfigOpen}
          onOpenChange={setProjectConfigOpen}
          projects={dash?.projects ?? []}
          bbProjects={dash?.bbProjects ?? []}
          modelHealth={dash?.modelHealth ?? []}
          initialBbProjectId={projectConfigBbId}
          onChanged={() => {
            refreshDash();
            refresh();
          }}
        />

        {/* Unified Confirm Delete / Rollback Dialog */}
        <ConfirmDeleteDialog
          open={confirmAction !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setConfirmAction(null);
          }}
        >
          <ConfirmDeleteDialogContent
            title={
              confirmAction?.type === "rollback"
                ? "确认回滚工作区到检查点"
                : confirmAction?.type === "delete-run"
                  ? "删除交付 Run 记录"
                  : confirmAction?.type === "delete-gate"
                    ? "删除 Host 检查命令"
                    : confirmAction?.type === "cleanup-worktree"
                      ? "清理隔离切片 Worktree"
                      : "删除外置 Holdout 槽"
            }
            description={
              confirmAction?.type === "rollback"
                ? `将把工作区重置回 ${confirmAction.checkpoint.headSha.slice(0, 10)} 并清理该波次新增的未跟踪文件（波次前原有未跟踪文件会安全保留），Run 将暂停在波次起点。确认继续？`
                : confirmAction?.type === "delete-run"
                  ? `确认从 Spec Harness 删除“${confirmAction.changeId}”的运行记录、缺陷账本与审计日志？将同时停止仍在运行中的托管线程，并清理已合并/干净的隔离 Worktree（含未合并改动的 Worktree 将安全保留在磁盘上）；目标代码仓库和 BB 历史对话不会被删除。`
                  : confirmAction?.type === "delete-gate"
                    ? `确认删除检查命令“${confirmAction.gate.name}”？`
                    : confirmAction?.type === "cleanup-worktree"
                      ? confirmAction.force
                        ? `波次 ${confirmAction.wave.waveKey || `w${confirmAction.wave.seq}`} 尚未合并通过。强制清理将删除其隔离 Worktree (${confirmAction.wave.worktreePath ?? ""}) 及其未合并修改，不可恢复。确认继续？`
                        : `确认移除已合并波次 ${confirmAction.wave.waveKey || `w${confirmAction.wave.seq}`} 的隔离 Worktree？`
                      : confirmAction?.type === "delete-holdout"
                        ? `确认永久删除外置 Holdout 场景槽“${confirmAction.slot.name}”？`
                        : ""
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

        {/* Add Project Gate Modal */}
        <ResponsiveModal
          open={gateModalOpen}
          onOpenChange={setGateModalOpen}
          title="添加项目 Host 检查命令"
          description="命令仅保存在插件 SQLite 中，由 Host 独立执行并校验工作区未被篡改。"
          desktopMaxWidthClass="sm:max-w-md"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setGateModalOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={busy === "add-gate"}
                onClick={() => void handleAddProjectGate()}
              >
                保存命令
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>门禁阶段</Label>
              <Select
                value={gateKind}
                onValueChange={(v) => setGateKind(v as "fast" | "milestone")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  <SelectItem value="fast">Fast 门禁（每波次后快速运行）</SelectItem>
                  <SelectItem value="milestone">
                    Milestone 门禁（审查收敛后统一验收）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>名称</Label>
              <Input
                value={gateName}
                onChange={(e) => setGateName(e.target.value)}
                placeholder="例如: Typecheck / Unit Tests"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Shell 命令</Label>
              <Input
                value={gateCommand}
                onChange={(e) => setGateCommand(e.target.value)}
                placeholder="例如: npm run typecheck"
                className="font-mono"
              />
            </div>
          </div>
        </ResponsiveModal>

        {/* Add External Holdout Modal */}
        <ResponsiveModal
          open={holdoutOpen}
          onOpenChange={setHoldoutOpen}
          title="新增外置 Holdout 验收场景槽"
          description="脚本持久化在插件 Host 私有目录，实现 Agent 不可见，支持用 `$HOLDOUT_SCRIPT` 引用。"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setHoldoutOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={busy === "save-holdout"}
                onClick={() => void handleSaveHoldout()}
              >
                保存 Holdout 槽
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>场景名称</Label>
              <Input
                value={holdoutName}
                onChange={(e) => setHoldoutName(e.target.value)}
                placeholder="例如: Boundary Contract Smoke"
              />
            </div>
            <div className="space-y-1.5">
              <Label>说明 (可选)</Label>
              <Input
                value={holdoutDesc}
                onChange={(e) => setHoldoutDesc(e.target.value)}
                placeholder="验证目标行为与边界约束"
              />
            </div>
            <div className="space-y-1.5">
              <Label>执行命令</Label>
              <Input
                value={holdoutCmd}
                onChange={(e) => setHoldoutCmd(e.target.value)}
                className="font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <Label>外置验收脚本内容 ($HOLDOUT_SCRIPT)</Label>
              <Textarea
                value={holdoutScript}
                onChange={(e) => setHoldoutScript(e.target.value)}
                rows={6}
                className="font-mono"
              />
            </div>
          </div>
        </ResponsiveModal>

        {/* Waive Finding Modal */}
        <ResponsiveModal
          open={waiveTargetId !== null}
          onOpenChange={(open) => {
            if (!open) setWaiveTargetId(null);
          }}
          title="人工豁免缺陷"
          description="请填写明确的豁免理由，该记录将永久留存在审计日志中。"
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
                确认豁免
              </Button>
            </>
          }
        >
          <Textarea
            value={waiveReason}
            onChange={(e) => setWaiveReason(e.target.value)}
            placeholder="例如: 属于遗留兼容约束，已在独立工单排期处理..."
            rows={3}
          />
        </ResponsiveModal>
      </div>
    </TooltipProvider>
  );
}
