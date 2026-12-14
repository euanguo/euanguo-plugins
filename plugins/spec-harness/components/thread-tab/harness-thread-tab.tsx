import { useState } from "react";
import {
  type ExperimentalThreadTabProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Progress } from "@bb-ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  useHarnessDashboard,
  useHarnessThreadSnapshot,
} from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import { TRACK_STAGES } from "../../lib/schemas.ts";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import {
  RUN_STAGE_LABELS,
  RunStatusBadge,
  SeverityBadge,
  TrackBadge,
  formatRelativeTime,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";

export function HarnessThreadTab({
  threadId,
}: ExperimentalThreadTabProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const navigate = useBbNavigate();
  const { data: dash } = useHarnessDashboard();
  const { data, loading, error, refresh } = useHarnessThreadSnapshot({
    threadId,
    projectId: null,
  });

  const [busy, setBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);

  const detail = data?.activeRun ?? null;
  const run = detail?.run ?? null;

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionErr(null);
    try {
      await fn();
      refresh();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const stages = run ? TRACK_STAGES[run.track] : [];
  const stageIdx = run ? Math.max(0, stages.indexOf(run.stage)) : 0;
  const progressPct =
    stages.length > 1
      ? Math.round((stageIdx / (stages.length - 1)) * 100)
      : 0;
  const openFindings = (detail?.findings ?? []).filter(
    (f) => f.status === "open",
  );
  const pendingAmendments = (detail?.amendments ?? []).filter(
    (a) => a.status === "pending",
  );
  const mergedProjects = Array.from(
    new Map(
      [...(dash?.projects ?? []), ...(data?.project ? [data.project] : [])].map(
        (p) => [p.projectKey, p],
      ),
    ).values(),
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-xs"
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setNewRunOpen(true)}
            className="sh-touch-btn h-8 px-2 text-xs"
          >
            <Icon name="Plus" className="size-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, {
                subPath: run ? run.id : undefined,
              })
            }
            className="sh-touch-btn h-8 px-2 text-xs"
          >
            工作台
          </Button>
        </div>
      </div>

      {/* Single Main Scroll Container */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {loading && !data ? (
          <div className="py-6 text-center text-muted-foreground">
            正在读取当前线程的 Spec Harness 状态...
          </div>
        ) : error ? (
          <Alert variant="destructive">
            <AlertDescription className="sh-wrap-safe text-xs">
              {error}
            </AlertDescription>
          </Alert>
        ) : !run || !detail ? (
          <div className="space-y-3">
            <EmptyStatePanel className="space-y-2 py-6">
              <div className="text-xs font-medium text-foreground">
                当前项目暂无活跃交付 Run
              </div>
              <div className="text-[11px] text-muted-foreground">
                {data?.openspecChanges.length
                  ? `检测到 ${data.openspecChanges.length} 个活跃 OpenSpec 变更，可直接启动确定性硬闸门。`
                  : "可随时基于 OpenSpec 变更启动受控交付流水线。"}
              </div>
              <div className="pt-1">
                <Button
                  size="sm"
                  onClick={() => setNewRunOpen(true)}
                  className="sh-touch-btn h-9 px-3 text-xs"
                >
                  启动新交付 Run
                </Button>
              </div>
            </EmptyStatePanel>
          </div>
        ) : (
          <div className="space-y-3">
            {actionErr ? (
              <Alert variant="destructive">
                <AlertDescription className="sh-wrap-safe text-xs">
                  {actionErr}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Active Run Status Card */}
            <div className="space-y-2 rounded-lg border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="sh-wrap-safe font-semibold text-foreground">
                  {run.changeId}
                </span>
                <RunStatusBadge status={run.status} />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>当前阶段: {RUN_STAGE_LABELS[run.stage]}</span>
                  <span className="sh-tabular">{progressPct}%</span>
                </div>
                <Progress value={progressPct} className="h-1.5" />
              </div>

              {run.activeProviderId && run.activeModel ? (
                <div className="sh-wrap-safe text-[11px] text-muted-foreground">
                  当前模型: {run.activeProviderId}/{run.activeModel}
                </div>
              ) : null}

              {run.blockedReason ? (
                <div className="sh-surface-danger sh-wrap-safe rounded-md border p-2 text-[11px]">
                  {run.blockedReason}
                </div>
              ) : null}

              {/* Touch-friendly quick controls */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {run.status === "paused" || run.status === "blocked" ? (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction("resume", () =>
                        rpc.call("resumeRun", { runId: run.id }),
                      )
                    }
                    className="sh-touch-btn h-8 flex-1 px-2.5 text-xs"
                  >
                    恢复推进
                  </Button>
                ) : run.status !== "completed" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction("pause", () =>
                        rpc.call("pauseRun", { runId: run.id }),
                      )
                    }
                    className="sh-touch-btn h-8 flex-1 px-2.5 text-xs"
                  >
                    暂停
                  </Button>
                ) : null}

                {run.status !== "completed" ? (
                  <Button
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
                    className="sh-touch-btn h-8 flex-1 px-2.5 text-xs"
                  >
                    {busy === "gate" ? "门禁运行中..." : "跑 Fast 门禁"}
                  </Button>
                ) : null}
              </div>
            </div>

            {/* Compact tabs for thread right pane */}
            <Tabs defaultValue="findings" className="space-y-2.5">
              <TabsList className="sh-no-scrollbar flex h-9 w-full justify-start overflow-x-auto">
                <TabsTrigger value="findings" className="shrink-0 text-xs">
                  缺陷 ({openFindings.length})
                </TabsTrigger>
                <TabsTrigger value="models" className="shrink-0 text-xs">
                  热调模型
                </TabsTrigger>
                <TabsTrigger value="amendments" className="shrink-0 text-xs">
                  修订 ({pendingAmendments.length})
                </TabsTrigger>
              </TabsList>

              <TabsContent value="findings" className="space-y-2">
                {openFindings.length === 0 ? (
                  <EmptyStatePanel className="py-4 text-xs">
                    当前无未关闭缺陷。
                  </EmptyStatePanel>
                ) : (
                  openFindings.map((f) => (
                    <div
                      key={f.id}
                      className="space-y-1 rounded-md border border-border bg-card p-2.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <SeverityBadge severity={f.severity} />
                          <span className="truncate font-medium">{f.title}</span>
                        </div>
                        <Badge variant="outline" className="px-1 py-0 text-[10px]">
                          {f.dimension}
                        </Badge>
                      </div>
                      {f.file ? (
                        <div className="sh-wrap-safe font-mono text-[10px] text-muted-foreground">
                          {f.file}
                          {f.line ? `:${f.line}` : ""}
                        </div>
                      ) : null}
                      <p className="sh-wrap-safe text-[11px] text-muted-foreground">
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
                  hostId={run.hostId}
                  compact
                  onChanged={refresh}
                />
              </TabsContent>

              <TabsContent value="amendments" className="space-y-2">
                {detail.amendments.length === 0 ? (
                  <EmptyStatePanel className="py-4 text-xs">
                    暂无 Spec 修订提案。
                  </EmptyStatePanel>
                ) : (
                  detail.amendments.map((a) => (
                    <div
                      key={a.id}
                      className="space-y-2 rounded-md border border-border bg-card p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="sh-wrap-safe font-mono text-[11px] font-medium">
                          {a.targetFile}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {a.status}
                        </Badge>
                      </div>
                      <p className="sh-wrap-safe text-[11px] text-muted-foreground">
                        {a.reason}
                      </p>
                      <div className="text-[10px] text-muted-foreground">
                        {formatRelativeTime(a.createdAt)}
                      </div>
                      {a.status === "pending" ? (
                        <div className="flex gap-1.5">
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
                            className="sh-touch-btn h-8 flex-1 text-xs"
                          >
                            批准修订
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
                            className="sh-touch-btn h-8 flex-1 text-xs"
                          >
                            驳回
                          </Button>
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
        defaultBbProjectId={data?.project?.bbProjectId ?? null}
        defaultTrack={dash?.settings.defaultTrack ?? "standard"}
        onCreated={() => refresh()}
      />
    </div>
  );
}
