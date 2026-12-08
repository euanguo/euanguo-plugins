import { useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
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
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type {
  WorkflowSessionDetailDto,
  WorkflowSessionDto,
} from "../../lib/schemas/evolve.ts";
import { copyToClipboard, formatRelativeTime } from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ExpandableText } from "../ui/expandable-text.tsx";
import { ArtifactPreviewDialog } from "./artifact-preview-dialog.tsx";
import type { GovernanceLaunchContext } from "./governance-launch-dialog.tsx";

interface SessionsViewProps {
  readonly detail: ProjectDetailData;
  readonly onNavigateWiki?: (pageId: string) => void;
  readonly onNavigateMemory?: (memoryId: string) => void;
  readonly onOpenGovernance?: (ctx: GovernanceLaunchContext) => void;
  readonly onRefresh: () => void;
}

const SESSION_COMMANDS = [
  { value: "ew-orchestrate", label: "ew-orchestrate (主力一条龙编排)" },
  { value: "ew-prototype", label: "ew-prototype (双轨架构/前端原型)" },
  { value: "ew-impeccable", label: "ew-impeccable (前端单轮打磨)" },
  { value: "ew-odyssey-debug", label: "ew-odyssey --mode debug (多轮排障)" },
  { value: "ew-odyssey-arch", label: "ew-odyssey --mode arch (多轮架构)" },
  { value: "ew-knowledge-curate", label: "ew-knowledge-curate (知识整理导出)" },
] as const;

export function SessionsView({
  detail,
  onNavigateWiki,
  onNavigateMemory,
  onOpenGovernance,
  onRefresh,
}: SessionsViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, sessions } = detail;

  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "completed">("all");
  const [openDialog, setOpenDialog] = useState(false);
  const [objective, setObjective] = useState("");
  const [definitionOfDone, setDefinitionOfDone] = useState("");
  const [command, setCommand] = useState("ew-orchestrate");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [detailById, setDetailById] = useState<
    Record<string, WorkflowSessionDetailDto>
  >({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [previewArtifact, setPreviewArtifact] = useState<{
    readonly sessionId: string;
    readonly runId: string;
    readonly artifactId: string;
    readonly label: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const toggleExpandSession = async (sessionId: string) => {
    const nextOpen = !expandedIds[sessionId];
    setExpandedIds((prev) => ({ ...prev, [sessionId]: nextOpen }));
    if (!nextOpen || detailById[sessionId]) return;
    setLoadingDetailId(sessionId);
    try {
      const res = await rpc.call("getWorkflowSessionDetail", {
        projectKey: project.projectKey,
        sessionId,
      });
      if (res) {
        setDetailById((prev) => ({ ...prev, [sessionId]: res }));
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoadingDetailId((curr) => (curr === sessionId ? null : curr));
    }
  };

  const jumpToKnowledgeId = (rawId: string) => {
    const clean = rawId.replace(/^(wiki:|mem:)/u, "");
    if (rawId.startsWith("wiki:") || clean.includes("/")) {
      onNavigateWiki?.(clean);
    } else {
      onNavigateMemory?.(clean);
    }
  };

  const openCount = sessions.filter((s) => s.status === "open").length;
  const completedCount = sessions.length - openCount;

  const filteredSessions = useMemo(() => {
    if (statusFilter === "all") return sessions;
    return sessions.filter((s) => s.status === statusFilter);
  }, [sessions, statusFilter]);

  const handleCreate = async () => {
    if (!objective.trim() || !definitionOfDone.trim()) return;
    setBusyId("create");
    setFeedback(null);
    try {
      await rpc.call("createSession", {
        projectKey: project.projectKey,
        objective: objective.trim(),
        definitionOfDone: definitionOfDone.trim(),
        command,
      });
      setObjective("");
      setDefinitionOfDone("");
      setOpenDialog(false);
      setFeedback({ tone: "ok", text: "已创建主题 Session 并绑定外置私有 Git 技能版本" });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleComplete = async (sess: WorkflowSessionDto) => {
    setBusyId(sess.id);
    setFeedback(null);
    try {
      await rpc.call("completeSession", {
        projectKey: project.projectKey,
        sessionId: sess.id,
        reason: "Completed from BB Evolve Workbench",
      });
      setFeedback({ tone: "ok", text: `已完结会话：${sess.objective}` });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyResumePrompt = async (sess: WorkflowSessionDto) => {
    const prompt = `/ew-orchestrate --resume ${sess.id}\n目标：${sess.objective}\n验收标准：${sess.definitionOfDone}`;
    const ok = await copyToClipboard(prompt);
    if (ok) {
      setCopiedId(sess.id);
      setTimeout(() => setCopiedId((prev) => (prev === sess.id ? null : prev)), 1500);
    }
  };

  return (
    <div className="space-y-3">
      {feedback ? (
        <Alert variant={feedback.tone === "error" ? "destructive" : "default"}>
          <Icon
            name={feedback.tone === "error" ? "AlertCircle" : "Check"}
            className="size-4"
          />
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>{feedback.text}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-5 shrink-0"
              onClick={() => setFeedback(null)}
              aria-label="关闭提示"
            >
              <Icon name="X" className="size-3" />
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {(
            [
              ["all", `全部 (${sessions.length})`],
              ["open", `进行中 (${openCount})`],
              ["completed", `已完成 (${completedCount})`],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={statusFilter === id ? "secondary" : "ghost"}
              onClick={() => setStatusFilter(id)}
              className="h-7 px-2.5 text-xs font-normal"
            >
              {label}
            </Button>
          ))}
        </div>

        <Button
          size="sm"
          className="h-8 text-xs"
          onClick={() => setOpenDialog(true)}
        >
          <Icon name="Plus" className="mr-1 size-3.5" />
          创建主题 Session
        </Button>
      </div>

      {filteredSessions.length === 0 ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon="Workflow"
              message={
                sessions.length === 0
                  ? "当前项目暂无主题工作流 Session；点击右上角创建或由 Agent 调用 evolve_session 开启。"
                  : "当前筛选状态下没有匹配的 Session。"
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {filteredSessions.map((sess) => {
            const doneSteps = sess.steps.filter(
              (s) => s.status === "completed" || s.status === "done",
            ).length;
            const totalSteps = Math.max(1, sess.steps.length);
            const pct =
              sess.status === "completed"
                ? 100
                : Math.round((doneSteps / totalSteps) * 100);

            return (
              <Card key={sess.id} className="min-w-0 overflow-hidden">
                <CardHeader className="min-w-0 space-y-2 pb-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={sess.status === "open" ? "default" : "secondary"}
                          className={
                            sess.status === "open"
                              ? "evolve-badge-success shrink-0 border-0 px-1.5 py-0 text-[10px]"
                              : "shrink-0 px-1.5 py-0 text-[10px]"
                          }
                        >
                          {sess.status === "open" ? "进行中" : "已完成"}
                        </Badge>
                        <CardTitle className="min-w-0 break-words text-sm font-semibold leading-snug [overflow-wrap:anywhere]">
                          {sess.objective}
                        </CardTitle>
                      </div>
                      <ExpandableText
                        text={`验收：${sess.definitionOfDone}`}
                        lines={3}
                        className="text-xs leading-relaxed text-muted-foreground"
                      />
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant={expandedIds[sess.id] ? "secondary" : "outline"}
                        className="h-7 text-xs"
                        onClick={() => void toggleExpandSession(sess.id)}
                      >
                        <Icon
                          name={
                            expandedIds[sess.id] ? "ChevronUp" : "ChevronDown"
                          }
                          className="mr-1 size-3"
                        />
                        {expandedIds[sess.id] ? "收起轨迹" : "步骤 & 溯源"}
                      </Button>
                      {onOpenGovernance ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() =>
                            onOpenGovernance({
                              scopes: ["workflow"],
                              title: `续跑会话 · ${sess.objective.slice(0, 48)}`,
                              focusSession: {
                                id: sess.id,
                                objective: sess.objective,
                                continuationAction: sess.continuationAction,
                              },
                            })
                          }
                        >
                          <Icon name="Play" className="mr-1 size-3" />
                          AI 续跑
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => void handleCopyResumePrompt(sess)}
                      >
                        <Icon name="Copy" className="mr-1 size-3" />
                        {copiedId === sess.id ? "已复制接力指令" : "复制指令"}
                      </Button>
                      {sess.status === "open" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 text-xs"
                          disabled={busyId === sess.id}
                          onClick={() => void handleComplete(sess)}
                        >
                          <Icon name="Check" className="mr-1 size-3" />
                          {busyId === sess.id ? "完结中..." : "标记完成"}
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 text-[11px] text-muted-foreground sm:flex-row sm:items-center sm:gap-3">
                    <Progress value={pct} className="h-1.5 w-full sm:flex-1" />
                    <span className="evolve-tabular shrink-0 font-mono">
                      {doneSteps}/{sess.steps.length} 步骤 · {sess.runCount} runs ·{" "}
                      {formatRelativeTime(sess.completedAt ?? sess.createdAt)}
                    </span>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 pt-0">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap gap-1.5">
                      {sess.steps.map((st) => (
                        <div
                          key={st.id}
                          className="flex max-w-full items-center gap-1.5 rounded border border-border px-2 py-0.5 text-xs"
                        >
                          <span className="truncate font-mono text-[11px]">
                            {st.command}
                          </span>
                          <Badge
                            variant="outline"
                            className="shrink-0 px-1 py-0 text-[10px]"
                          >
                            {st.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                      {sess.continuationAction ? (
                        <Pill variant="outline" size="sm" className="max-w-full truncate">
                          next: {sess.continuationAction}
                        </Pill>
                      ) : null}
                      <code className="break-all font-mono">{sess.id}</code>
                    </div>
                  </div>

                  {expandedIds[sess.id] ? (
                    <div className="space-y-3 border-t border-border/70 pt-3 text-xs">
                      {(() => {
                        const sDetail = detailById[sess.id];
                        if (loadingDetailId === sess.id && !sDetail) {
                          return (
                            <div className="flex items-center gap-2 py-2 text-muted-foreground">
                              <Icon name="Loading" className="size-3.5 animate-spin" />
                              <span>正在读取步骤 Run、知识命中与封闭产物...</span>
                            </div>
                          );
                        }
                        if (!sDetail) {
                          return (
                            <div className="text-muted-foreground">
                              未找到此 Session 的详细轨迹记录。
                            </div>
                          );
                        }
                        return (
                          <div className="space-y-3">
                              {/* Boundary Contract & Subgoals */}
                              {sDetail.boundaryContract || sDetail.goals.length > 0 ? (
                                <div className="grid gap-2 rounded-md border border-border/80 bg-muted/20 p-2.5 sm:grid-cols-2">
                                  {sDetail.goals.length > 0 ? (
                                    <div className="space-y-1">
                                      <div className="text-[11px] font-medium text-muted-foreground">
                                        子目标清单 ({sDetail.goals.length})
                                      </div>
                                      {sDetail.goals.map((g) => (
                                        <div
                                          key={g.id}
                                          className="flex items-start gap-1.5 text-[11px]"
                                        >
                                          <Badge
                                            variant="outline"
                                            className="px-1 py-0 text-[10px]"
                                          >
                                            {g.status ?? "open"}
                                          </Badge>
                                          <span className="min-w-0 flex-1 break-words">
                                            {g.goal}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}

                                  {sDetail.boundaryContract ? (
                                    <div className="space-y-1">
                                      <div className="text-[11px] font-medium text-muted-foreground">
                                        范围边界合约 (Scope Boundary)
                                      </div>
                                      {sDetail.boundaryContract.inScope.length > 0 ? (
                                        <div className="text-[11px]">
                                          <span className="font-medium">范围内：</span>
                                          {sDetail.boundaryContract.inScope.join(" · ")}
                                        </div>
                                      ) : null}
                                      {sDetail.boundaryContract.outOfScope.length > 0 ? (
                                        <div className="text-[11px] text-muted-foreground">
                                          <span className="font-medium">范围外：</span>
                                          {sDetail.boundaryContract.outOfScope.join(" · ")}
                                        </div>
                                      ) : null}
                                      {sDetail.boundaryContract.constraints.length > 0 ? (
                                        <div className="text-[11px] text-muted-foreground">
                                          <span className="font-medium">约束：</span>
                                          {sDetail.boundaryContract.constraints.join(" · ")}
                                        </div>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}

                              {/* Detailed Steps Decisions */}
                              {sDetail.steps.some(
                                (st) => st.decision || st.confidence !== null,
                              ) ? (
                                <div className="space-y-1">
                                  <div className="text-[11px] font-medium text-muted-foreground">
                                    步骤路由与裁决
                                  </div>
                                  <div className="grid gap-1.5 sm:grid-cols-2">
                                    {sDetail.steps.map((st) => (
                                      <div
                                        key={st.id}
                                        className="rounded border border-border/70 px-2.5 py-1.5 text-[11px]"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-mono font-medium">
                                            {st.command}
                                          </span>
                                          <span className="text-[10px] text-muted-foreground">
                                            {st.status}
                                            {st.confidence !== null
                                              ? ` · conf ${Math.round(st.confidence * 100)}%`
                                              : ""}
                                          </span>
                                        </div>
                                        {st.decision ? (
                                          <div className="mt-0.5 text-muted-foreground">
                                            decision: {st.decision}
                                          </div>
                                        ) : null}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ) : null}

                              {/* Run Executions & Knowledge Read Provenance */}
                              <div className="space-y-2">
                                <div className="text-[11px] font-medium text-muted-foreground">
                                  Run 执行轨迹与知识命中溯源 ({sDetail.runs.length})
                                </div>
                                {sDetail.runs.length === 0 ? (
                                  <div className="rounded border border-dashed border-border px-3 py-2 text-[11px] text-muted-foreground">
                                    尚未记录结构化 Step Run，将在下一步执行工作流命令后自动写入。
                                  </div>
                                ) : (
                                  sDetail.runs.map((run) => (
                                    <div
                                      key={run.id}
                                      className="space-y-1.5 rounded-md border border-border/80 bg-card/50 p-2.5"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <Badge
                                            variant="secondary"
                                            className="px-1.5 py-0 text-[10px]"
                                          >
                                            {run.command}
                                          </Badge>
                                          <span className="font-mono text-[11px] font-medium">
                                            {run.owner}
                                          </span>
                                          <Badge
                                            variant="outline"
                                            className="px-1.5 py-0 text-[10px]"
                                          >
                                            {run.verdict ?? run.status}
                                          </Badge>
                                        </div>
                                        <span className="evolve-tabular font-mono text-[10px] text-muted-foreground">
                                          检索 {run.queryCount} 次 · 命中 {run.readIds.length} 条 · 反馈 {run.feedbackCount}
                                        </span>
                                      </div>

                                      {run.summary ? (
                                        <div className="text-[11px] leading-relaxed text-foreground/90">
                                          {run.summary}
                                        </div>
                                      ) : null}

                                      {/* Read IDs & Priors Reuse */}
                                      {run.readIds.length > 0 || run.priorsReuseIds.length > 0 ? (
                                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                          {run.readIds.map((rid) => (
                                            <Button
                                              key={rid}
                                              size="sm"
                                              variant="outline"
                                              className="h-6 px-1.5 font-mono text-[10px]"
                                              onClick={() => jumpToKnowledgeId(rid)}
                                            >
                                              <Icon name="Target" className="mr-1 size-2.5" />
                                              {rid}
                                            </Button>
                                          ))}
                                          {run.priorsReuseIds.map((pid) => (
                                            <Pill key={pid} variant="secondary" size="sm">
                                              先验复用: {pid}
                                            </Pill>
                                          ))}
                                        </div>
                                      ) : null}

                                      {/* Sealed Run Artifacts */}
                                      {run.artifacts.length > 0 ? (
                                        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5">
                                          <span className="text-[10px] text-muted-foreground">
                                            封闭产物:
                                          </span>
                                          {run.artifacts.map((art) => (
                                            <Button
                                              key={art.id}
                                              size="sm"
                                              variant="secondary"
                                              className="h-6 px-2 text-[11px]"
                                              onClick={() =>
                                                setPreviewArtifact({
                                                  sessionId: sess.id,
                                                  runId: run.id,
                                                  artifactId: art.id,
                                                  label: art.alias ?? art.path,
                                                })
                                              }
                                            >
                                              <Icon name="FileText" className="mr-1 size-3" />
                                              {art.alias ?? art.path} ({art.kind})
                                            </Button>
                                          ))}
                                        </div>
                                      ) : null}
                                    </div>
                                  ))
                                )}
                              </div>

                              {/* Session-level sealed artifacts fallback */}
                              {sDetail.artifacts.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
                                  <span className="text-[11px] font-medium text-muted-foreground">
                                    全部封闭产物 ({sDetail.artifacts.length}):
                                  </span>
                                  {sDetail.artifacts.map((art) => (
                                    <Button
                                      key={art.id}
                                      size="sm"
                                      variant="outline"
                                      className="h-6 px-2 text-[11px]"
                                      onClick={() =>
                                        setPreviewArtifact({
                                          sessionId: sess.id,
                                          runId: art.runId,
                                          artifactId: art.id,
                                          label: art.alias ?? art.path,
                                        })
                                      }
                                    >
                                      <Icon name="FileText" className="mr-1 size-3" />
                                      {art.alias ?? art.path}
                                    </Button>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                        );
                      })()}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ArtifactPreviewDialog
        open={previewArtifact !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewArtifact(null);
        }}
        projectKey={project.projectKey}
        sessionId={previewArtifact?.sessionId ?? ""}
        runId={previewArtifact?.runId ?? ""}
        artifactId={previewArtifact?.artifactId ?? ""}
        label={previewArtifact?.label}
      />

      <Dialog open={openDialog} onOpenChange={setOpenDialog}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>开启主题 Workflow Session</DialogTitle>
            <DialogDescription>
              通过外置私有 Git 钉扎 Skill 版本并写入上游 WorkflowStore，跨 Worktree 接力进度。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>起始工作流 Skill</Label>
              <Select value={command} onValueChange={setCommand}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {SESSION_COMMANDS.map((cmd) => (
                    <SelectItem key={cmd.value} value={cmd.value}>
                      {cmd.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>核心目标 (Objective)</Label>
              <Input
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="例如：完成订单结算链路幂等重构"
              />
            </div>
            <div className="space-y-1.5">
              <Label>验收标准 (Definition of Done)</Label>
              <Textarea
                rows={3}
                value={definitionOfDone}
                onChange={(e) => setDefinitionOfDone(e.target.value)}
                placeholder="例如：单测全过、回放无重复扣款、零侵入外部规则更新"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenDialog(false)}>
              取消
            </Button>
            <Button
              disabled={
                busyId === "create" ||
                !objective.trim() ||
                !definitionOfDone.trim()
              }
              onClick={() => void handleCreate()}
            >
              {busyId === "create" ? "创建中..." : "创建 Session"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
