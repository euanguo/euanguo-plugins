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
  useBbContext,
  useBbNavigate,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { GraphApprovalDialog, type GraphApprovalTarget } from "../gate/GraphApprovalDialog.tsx";
import { HumanGateDialog } from "../gate/HumanGateDialog.tsx";
import { summarizeExecutions } from "../graph/dag-layers.ts";
import { policySnapshot } from "../graph/graph-draft.ts";
import { statusMeta } from "../graph/node-visuals.ts";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import {
  WORKFLOW_GATE_ICON,
  WORKFLOW_MARK_ICON,
  WORKFLOW_PLAY_ICON,
} from "../ui/workflow-glyphs.tsx";
import {
  graphForDynamicRun,
  useWorkflowActions,
  useWorkflowArtifacts,
  useWorkflowPolicy,
  useWorkflowPreset,
  useWorkflowProfiles,
  useWorkflowRunDetail,
  useWorkflowRuns,
} from "../../hooks/use-workflow-data.ts";

/**
 * The 360px-wide thread panel: the project's active run, its compact canvas, and
 * whatever is waiting on a person right now.
 *
 * A run summary does not expose `originThreadId`, so the panel cannot claim to
 * be bound to this thread; it says which run it is showing and links to the full
 * workbench instead of guessing.
 */

const PANEL_PATH = "workflow-harness";
const ACTIVE = new Set(["awaiting_graph_approval", "running", "awaiting_human", "paused", "blocked"]);

export function WorkflowThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const projectId = context.projectId;
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [waiveArtifactId, setWaiveArtifactId] = useState<string | null>(null);

  const runsQuery = useWorkflowRuns({
    ...(projectId === null ? {} : { projectId }),
    limit: 20,
  });
  const runs = runsQuery.data?.runs ?? [];
  const activeRuns = useMemo(() => runs.filter((run) => ACTIVE.has(run.status)), [runs]);
  const runId = pickedRunId ?? activeRuns[0]?.runId ?? runs[0]?.runId ?? null;
  const detail = useWorkflowRunDetail(runId);
  const artifacts = useWorkflowArtifacts(runId);
  const run = detail.data?.run ?? runs.find((entry) => entry.runId === runId) ?? null;
  const preset = useWorkflowPreset(run?.presetId ?? null);
  const policyQuery = useWorkflowPolicy(projectId);
  const profilesQuery = useWorkflowProfiles();
  const actions = useWorkflowActions();

  const graph = graphForDynamicRun(runId) ?? preset.data?.preset.graph ?? null;
  const executions = useMemo(() => detail.data?.nodes ?? [], [detail.data]);
  const runtime = useMemo(() => summarizeExecutions(executions), [executions]);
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
  const approvalTarget: GraphApprovalTarget | null =
    run && graph && needsApproval
      ? {
          runId: run.runId,
          graphHash: run.graphHash,
          title: run.title,
          presetScope: run.presetScope,
          graph,
        }
      : null;
  const status = statusMeta(run?.status ?? null);

  return (
    <div className="flex min-w-0 flex-col gap-2 p-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon name={WORKFLOW_MARK_ICON} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {run?.title ?? "Workflow Harness"}
        </span>
        {run ? <Badge variant="outline">{status.label}</Badge> : null}
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <Select
          value={runId ?? ""}
          onValueChange={(value) => {
            setPickedRunId(value);
            setSelectedNodeId(null);
          }}
        >
          <SelectTrigger aria-label="选择运行" className="min-w-0 flex-1">
            <SelectValue placeholder="没有运行" />
          </SelectTrigger>
          <SelectContent>
            {runs.map((entry) => (
              <SelectItem key={entry.runId} value={entry.runId}>
                {entry.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() =>
            navigate.toPluginPanel(PANEL_PATH, {
              ...(runId === null ? {} : { subPath: `run/${runId}` }),
            })
          }
        >
          完整视图
        </Button>
      </div>

      <p className="text-[11px] leading-4 text-subtle-foreground">
        运行摘要没有暴露 originThreadId，所以这里按项目最近活跃运行展示，而不是声称绑定到线程 {threadId.slice(0, 8)}…
      </p>

      {runsQuery.loading ? (
        <Skeleton className="h-40 w-full" />
      ) : runId === null ? (
        <EmptyState message="这个项目还没有运行。到完整视图里新建或 AI 合成一张图。" />
      ) : null}

      {needsApproval ? (
        <Alert>
          <AlertTitle>等待图审批</AlertTitle>
          <AlertDescription className="flex flex-col gap-1.5">
            <span>批准前可以在画布上热改参数或另存为预设。</span>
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
          <AlertTitle>等待人工：{pendingGate.node.gateKind}</AlertTitle>
          <AlertDescription className="flex flex-col gap-1.5">
            <span className="truncate">{pendingGate.node.label}</span>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setWaiveArtifactId(null);
                setGateOpen(true);
              }}
            >
              <Icon name={WORKFLOW_GATE_ICON} />
              处理门禁
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {graph ? (
        <div className="rounded-lg border border-border p-2">
          <WorkflowDagCanvas graph={graph} runtimeByNode={runtime} selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId} compact />
        </div>
      ) : runId !== null ? (
        <EmptyState message={ preset.error ?? "动态合成的图不在读取契约里；重新合成一次即可在这个面板看到画布。" } />
      ) : null}

      <GraphApprovalDialog
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        target={approvalTarget}
        policy={policyQuery.data ? policySnapshot(policyQuery.data.effective) : null}
        profiles={profilesQuery.data?.profiles ?? []}
        actions={actions}
        onApproved={() => setApprovalOpen(false)}
      />

      <HumanGateDialog
        open={gateOpen}
        onOpenChange={setGateOpen}
        runId={runId}
        node={pendingGate?.node ?? null}
        artifacts={artifactList}
        waiveArtifactId={waiveArtifactId}
        pending={actions.pending !== null}
        error={actions.error}
        onSubmit={async (input) => {
          if (!runId || !pendingGate) return false;
          return actions.resolveGate({
            runId,
            nodeId: pendingGate.node.id,
            visitIndex: pendingGate.visitIndex,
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
