import { useState } from "react";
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
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Progress } from "@bb-ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  useHarnessDashboard,
  useHarnessRunDetail,
  useLiveGateProgress,
} from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import {
  type GateCommand,
  type GateRunSummary,
  TRACK_STAGES,
} from "../../lib/schemas.ts";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import { ResponsiveModal } from "../shared/responsive-modal.tsx";
import {
  RUN_STAGE_LABELS,
  RunStatusBadge,
  SeverityBadge,
  TrackBadge,
  formatRelativeTime,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";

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
        <CardHeader className="pb-2">
          <CardTitle className="text-xs">{title}</CardTitle>
          <CardDescription className="text-[11px]">尚未执行</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  const ok = summary.passed && !summary.treeTampered;
  return (
    <Card className={`min-w-0 ${ok ? "sh-surface-success" : "sh-surface-danger"}`}>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-xs">{title}</CardTitle>
          <div className="flex items-center gap-1.5">
            {summary.treeTampered ? (
              <Badge variant="secondary" className="sh-badge-danger border-0 text-[10px]">
                工作区被篡改
              </Badge>
            ) : null}
            <Badge
              variant="secondary"
              className={`${ok ? "sh-badge-success" : "sh-badge-danger"} border-0 text-[10px]`}
            >
              {ok ? "通过" : "失败"} · {formatRelativeTime(summary.ranAt)}
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="min-w-0 space-y-2 pt-0">
        {summary.results.length === 0 ? (
          <div className="text-[11px] text-muted-foreground">
            未配置检查命令（已验证工作区树完整性）。
          </div>
        ) : (
          summary.results.map((r) => (
            <div
              key={`${r.id}-${r.name}`}
              className="min-w-0 space-y-1 rounded-md border border-border/70 bg-background/80 p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                <span className="sh-wrap-safe font-medium">{r.name}</span>
                <span className="sh-tabular text-muted-foreground">
                  exit={r.exitCode} · {(r.durationMs / 1000).toFixed(1)}s
                  {r.timedOut ? " [超时]" : ""}
                </span>
              </div>
              <div className="sh-wrap-safe font-mono text-[10px] text-muted-foreground">
                $ {r.command}
              </div>
              {r.outputTail ? (
                <pre className="max-h-36 max-w-full overflow-auto rounded bg-muted/60 p-2 font-mono text-[10px] leading-relaxed">
                  {r.outputTail}
                </pre>
              ) : null}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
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

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);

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

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionError(null);
    try {
      await fn();
      refresh();
      refreshDash();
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

  const handleDeleteProjectGate = async (
    kind: "fast" | "milestone",
    gateId: string,
  ) => {
    if (!detail) return;
    await runAction(`del-gate-${gateId}`, () =>
      rpc.call("updateProjectConfig", {
        projectKey: detail.project.projectKey,
        fastGates:
          kind === "fast"
            ? detail.project.fastGates.filter((g) => g.id !== gateId)
            : detail.project.fastGates,
        milestoneGates:
          kind === "milestone"
            ? detail.project.milestoneGates.filter((g) => g.id !== gateId)
            : detail.project.milestoneGates,
      }),
    );
  };

  return (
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
              <SelectTrigger className="h-9 min-w-0 flex-1 text-xs">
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
            <span className="truncate text-xs font-semibold">Spec Harness</span>
          )}
        </div>
        <Button
          size="sm"
          onClick={() => setNewRunOpen(true)}
          className="sh-touch-btn h-9 shrink-0 gap-1 px-3 text-xs"
        >
          <Icon name="Plus" className="size-3.5" />
          新建
        </Button>
      </div>

      {/* Single Main Scroll Container */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3 sm:px-5 sm:py-4">
        <div className="mx-auto min-w-0 max-w-5xl space-y-4">
          {loading && !detail ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              正在加载 Spec Harness 运行状态...
            </div>
          ) : error ? (
            <Alert variant="destructive">
              <AlertTitle className="text-xs">加载失败</AlertTitle>
              <AlertDescription className="sh-wrap-safe text-xs">
                {error}
              </AlertDescription>
            </Alert>
          ) : !run || !detail ? (
            <EmptyStatePanel className="space-y-3 py-12">
              <SpecHarnessMarkGlyph className="mx-auto size-8 text-primary/80" />
              <div className="text-sm font-semibold text-foreground">
                欢迎使用 Spec Harness 确定性交付硬闸门
              </div>
              <p className="mx-auto max-w-md text-xs text-muted-foreground">
                桥接 OpenSpec 规格与 BB 线程编排：三档自适应轨、每阶段有序模型池热调、同供应商无损切模 / 跨供应商 Handoff、Host 独立验收与 Anti-Goodhart Diff 守卫。
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                <Button
                  size="sm"
                  onClick={() => setNewRunOpen(true)}
                  className="sh-touch-btn h-9 gap-1.5 px-4 text-xs"
                >
                  <Icon name="Plus" className="size-3.5" />
                  启动第一个硬闸门交付
                </Button>
              </div>
            </EmptyStatePanel>
          ) : (
            <>
              {actionError ? (
                <Alert variant="destructive">
                  <AlertDescription className="sh-wrap-safe text-xs">
                    {actionError}
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Hero Header Card */}
              <Card>
                <CardHeader className="space-y-3 pb-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1">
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
                        <span className="sh-tabular">
                          审查轮次: {run.reviewRound}
                        </span>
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
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {run.status === "paused" || run.status === "blocked" ? (
                        <Button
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
                          className="sh-touch-btn h-9 px-3 text-xs"
                        >
                          {busy === "resume" ? "恢复中..." : "恢复推进"}
                        </Button>
                      ) : run.status !== "completed" ? (
                        <>
                          <Button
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
                            className="sh-touch-btn h-9 px-3 text-xs"
                          >
                            {busy === "advance" ? "推进中..." : "手动推进"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy !== null}
                            onClick={() =>
                              void runAction("pause", () =>
                                rpc.call("pauseRun", { runId: run.id }),
                              )
                            }
                            className="sh-touch-btn h-9 px-3 text-xs"
                          >
                            暂停
                          </Button>
                        </>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setNewRunOpen(true)}
                        className="sh-touch-btn hidden h-9 px-2.5 text-xs lg:inline-flex"
                      >
                        <Icon name="Plus" className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Blocked / Attention Banner */}
                  {run.blockedReason ? (
                    <div className="sh-surface-danger sh-wrap-safe rounded-md border px-3 py-2 text-xs">
                      <span className="font-semibold">阻塞 / 熔断原因：</span>
                      {run.blockedReason}
                    </div>
                  ) : null}

                  {/* Live Host Gate Progress */}
                  {gateProgress && gateProgress.phase === "starting" ? (
                    <div className="sh-surface-warning rounded-md border px-3 py-2 text-xs">
                      Host 正在执行 {gateProgress.kind} 门禁：{gateProgress.gateName}...
                    </div>
                  ) : null}

                  {/* Stage Stepper (single-row touch-scrollable on mobile) */}
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>阶段进度 · {RUN_STAGE_LABELS[run.stage]}</span>
                      <span className="sh-tabular">
                        {currentStageIndex + 1} / {stages.length} ({progressPct}%)
                      </span>
                    </div>
                    <Progress value={progressPct} className="h-1.5" />
                    <div className="sh-no-scrollbar flex items-center gap-1.5 overflow-x-auto pt-1">
                      {stages.map((st, idx) => {
                        const isDone = idx < currentStageIndex || run.stage === "completed";
                        const isCurrent = idx === currentStageIndex && run.stage !== "completed";
                        return (
                          <span
                            key={st}
                            className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                              isCurrent
                                ? "border-primary bg-primary text-primary-foreground"
                                : isDone
                                  ? "sh-badge-success border-transparent"
                                  : "border-border bg-muted/40 text-muted-foreground"
                            }`}
                          >
                            {idx + 1}. {RUN_STAGE_LABELS[st]}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </CardHeader>
              </Card>

              {/* Main Tabs (single-row touch-scrollable on narrow viewports) */}
              <Tabs defaultValue="pipeline" className="space-y-3">
                <TabsList className="sh-no-scrollbar flex h-10 w-full justify-start overflow-x-auto">
                  <TabsTrigger value="pipeline" className="shrink-0 text-xs">
                    流水线与检查点
                  </TabsTrigger>
                  <TabsTrigger value="findings" className="shrink-0 gap-1 text-xs">
                    缺陷账本
                    {openBlocking.length > 0 ? (
                      <Badge
                        variant="secondary"
                        className="sh-badge-danger border-0 px-1 py-0 text-[10px]"
                      >
                        {openBlocking.length}
                      </Badge>
                    ) : null}
                  </TabsTrigger>
                  <TabsTrigger value="models" className="shrink-0 text-xs">
                    模型池热调
                  </TabsTrigger>
                  <TabsTrigger value="gates" className="shrink-0 text-xs">
                    门禁与 Holdout
                  </TabsTrigger>
                  <TabsTrigger value="amendments" className="shrink-0 gap-1 text-xs">
                    规格修订
                    {pendingAmendments.length > 0 ? (
                      <Badge
                        variant="secondary"
                        className="sh-badge-warning border-0 px-1 py-0 text-[10px]"
                      >
                        {pendingAmendments.length}
                      </Badge>
                    ) : null}
                  </TabsTrigger>
                </TabsList>

                {/* Tab 1: Pipeline, Waves, Checkpoints & Audit Log */}
                <TabsContent value="pipeline" className="space-y-3">
                  {/* Waves */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      单写者波次 ({detail.waves.length})
                    </div>
                    {detail.waves.map((w) => (
                      <Card key={w.id}>
                        <CardContent className="space-y-2 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 font-medium text-xs">
                              Wave #{w.seq}: {w.title}
                            </div>
                            <Badge variant="outline" className="text-[10px] uppercase">
                              {w.status}
                            </Badge>
                          </div>
                          {w.allowedScope.length > 0 ? (
                            <div className="sh-wrap-safe font-mono text-[11px] text-muted-foreground">
                              Scope: {w.allowedScope.join(", ")}
                            </div>
                          ) : null}
                          {w.summary ? (
                            <p className="sh-wrap-safe text-xs text-muted-foreground">
                              {w.summary}
                            </p>
                          ) : null}
                          {w.diffGuard && !w.diffGuard.passed ? (
                            <div className="sh-surface-danger space-y-1 rounded-md border p-2 text-[11px]">
                              <div className="font-semibold">
                                Anti-Goodhart Diff Guard 拦截 ({w.diffGuard.violations.length})
                              </div>
                              {w.diffGuard.violations.slice(0, 5).map((v) => (
                                <div
                                  key={`${v.ruleId}-${v.file}-${v.line ?? "x"}-${v.message}`}
                                  className="sh-wrap-safe"
                                >
                                  [{v.ruleId}] {v.file}
                                  {v.line ? `:${v.line}` : ""} — {v.message}
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    ))}
                  </div>

                  {/* Pre-Wave Git Checkpoints */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      波次前 Git 检查点 ({detail.checkpoints.length})
                    </div>
                    {detail.checkpoints.length === 0 ? (
                      <EmptyStatePanel className="py-4 text-xs">
                        波次派发时将自动拍摄无损 Git 检查点，支持一键回滚。
                      </EmptyStatePanel>
                    ) : (
                      <div className="space-y-2">
                        {detail.checkpoints.map((cp) => (
                          <div
                            key={cp.id}
                            className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0 space-y-0.5 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-semibold">
                                  {cp.headSha.slice(0, 10)}
                                </span>
                                {cp.branchName ? (
                                  <Badge variant="outline" className="text-[10px]">
                                    {cp.branchName}
                                  </Badge>
                                ) : null}
                                {cp.stashTreeSha ? (
                                  <Badge variant="secondary" className="text-[10px]">
                                    含未提交快照
                                  </Badge>
                                ) : null}
                                {cp.restoredAt ? (
                                  <Badge
                                    variant="secondary"
                                    className="sh-badge-warning border-0 text-[10px]"
                                  >
                                    已回滚
                                  </Badge>
                                ) : null}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {cp.id} · {formatRelativeTime(cp.createdAt)}
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(`rollback-${cp.id}`, () =>
                                  rpc.call("rollbackWave", {
                                    runId: run.id,
                                    checkpointId: cp.id,
                                  }),
                                )
                              }
                              className="sh-touch-btn h-8 shrink-0 px-3 text-xs"
                            >
                              {busy === `rollback-${cp.id}` ? "回滚中..." : "回滚到此检查点"}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Audit Events Timeline */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      状态机与故障切换审计日志 ({detail.events.length})
                    </div>
                    <div className="space-y-1.5">
                      {detail.events.slice(0, 25).map((evt) => (
                        <div
                          key={evt.id}
                          className="flex flex-col gap-1 rounded-md border border-border/70 bg-card/60 px-3 py-2 text-xs sm:flex-row sm:items-start sm:justify-between"
                        >
                          <div className="sh-wrap-safe min-w-0">
                            <Badge variant="outline" className="mr-1.5 px-1.5 py-0 text-[10px]">
                              {evt.kind}
                            </Badge>
                            <span>{evt.message}</span>
                          </div>
                          <span className="sh-tabular shrink-0 text-[10px] text-muted-foreground">
                            {formatRelativeTime(evt.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </TabsContent>

                {/* Tab 2: Fail-Closed Multi-Finding Ledger */}
                <TabsContent value="findings" className="space-y-2.5">
                  {detail.findings.length === 0 ? (
                    <EmptyStatePanel className="py-8 text-xs">
                      尚无审查缺陷记录。独立异构盲审会将所有 P0/P1/P2 结构化缺陷写入此账本。
                    </EmptyStatePanel>
                  ) : (
                    detail.findings.map((f) => (
                      <Card key={f.id}>
                        <CardContent className="space-y-2 p-3">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <SeverityBadge severity={f.severity} />
                                <Badge variant="outline" className="text-[10px]">
                                  {f.dimension}
                                </Badge>
                                <Badge
                                  variant="secondary"
                                  className={`${
                                    f.status === "open"
                                      ? "sh-badge-danger"
                                      : f.status === "fixed"
                                        ? "sh-badge-success"
                                        : "bg-muted text-muted-foreground"
                                  } border-0 text-[10px]`}
                                >
                                  {f.status}
                                </Badge>
                                <span className="sh-wrap-safe text-xs font-semibold">
                                  {f.title}
                                </span>
                              </div>
                              {f.file ? (
                                <div className="sh-wrap-safe font-mono text-[11px] text-muted-foreground">
                                  {f.file}
                                  {f.line ? `:${f.line}` : ""}
                                </div>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {f.status === "open" ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setWaiveTargetId(f.id);
                                    setWaiveReason("");
                                  }}
                                  className="sh-touch-btn h-8 px-2.5 text-xs"
                                >
                                  人工豁免
                                </Button>
                              ) : (
                                <Button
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
                                  className="sh-touch-btn h-8 px-2.5 text-xs"
                                >
                                  重开
                                </Button>
                              )}
                            </div>
                          </div>
                          <p className="sh-wrap-safe text-xs text-muted-foreground">
                            {f.detail}
                          </p>
                          {f.fix ? (
                            <div className="sh-wrap-safe rounded bg-muted/50 px-2.5 py-1.5 text-[11px]">
                              <span className="font-medium">建议修复：</span>
                              {f.fix}
                            </div>
                          ) : null}
                          {f.closureProof ? (
                            <div className="sh-surface-success sh-wrap-safe rounded border px-2.5 py-1.5 text-[11px]">
                              <span className="font-medium">关闭证据：</span>
                              {f.closureProof}
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    ))
                  )}
                </TabsContent>

                {/* Tab 3: Hot-Reorderable Per-Stage Model Cascades */}
                <TabsContent value="models">
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">
                        项目实时模型池热调 ({detail.project.displayName})
                      </CardTitle>
                      <CardDescription className="text-xs">
                        调整顺序即刻对下一次派发与故障切换生效；盲审阶段会自动避开与主 Worker 相同的模型。
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <ModelCascadeEditor
                        cascades={detail.effectiveCascades}
                        modelHealth={detail.modelHealth}
                        projectKey={detail.project.projectKey}
                        hostId={run.hostId}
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
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction("run-fast", () =>
                          rpc.call("runGatesNow", { runId: run.id, kind: "fast" }),
                        )
                      }
                      className="sh-touch-btn h-9 px-3 text-xs"
                    >
                      {busy === "run-fast" ? "运行中..." : "立即跑 Fast 门禁"}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy !== null}
                      onClick={() =>
                        void runAction("run-holdout", () =>
                          rpc.call("runGatesNow", { runId: run.id, kind: "holdout" }),
                        )
                      }
                      className="sh-touch-btn h-9 px-3 text-xs"
                    >
                      {busy === "run-holdout" ? "运行中..." : "立即跑外置 Holdout"}
                    </Button>
                    <Button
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
                      className="sh-touch-btn h-9 px-3 text-xs"
                    >
                      {busy === "run-milestone" ? "运行中..." : "立即跑里程碑验收"}
                    </Button>
                  </div>

                  {/* Configured Fast / Milestone Gates */}
                  <Card>
                    <CardHeader className="pb-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <CardTitle className="text-sm">
                            项目级 Host 验收命令（外置配置，不侵入仓库）
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Fast 门禁每波次运行；Milestone 门禁在审查收敛后统一执行。
                          </CardDescription>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setGateModalOpen(true)}
                          className="sh-touch-btn h-8 gap-1 px-2.5 text-xs"
                        >
                          <Icon name="Plus" className="size-3.5" />
                          添加检查命令
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs">
                      {(["fast", "milestone"] as const).map((kind) => {
                        const list =
                          kind === "fast"
                            ? detail.project.fastGates
                            : detail.project.milestoneGates;
                        return (
                          <div key={kind} className="space-y-1.5">
                            <div className="font-medium text-muted-foreground">
                              {kind === "fast" ? "Fast 门禁命令" : "Milestone 里程碑命令"} (
                              {list.length})
                            </div>
                            {list.length === 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                尚未配置，点击右上角添加（例如 `npm test`、`npm run typecheck`）。
                              </div>
                            ) : (
                              list.map((g) => (
                                <div
                                  key={g.id}
                                  className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2"
                                >
                                  <div className="min-w-0">
                                    <div className="font-medium">{g.name}</div>
                                    <div className="sh-wrap-safe font-mono text-[11px] text-muted-foreground">
                                      $ {g.command}
                                    </div>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy !== null}
                                    onClick={() =>
                                      void handleDeleteProjectGate(kind, g.id)
                                    }
                                    className="sh-touch-btn h-8 px-2 text-muted-foreground hover:text-destructive"
                                  >
                                    <Icon name="Trash2" className="size-3.5" />
                                  </Button>
                                </div>
                              ))
                            )}
                          </div>
                        );
                      })}
                    </CardContent>
                  </Card>

                  {/* External Holdout Slots */}
                  <Card>
                    <CardHeader className="pb-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <CardTitle className="text-sm">
                            外置 Holdout 验收场景槽 ({detail.holdouts.length})
                          </CardTitle>
                          <CardDescription className="text-xs">
                            存放于插件私有 Host 目录，目标仓库与 Worker 均不可见，彻底杜绝面向测试硬编码作弊。
                          </CardDescription>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setHoldoutOpen(true)}
                          className="sh-touch-btn h-8 gap-1 px-2.5 text-xs"
                        >
                          <Icon name="Plus" className="size-3.5" />
                          新增 Holdout 槽
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                      {detail.holdouts.length === 0 ? (
                        <EmptyStatePanel className="py-4 text-xs">
                          尚未配置外置 Holdout 脚本（Strict 轨会自动执行所有启用的 Holdout 槽）。
                        </EmptyStatePanel>
                      ) : (
                        detail.holdouts.map((slot) => (
                          <div
                            key={slot.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-border p-2.5"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="font-medium">{slot.name}</div>
                              {slot.description ? (
                                <div className="sh-wrap-safe text-[11px] text-muted-foreground">
                                  {slot.description}
                                </div>
                              ) : null}
                              <div className="sh-wrap-safe font-mono text-[10px] text-muted-foreground">
                                $ {slot.command}
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy !== null}
                              onClick={() =>
                                void runAction(`del-ho-${slot.id}`, () =>
                                  rpc.call("deleteHoldout", {
                                    projectKey: detail.project.projectKey,
                                    holdoutId: slot.id,
                                  }),
                                )
                              }
                              className="sh-touch-btn h-8 px-2 text-muted-foreground hover:text-destructive"
                            >
                              <Icon name="Trash2" className="size-3.5" />
                            </Button>
                          </div>
                        ))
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
                    <EmptyStatePanel className="py-8 text-xs">
                      暂无 Spec 双向修订提案。当 Worker 发现现实代码与 OpenSpec 存在冲突时，会通过 `spec_harness_propose_amendment` 提交审批。
                    </EmptyStatePanel>
                  ) : (
                    detail.amendments.map((a) => (
                      <Card key={a.id} className="min-w-0">
                        <CardContent className="min-w-0 space-y-2.5 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="sh-wrap-safe font-mono text-xs font-semibold">
                              {a.targetFile}
                            </span>
                            <Badge
                              variant="secondary"
                              className={`${
                                a.status === "pending"
                                  ? "sh-badge-warning"
                                  : a.status === "approved"
                                    ? "sh-badge-success"
                                    : "sh-badge-danger"
                              } border-0 text-[10px]`}
                            >
                              {a.status}
                            </Badge>
                          </div>
                          <div className="sh-wrap-safe text-xs text-muted-foreground">
                            <span className="font-medium text-foreground">原因：</span>
                            {a.reason}
                          </div>
                          <pre className="max-h-48 max-w-full overflow-auto rounded-md bg-muted/60 p-2.5 font-mono text-[11px] leading-relaxed">
                            {a.proposedChange}
                          </pre>
                          {a.impact ? (
                            <div className="sh-wrap-safe text-[11px] text-muted-foreground">
                              影响范围: {a.impact}
                            </div>
                          ) : null}
                          {a.status === "pending" ? (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <Button
                                size="sm"
                                disabled={busy !== null}
                                onClick={() =>
                                  void runAction(`approve-${a.id}`, () =>
                                    rpc.call("approveAmendment", {
                                      runId: run.id,
                                      amendmentId: a.id,
                                    }),
                                  )
                                }
                                className="sh-touch-btn h-9 flex-1 sm:flex-none sm:px-4 text-xs"
                              >
                                批准修订并解除阻塞
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy !== null}
                                onClick={() =>
                                  void runAction(`reject-${a.id}`, () =>
                                    rpc.call("rejectAmendment", {
                                      runId: run.id,
                                      amendmentId: a.id,
                                    }),
                                  )
                                }
                                className="sh-touch-btn h-9 flex-1 sm:flex-none sm:px-4 text-xs"
                              >
                                驳回修订
                              </Button>
                            </div>
                          ) : a.decisionNote ? (
                            <div className="text-[11px] text-muted-foreground">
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
          {run.status === "paused" || run.status === "blocked" ? (
            <Button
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
              className="sh-touch-btn h-11 flex-1 text-xs font-medium"
            >
              {busy === "resume" ? "恢复中..." : "恢复推进"}
            </Button>
          ) : (
            <>
              <Button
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
                className="sh-touch-btn h-11 flex-1 text-xs font-medium"
              >
                {busy === "advance" ? "推进中..." : "推进阶段"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("pause", () =>
                    rpc.call("pauseRun", { runId: run.id }),
                  )
                }
                className="sh-touch-btn h-11 px-4 text-xs"
              >
                暂停
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            onClick={() =>
              void runAction("run-fast", () =>
                rpc.call("runGatesNow", { runId: run.id, kind: "fast" }),
              )
            }
            className="sh-touch-btn h-11 px-3 text-xs"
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
        defaultTrack={dash?.settings.defaultTrack ?? "standard"}
        onCreated={(runId) => {
          refreshDash();
          navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: runId });
        }}
      />

      {/* Add Project Gate Modal (Dialog on desktop, bottom-sheet Drawer on mobile) */}
      <ResponsiveModal
        open={gateModalOpen}
        onOpenChange={setGateModalOpen}
        title="添加项目 Host 检查命令"
        description="命令仅保存在插件 SQLite 中，由 Host 独立执行并校验工作区未被篡改。"
        desktopMaxWidthClass="sm:max-w-md"
        footer={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setGateModalOpen(false)}
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={busy === "add-gate"}
              onClick={() => void handleAddProjectGate()}
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
            >
              保存命令
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">门禁阶段</Label>
            <Select
              value={gateKind}
              onValueChange={(v) => setGateKind(v as "fast" | "milestone")}
            >
              <SelectTrigger className="h-9 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="spec-harness">
                <SelectItem value="fast">Fast 门禁（每波次后快速运行）</SelectItem>
                <SelectItem value="milestone">Milestone 门禁（审查收敛后统一验收）</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">名称</Label>
            <Input
              value={gateName}
              onChange={(e) => setGateName(e.target.value)}
              placeholder="例如: Typecheck / Unit Tests"
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Shell 命令</Label>
            <Input
              value={gateCommand}
              onChange={(e) => setGateCommand(e.target.value)}
              placeholder="例如: npm run typecheck"
              className="h-9 font-mono text-xs"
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
              variant="outline"
              size="sm"
              onClick={() => setHoldoutOpen(false)}
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={busy === "save-holdout"}
              onClick={() => void handleSaveHoldout()}
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
            >
              保存 Holdout 槽
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">场景名称</Label>
            <Input
              value={holdoutName}
              onChange={(e) => setHoldoutName(e.target.value)}
              placeholder="例如: Boundary Contract Smoke"
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">说明 (可选)</Label>
            <Input
              value={holdoutDesc}
              onChange={(e) => setHoldoutDesc(e.target.value)}
              placeholder="验证目标行为与边界约束"
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">执行命令</Label>
            <Input
              value={holdoutCmd}
              onChange={(e) => setHoldoutCmd(e.target.value)}
              className="h-9 font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">外置验收脚本内容 ($HOLDOUT_SCRIPT)</Label>
            <Textarea
              value={holdoutScript}
              onChange={(e) => setHoldoutScript(e.target.value)}
              rows={6}
              className="font-mono text-xs"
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
              variant="outline"
              size="sm"
              onClick={() => setWaiveTargetId(null)}
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
            >
              取消
            </Button>
            <Button
              size="sm"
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
              className="sh-touch-btn h-9 flex-1 sm:flex-none text-xs"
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
          className="text-xs"
        />
      </ResponsiveModal>
    </div>
  );
}
