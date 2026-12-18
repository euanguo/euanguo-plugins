import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useBbContext, useBbNavigate, type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { gateKindLabel } from "../../hooks/catalog-logic.ts";
import {
  useWorkflowActions, useWorkflowArtifacts, useWorkflowCatalog, useWorkflowRunDetail, useWorkflowRuns,
} from "../../hooks/use-workflow-data.ts";
import { HumanGateDialog } from "../gate/HumanGateDialog.tsx";
import { NewRunDialog } from "../gate/NewRunDialog.tsx";
import { statusMeta } from "../graph/node-visuals.ts";
import { SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_GATE_ICON, WORKFLOW_MARK_ICON, WORKFLOW_PLAY_ICON, WORKFLOW_SPARKLES_ICON } from "../ui/workflow-glyphs.tsx";
import { WorkflowStepList } from "./WorkflowStepList.tsx";

/**
 * The 360px thread panel: this thread's runs, its step stream, and what waits on
 * a person. Every run records its origin thread, so the panel filters to this
 */
const PANEL_PATH = "workflow-harness";
const ACTIVE = new Set(["awaiting_graph_approval", "running", "awaiting_human", "paused", "blocked"]);

export function WorkflowThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const projectId = context.projectId;
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  const [scope, setScope] = useState<"thread" | "project">("thread");
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [waiveArtifactId, setWaiveArtifactId] = useState<string | null>(null);

  const runsQuery = useWorkflowRuns({ ...(projectId === null ? {} : { projectId }), limit: 40 });
  const runs = runsQuery.data?.runs ?? [];
  const visibleRuns = useMemo(
    () => (scope === "thread" ? runs.filter((run) => run.originThreadId === threadId) : runs),
    [runs, scope, threadId]);
  const activeRuns = useMemo(() => visibleRuns.filter((run) => ACTIVE.has(run.status)), [visibleRuns]);
  const runId = pickedRunId ?? activeRuns[0]?.runId ?? visibleRuns[0]?.runId ?? null;
  const detail = useWorkflowRunDetail(runId);
  const artifacts = useWorkflowArtifacts(runId);
  const run = detail.data?.run ?? visibleRuns.find((entry) => entry.runId === runId) ?? null;
  const catalog = useWorkflowCatalog({ includeModels: false });
  const actions = useWorkflowActions();

  const graph = detail.data?.run.graph ?? null;
  const executions = useMemo(() => detail.data?.nodes ?? [], [detail.data]);
  const artifactList = useMemo(() => artifacts.data?.artifacts ?? [], [artifacts.data]);
  const pendingGate = useMemo(() => {
    if (!graph) return null;
    for (const execution of executions) {
      if (execution.status !== "awaiting_human") continue;
      const node = graph.nodes.find((candidate) => candidate.id === execution.nodeId);
      if (node?.kind === "human_gate") return { node, visitIndex: execution.visitIndex };
    }
    return null;
  }, [executions, graph]);

  const needsApproval = run?.status === "awaiting_graph_approval";
  const status = statusMeta(run?.status ?? null);
  const openGate = () => {
    setWaiveArtifactId(null);
    setGateOpen(true);
  };

  return (
    <div className="wh-root wh-scroll flex min-w-0 flex-col gap-2 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon name={WORKFLOW_MARK_ICON} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">{run?.title ?? "Workflow Harness"}</span>
        {run ? <Badge variant="outline">{status.label}</Badge> : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant={scope === "thread" ? "secondary" : "outline"} onClick={() => setScope("thread")}>本线程</Button>
        <Button type="button" size="sm" variant={scope === "project" ? "secondary" : "outline"} onClick={() => setScope("project")}>项目全部</Button>
        <Button type="button" size="sm" className="ml-auto" onClick={() => setNewRunOpen(true)}>
          <Icon name={WORKFLOW_SPARKLES_ICON} />新建 / AI 合成
        </Button>
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <Select value={runId ?? ""} onValueChange={setPickedRunId}>
          <SelectTrigger aria-label="选择运行" className={`${SELECT_TRIGGER_CLASS} flex-1`}><SelectValue placeholder="没有运行" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {visibleRuns.map((entry) => <SelectItem key={entry.runId} value={entry.runId}>{entry.title}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button type="button" size="sm" variant="outline"
          onClick={() => navigate.toPluginPanel(PANEL_PATH, runId === null ? {} : { subPath: `run/${runId}` })}>
          完整视图
        </Button>
      </div>

      {runsQuery.loading ? <Skeleton className="h-40 w-full" /> : null}
      {!runsQuery.loading && runId === null ? (
        <EmptyState message={scope === "thread" ? "本线程还没有运行：用「新建 / AI 合成」起一个。" : "这个项目还没有运行。"} />
      ) : null}

      {needsApproval && run ? (
        <Alert>
          <AlertTitle>等待图审批</AlertTitle>
          <AlertDescription className="flex flex-col gap-1.5">
            <Button type="button" size="sm" disabled={actions.pending !== null || graph === null}
              onClick={() => {
                void (async () => {
                  const approved = await actions.approveGraph(run.runId, run.graphHash);
                  if (approved) await actions.start(run.runId);
                })();
              }}>
              <Icon name={WORKFLOW_PLAY_ICON} />批准并启动
            </Button>
            <Button type="button" size="sm" variant="outline"
              onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: `run/${run.runId}` })}>在画布编辑审批 ↗</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {pendingGate ? (
        <Alert>
          <AlertTitle>等待人工：{gateKindLabel(pendingGate.node.gateKind)}</AlertTitle>
          <AlertDescription className="flex flex-col gap-1.5">
            <span className="truncate">{pendingGate.node.label}</span>
            <Button type="button" size="sm" onClick={openGate}>
              <Icon name={WORKFLOW_GATE_ICON} />处理门禁
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {graph ? (
        <div className="rounded-lg border border-border p-2.5">
          <WorkflowStepList graph={graph} executions={executions} onOpenGate={openGate}
            onRetryNode={(node) => {
              if (runId !== null) void actions.retryNode(runId, node.id);
            }}
            onOpenThread={(childThreadId) => navigate.toThread(childThreadId)} />
        </div>
      ) : runId !== null ? (
        <EmptyState message={detail.error ?? "正在读取运行图…"} />
      ) : null}

      <NewRunDialog open={newRunOpen} onOpenChange={setNewRunOpen} projectId={projectId}
        originThreadId={threadId} projects={catalog.data?.projects ?? []} loadingProjects={catalog.loading} actions={actions}
        onDraft={(next) => {
          setPickedRunId(next.runId);
          navigate.toPluginPanel(PANEL_PATH, { subPath: `run/${next.runId}` });
        }} />

      <HumanGateDialog open={gateOpen} onOpenChange={setGateOpen} runId={runId}
        node={pendingGate?.node ?? null} artifacts={artifactList} waiveArtifactId={waiveArtifactId}
        pending={actions.pending !== null} error={actions.error}
        onSubmit={async (input) => {
          if (!runId || !pendingGate) return false;
          return actions.resolveGate({
            runId, nodeId: pendingGate.node.id, visitIndex: pendingGate.visitIndex, decision: input.decision,
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.answers === undefined ? {} : { answers: input.answers }),
          });
        }}
        onWaive={async (artifactId, reason) => {
          if (!runId) return false;
          const result = await actions.waiveArtifact(runId, artifactId, reason);
          if (result) artifacts.refresh();
          return result !== null;
        }} />
    </div>
  );
}
