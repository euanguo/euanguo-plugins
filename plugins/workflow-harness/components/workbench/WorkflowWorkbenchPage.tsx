import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import {
  experimental_useEnvironment,
  experimental_useThread,
  useBbContext,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { GraphApprovalDialog, type GraphApprovalTarget } from "../gate/GraphApprovalDialog.tsx";
import { HumanGateDialog } from "../gate/HumanGateDialog.tsx";
import { NewRunDialog, type SynthesizedDraft } from "../gate/NewRunDialog.tsx";
import { summarizeExecutions } from "../graph/dag-layers.ts";
import { policySnapshot } from "../graph/graph-draft.ts";
import { statusMeta } from "../graph/node-visuals.ts";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import {
  WORKFLOW_GATE_ICON,
  WORKFLOW_PAUSE_ICON,
  WORKFLOW_PLAY_ICON,
  WORKFLOW_RETRY_ICON,
  WORKFLOW_SPARKLES_ICON,
  WORKFLOW_STOP_ICON,
  type WorkflowIconName,
} from "../ui/workflow-glyphs.tsx";
import {
  graphForDynamicRun,
  rememberDynamicGraph,
  useWorkflowActions,
  useWorkflowArtifacts,
  useWorkflowPolicy,
  useWorkflowPreset,
  useWorkflowPresets,
  useWorkflowProfiles,
  useWorkflowRunDetail,
  useWorkflowRuns,
  type RunStatusValue,
  type RunSummary,
  type WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { NodeInspectorPanel } from "./NodeInspectorPanel.tsx";

/**
 * The full `/workflow-harness` page: run strip, live canvas, node inspector, and
 * one callout per thing that is waiting on a person. The route carries the run
 * id (`run/<id>`) so a deep link and browser Back both work.
 */

const PANEL_PATH = "workflow-harness";

const DYNAMIC_GRAPH_NOTE =
  "这条运行是动态合成的：图只冻结在服务器快照里，当前读取契约只回传 preset 图。重新合成一次即可在画布上看到它。";

const STATUS_FILTERS: readonly { value: "all" | RunStatusValue; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "awaiting_graph_approval", label: "待图审批" },
  { value: "running", label: "运行中" },
  { value: "awaiting_human", label: "等待人工" },
  { value: "paused", label: "已暂停" },
  { value: "blocked", label: "阻塞" },
  { value: "failed", label: "失败" },
  { value: "succeeded", label: "已完成" },
];

function runIdFromSubPath(subPath: string): string | null {
  const segments = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  return segments[0] === "run" && segments[1] ? segments[1] : null;
}

interface RunControl {
  readonly label: string;
  readonly icon: WorkflowIconName;
  readonly run: () => Promise<unknown>;
}

/** The legal operator moves for a run status, in one place. */
function runControls(
  run: RunSummary,
  actions: WorkflowActionState,
): readonly RunControl[] {
  const controls: (RunControl | null)[] = [
    run.status === "running"
      ? { label: "暂停", icon: WORKFLOW_PAUSE_ICON, run: () => actions.pause(run.runId, "operator paused") }
      : null,
    run.status === "paused" || run.status === "blocked"
      ? { label: "恢复", icon: WORKFLOW_PLAY_ICON, run: () => actions.resume(run.runId) }
      : null,
    run.status === "running" || run.status === "paused" || run.status === "awaiting_human"
      ? { label: "取消", icon: WORKFLOW_STOP_ICON, run: () => actions.cancel(run.runId, "operator cancelled") }
      : null,
    run.status === "failed" || run.status === "blocked"
      ? { label: "回滚", icon: WORKFLOW_RETRY_ICON, run: () => actions.rollback(run.runId) }
      : null,
  ];
  return controls.filter((control): control is RunControl => control !== null);
}

export function WorkflowWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const projectId = context.projectId;
  const threadState = experimental_useThread(context.threadId ?? "");
  const environmentId =
    threadState.status === "ready" ? (threadState.thread.environmentId ?? "") : "";
  const environmentState = experimental_useEnvironment(environmentId);
  const environment = environmentState.status === "ready" ? environmentState.environment : null;

  const [statusFilter, setStatusFilter] = useState<"all" | RunStatusValue>("all");
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [gateSelection, setGateSelection] = useState<{ nodeId: string; visitIndex?: number } | null>(null);
  const [waiveArtifactId, setWaiveArtifactId] = useState<string | null>(null);
  const [synthesized, setSynthesized] = useState<SynthesizedDraft | null>(null);

  const runsQuery = useWorkflowRuns({
    ...(projectId === null ? {} : { projectId }),
    ...(statusFilter === "all" ? {} : { status: statusFilter }),
    limit: 40,
  });
  const runs = runsQuery.data?.runs ?? [];
  const runId = pickedRunId ?? runIdFromSubPath(subPath) ?? runs[0]?.runId ?? null;
  const detail = useWorkflowRunDetail(runId);
  const artifacts = useWorkflowArtifacts(runId);
  const run = detail.data?.run ?? runs.find((entry) => entry.runId === runId) ?? null;
  const preset = useWorkflowPreset(run?.presetId ?? null);
  const policyQuery = useWorkflowPolicy(projectId);
  const profilesQuery = useWorkflowProfiles();
  const presetsQuery = useWorkflowPresets(projectId);
  const actions = useWorkflowActions();

  const dynamicGraph = graphForDynamicRun(runId);
  const graph = dynamicGraph ?? preset.data?.preset.graph ?? null;
  const executions = useMemo(() => detail.data?.nodes ?? [], [detail.data]);
  const runtime = useMemo(() => summarizeExecutions(executions), [executions]);

  const pendingGate = useMemo(() => {
    if (!graph) return null;
    for (const execution of executions) {
      if (execution.status !== "awaiting_human") continue;
      const node = graph.nodes.find((candidate) => candidate.id === execution.nodeId);
      if (node?.kind === "human_gate") return { node, visitIndex: execution.visitIndex };
    }
    return null;
  }, [executions, graph]);

  const artifactList = useMemo(() => artifacts.data?.artifacts ?? [], [artifacts.data]);
  const needsApproval = run?.status === "awaiting_graph_approval";
  const runTarget: GraphApprovalTarget | null =
    run && graph && needsApproval
      ? {
          runId: run.runId,
          graphHash: run.graphHash,
          title: run.title,
          presetScope: run.presetScope,
          graph,
        }
      : null;
  /** A just-synthesized draft has its hash in hand before `run.status` lands. */
  const approvalTarget: GraphApprovalTarget | null =
    synthesized && synthesized.runId === runId
      ? {
          runId: synthesized.runId,
          graphHash: synthesized.graphHash,
          title: run?.title ?? synthesized.graph.title,
          presetScope: "dynamic",
          graph: synthesized.graph,
        }
      : runTarget;
  const gateNode =
    graph && gateSelection
      ? (graph.nodes.find((candidate) => candidate.id === gateSelection.nodeId) ?? null)
      : null;

  const selectRun = (nextRunId: string) => {
    setPickedRunId(nextRunId);
    setSelectedNodeId(null);
    navigate.toPluginPanel(PANEL_PATH, { subPath: `run/${nextRunId}` });
  };

  const openGate = (nodeId: string, visitIndex: number | undefined) => {
    setGateSelection({ nodeId, ...(visitIndex === undefined ? {} : { visitIndex }) });
    setWaiveArtifactId(null);
    setGateOpen(true);
  };

  const onSynthesized = (draft: SynthesizedDraft) => {
    rememberDynamicGraph(draft.runId, draft.graph);
    setSynthesized(draft);
    setPickedRunId(draft.runId);
    setApprovalOpen(true);
    navigate.toPluginPanel(PANEL_PATH, { subPath: `run/${draft.runId}` });
  };

  const status = statusMeta(run?.status ?? null);

  return (
    <div className="@container mx-auto flex w-full max-w-[84rem] min-w-0 flex-col gap-3 p-4">
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-foreground">Workflow Harness</h1>
        {run ? <Badge variant="outline">{status.label}</Badge> : null}
        {run?.presetScope ? <Badge variant="secondary">{run.presetScope}</Badge> : null}
        {detail.refreshing || runsQuery.refreshing ? (
          <Badge variant="outline">同步中…</Badge>
        ) : null}
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={() => setNewRunOpen(true)}>
            <Icon name={WORKFLOW_SPARKLES_ICON} />
            新建 / AI 合成
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              runsQuery.refresh();
              detail.refresh();
              artifacts.refresh();
            }}
          >
            <Icon name={WORKFLOW_RETRY_ICON} />
            刷新
          </Button>
        </div>
      </header>

      {needsApproval ? (
        <Alert>
          <AlertTitle>这张图在等待你审批</AlertTitle>
          <AlertDescription className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">
              在画布上热改参数、跳过可选节点、另存为预设，然后批准冻结图 hash 并开始运行。
            </span>
            <Button
              type="button"
              size="sm"
              disabled={approvalTarget === null}
              onClick={() => setApprovalOpen(true)}
            >
              <Icon name={WORKFLOW_PLAY_ICON} />
              打开图审批
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {pendingGate ? (
        <Alert>
          <AlertTitle>有人在等一个真实人类决定</AlertTitle>
          <AlertDescription className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1">
              {pendingGate.node.label}（{pendingGate.node.gateKind} · {pendingGate.node.policy}）
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => openGate(pendingGate.node.id, pendingGate.visitIndex)}
            >
              <Icon name={WORKFLOW_GATE_ICON} />
              处理门禁
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid min-w-0 gap-3 @min-[48rem]:grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-2">
          <Select
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as "all" | RunStatusValue)}
          >
            <SelectTrigger aria-label="按状态筛选">
              <SelectValue placeholder="全部状态" />
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {runsQuery.loading ? (
            <Skeleton className="h-24 w-full" />
          ) : runs.length === 0 ? (
            <EmptyState message="还没有运行。用「新建 / AI 合成」生成第一张图。" />
          ) : (
            <ul className="min-w-0 space-y-1">
              {runs.map((entry) => {
                const entryStatus = statusMeta(entry.status);
                return (
                  <li key={entry.runId} className="min-w-0">
                    <Button
                      type="button"
                      variant={entry.runId === runId ? "secondary" : "ghost"}
                      className="h-auto w-full min-w-0 flex-col items-start gap-1 px-2 py-1.5"
                      onClick={() => selectRun(entry.runId)}
                    >
                      <span className="flex w-full min-w-0 items-center gap-1.5">
                        <span className={`size-1.5 shrink-0 rounded-full ${entryStatus.tone.dot}`} aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-left text-xs">{entry.title}</span>
                      </span>
                      <span className="w-full truncate text-left text-[11px] text-subtle-foreground">
                        {entryStatus.label} · {entry.presetScope ?? "dynamic"} · v{entry.graphVersion}
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}

          {run ? (
            <div className="flex min-w-0 flex-wrap gap-1.5 pt-1">
              {runControls(run, actions).map((control) => (
                <Button
                  key={control.label}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={actions.pending !== null}
                  onClick={() => void control.run()}
                >
                  <Icon name={control.icon} />
                  {control.label}
                </Button>
              ))}
            </div>
          ) : null}
        </aside>

        <section className="min-w-0 space-y-3">
          {detail.error ? (
            <Alert variant="destructive">
              <AlertDescription>{detail.error}</AlertDescription>
            </Alert>
          ) : null}
          {actions.error ? (
            <Alert variant="destructive">
              <AlertDescription>{actions.error}</AlertDescription>
            </Alert>
          ) : null}

          {graph === null ? (
            <div className="rounded-lg border border-border p-4">
              {run === null ? (
                <EmptyState message="左侧选择一个运行，或新建一个。" />
              ) : (
                <EmptyState message={preset.error ?? DYNAMIC_GRAPH_NOTE} />
              )}
            </div>
          ) : (
            <div className="grid min-w-0 gap-3 @min-[64rem]:grid-cols-[minmax(0,1fr)_21rem]">
              <div className="min-w-0 rounded-lg border border-border p-3">
                <WorkflowDagCanvas graph={graph} runtimeByNode={runtime} selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId} />
              </div>
              <NodeInspectorPanel
                runId={runId}
                nodeId={selectedNodeId}
                graphNodes={graph.nodes}
                executions={executions}
                artifacts={artifactList}
                actions={actions}
                onOpenGate={openGate}
                onWaive={(artifactId) => {
                  setWaiveArtifactId(artifactId);
                  setGateSelection(null);
                  setGateOpen(true);
                }}
              />
            </div>
          )}
        </section>
      </div>

      <NewRunDialog
        open={newRunOpen}
        onOpenChange={setNewRunOpen}
        projectId={projectId}
        environmentPath={environment?.path ?? ""}
        baseBranch={environment?.baseBranch ?? "main"}
        presets={presetsQuery.data?.presets ?? []}
        loadingPresets={presetsQuery.loading}
        actions={actions}
        onSynthesized={onSynthesized}
      />

      <GraphApprovalDialog
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        target={approvalTarget}
        policy={policyQuery.data ? policySnapshot(policyQuery.data.effective) : null}
        profiles={profilesQuery.data?.profiles ?? []}
        actions={actions}
        onApproved={() => {
          setSynthesized(null);
          setApprovalOpen(false);
        }}
      />

      <HumanGateDialog
        open={gateOpen}
        onOpenChange={setGateOpen}
        runId={runId}
        node={gateNode?.kind === "human_gate" ? gateNode : null}
        artifacts={artifactList}
        waiveArtifactId={waiveArtifactId}
        pending={actions.pending !== null}
        error={actions.error}
        onSubmit={async (input) => {
          if (!runId || !gateSelection) return false;
          return actions.resolveGate({
            runId,
            nodeId: gateSelection.nodeId,
            visitIndex: gateSelection.visitIndex,
            decision: input.decision,
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.answers === undefined ? {} : { answers: input.answers }),
          });
        }}
        onWaive={async (artifactId, reason) => {
          if (!runId) return false;
          const result = await actions.waiveArtifact(runId, artifactId, reason);
          if (result) artifacts.refresh();
          return result !== null;
        }}
      />
    </div>
  );
}
