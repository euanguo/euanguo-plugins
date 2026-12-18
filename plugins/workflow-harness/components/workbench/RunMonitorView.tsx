import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import {
  applySkips, graphToSpec, insertNodeOnEdge, patchNode, policySnapshot, sameGraph, setFanoutEntries,
  type NodePatch,
} from "../../hooks/graph-draft.ts";
import { canDisableNode, disableBlockers, summarizeExecutions } from "../../hooks/dag-layers.ts";
import { statusMeta } from "../graph/node-visuals.ts";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import { validateGraphAgainstPolicy, missingGateTiersForGraph, type PolicyViolation } from "../../lib/policy.ts";
import type { WorkflowGraph } from "../../lib/graph-ir.ts";
import type { GateTier, WritablePresetScope } from "../../lib/domain-types.ts";
import { HumanGateDialog } from "../gate/HumanGateDialog.tsx";
import { PRESET_SCOPE_LABELS, SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS } from "../ui/catalog-pickers.tsx";
import {
  WORKFLOW_GATE_ICON, WORKFLOW_PAUSE_ICON, WORKFLOW_PLAY_ICON, WORKFLOW_RETRY_ICON,
  WORKFLOW_SAVE_ICON, WORKFLOW_STOP_ICON, type WorkflowIconName,
} from "../ui/workflow-glyphs.tsx";
import { NodeInspectorPanel } from "./NodeInspectorPanel.tsx";
import { NodeEditDrawer, WorkbenchDrawer } from "./WorkbenchDrawer.tsx";
import type { InsertPreset } from "../graph/insert-presets.ts";
import {
  useWorkflowActions, useWorkflowArtifacts, useWorkflowPolicy, useWorkflowProfiles,
  useWorkflowRunDetail, type CatalogSkillView, type RunStatusValue, type RunSummary,
  type WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";

/**
 * Space 1 · 运行: the rail, one full-bleed canvas, and an on-demand drawer.
 *
 * In approval the canvas is the editor and the bar above it is the signature:
 * the static policy verdict sits beside the one button that matters. After
 * approval the same canvas streams and the drawer becomes the inspector. There is
 * no second window in this space, and the rail carries no lifecycle buttons to
 * mis-click while scrolling.
 */
export type RunFilter = "all" | "active" | "attention" | "done";

const FILTERS: readonly { readonly value: RunFilter; readonly label: string }[] = [
  { value: "all", label: "全部" }, { value: "active", label: "进行中" },
  { value: "attention", label: "待处理" }, { value: "done", label: "已完成" } ];

const FILTER_STATUS: Record<Exclude<RunFilter, "all">, readonly RunStatusValue[]> = {
  active: ["running", "paused", "blocked"],
  attention: ["awaiting_graph_approval", "awaiting_human", "failed"],
  done: ["succeeded", "cancelled"] };

function runsMatching(runs: readonly RunSummary[], filter: RunFilter): readonly RunSummary[] {
  if (filter === "all") return runs;
  const wanted = FILTER_STATUS[filter];
  return runs.filter((run) => wanted.includes(run.status));
}

interface RunMove { readonly label: string; readonly icon: WorkflowIconName; readonly run: () => Promise<unknown> }

/** The legal operator moves for a status, in one place. */
function runMoves(run: RunSummary, actions: WorkflowActionState): readonly RunMove[] {
  const moves: readonly (RunMove | null)[] = [
    run.status === "running"
      ? { label: "暂停", icon: WORKFLOW_PAUSE_ICON, run: () => actions.pause(run.runId, "operator paused") } : null,
    run.status === "paused" || run.status === "blocked"
      ? { label: "恢复", icon: WORKFLOW_PLAY_ICON, run: () => actions.resume(run.runId) } : null,
    run.status === "running" || run.status === "paused" || run.status === "awaiting_human"
      ? { label: "取消", icon: WORKFLOW_STOP_ICON, run: () => actions.cancel(run.runId, "operator cancelled") } : null,
    run.status === "failed" || run.status === "blocked"
      ? { label: "回滚", icon: WORKFLOW_RETRY_ICON, run: () => actions.rollback(run.runId) } : null ];
  return moves.filter((move): move is RunMove => move !== null);
}

const SCOPES: readonly WritablePresetScope[] = [
  "global", "project_external", "project_repo"];

const GATE_TIER_LABELS: Record<GateTier, string> = {
  fast: "快速门禁", milestone: "里程碑门禁", holdout: "holdout 门禁" };

export interface RunMonitorViewProps {
  readonly runs: readonly RunSummary[];
  readonly runsLoading: boolean;
  readonly runId: string | null;
  readonly onSelectRun: (runId: string) => void;
  readonly filter: RunFilter;
  readonly onFilter: (filter: RunFilter) => void;
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly insertPresets: readonly InsertPreset[];
  readonly skills: readonly CatalogSkillView[];
  readonly projectKey: string | null;
  readonly repoPath: string | null;
}

export function RunMonitorView({
  runs, runsLoading, runId, onSelectRun, filter, onFilter, selectedNodeId, onSelectNode,
  insertPresets, skills, projectKey, repoPath,
}: RunMonitorViewProps) {
  const detail = useWorkflowRunDetail(runId);
  const artifacts = useWorkflowArtifacts(runId);
  const policyQuery = useWorkflowPolicy(projectKey);
  const profilesQuery = useWorkflowProfiles();
  const actions = useWorkflowActions();

  const [edited, setEdited] = useState<WorkflowGraph | null>(null);
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [proofOpen, setProofOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [waiveArtifactId, setWaiveArtifactId] = useState<string | null>(null);

  const run = detail.data?.run ?? runs.find((entry) => entry.runId === runId) ?? null;
  const frozen = detail.data?.run.graph ?? null;
  const approvals = run?.status === "awaiting_graph_approval";
  const executions = useMemo(() => detail.data?.nodes ?? [], [detail.data]);
  const runtime = useMemo(() => summarizeExecutions(executions), [executions]);
  const artifactList = useMemo(() => artifacts.data?.artifacts ?? [], [artifacts.data]);
  const policy = useMemo(
    () => (policyQuery.data ? policySnapshot(policyQuery.data.effective) : null), [policyQuery.data]);

  const base = edited ?? frozen;
  const derived = useMemo(() => (base === null ? null : applySkips(base, skipped)), [base, skipped]);
  const draft = derived?.ok === true ? derived.graph : base;
  const dirty = draft !== null && frozen !== null && !sameGraph(draft, frozen);
  const violations = useMemo<readonly PolicyViolation[]>(
    () => (draft === null || policy === null ? [] : validateGraphAgainstPolicy(draft, policy).violations),
    [draft, policy]);
  const missingGates = useMemo<readonly GateTier[]>(
    () => (draft === null || policy === null ? [] : missingGateTiersForGraph(draft, policy)),
    [draft, policy]);
  const blockers = useMemo(
    () => (base === null || policy === null ? new Map<string, string>() : disableBlockers(base, policy)),
    [base, policy]);
  const gate = useMemo(() => {
    if (draft === null) return null;
    for (const execution of executions) {
      if (execution.status !== "awaiting_human") continue;
      const node = draft.nodes.find((candidate) => candidate.id === execution.nodeId);
      if (node?.kind === "human_gate") return { node, visitIndex: execution.visitIndex };
    }
    return null;
  }, [executions, draft]);

  const selected = draft?.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const seats = selected?.kind === "fanout" && selected.items.kind === "static" ? selected.items.entries : null;
  const busy = actions.pending !== null;
  const status = statusMeta(run?.status ?? null);
  const moves = useMemo(() => (run === null ? [] : runMoves(run, actions)), [run, actions]);
  const blocked = violations.length > 0;

  const applyDraft = (result: ReturnType<typeof patchNode>) => {
    if (!result.ok) {
      setEditError(result.error);
      return;
    }
    setEdited(result.graph);
    setEditError(null);
  };

  const toggleSkip = (nodeId: string) => {
    if (skipped.includes(nodeId)) {
      setSkipped(skipped.filter((id) => id !== nodeId));
      return;
    }
    if (base === null || policy === null) {
      setEditError("策略尚未加载，暂时无法判断这一步能否跳过");
      return;
    }
    const decision = canDisableNode(base, nodeId, policy);
    if (!decision.allowed) {
      setEditError(decision.reason ?? "这一步不能跳过");
      return;
    }
    setSkipped([...skipped, nodeId]);
    setEditError(null);
  };

  const approveAndStart = async () => {
    if (run === null || draft === null) return;
    const approved = await actions.approveGraph(run.runId, run.graphHash, dirty ? draft : undefined);
    if (approved) await actions.start(run.runId);
  };

  const saveAs = async (scope: WritablePresetScope) => {
    if (draft === null) return;
    const saved = await actions.savePreset({
      id: draft.id, title: draft.title, scope, spec: graphToSpec(draft), overwrite: true,
      ...(projectKey === null ? {} : { projectKey }), ...(repoPath === null ? {} : { repoPath }) });
    if (saved) setSaveOpen(false);
  };

  /** Detect this repository's own gate commands and fold in the non-empty tiers. */
  const fillProjectGates = async () => {
    const runProjectId = run?.projectId ?? projectKey;
    if (run === null || !runProjectId) return;
    const detected = await actions.detectGates(run.environmentPath);
    if (!detected) return;
    const current = policyQuery.data?.project ?? {};
    const next = {
      ...current,
      gates: {
        ...(current.gates ?? {}),
        ...(detected.fast.length > 0 ? { fast: detected.fast } : {}),
        ...(detected.milestone.length > 0 ? { milestone: detected.milestone } : {}),
        ...(detected.holdout.length > 0 ? { holdout: detected.holdout } : {}) } };
    const saved = await actions.updatePolicy(runProjectId, next);
    if (saved) policyQuery.refresh();
  };

  const openGate = (artifactId: string | null) => {
    setWaiveArtifactId(artifactId);
    setGateOpen(true);
  };
  const visible = runsMatching(runs, filter);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside className="hidden min-w-0 shrink-0 flex-col border-r border-border md:flex md:w-60">
        <div className="flex min-w-0 flex-wrap gap-1 border-b border-border/70 px-2 py-1.5">
          {FILTERS.map((entry) => (
            <Button key={entry.value} type="button" size="sm" variant={filter === entry.value ? "secondary" : "ghost"}
              className="px-1.5" aria-pressed={filter === entry.value} onClick={() => onFilter(entry.value)}>{entry.label}</Button>
          ))}
        </div>
        <div className="wh-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
          {runsLoading && visible.length === 0 ? <Skeleton className="h-16 w-full" /> : visible.length === 0 ? (
            <EmptyState message={filter === "all" ? "还没有运行。" : "这个筛选下没有运行。"} />
          ) : (
            <ul className="min-w-0 space-y-0.5">
              {visible.map((entry) => {
                const tone = statusMeta(entry.status);
                const active = entry.runId === runId;
                return (
                  <li key={entry.runId} className="min-w-0">
                    <div role="button" tabIndex={0} aria-pressed={active} onClick={() => onSelectRun(entry.runId)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault(); onSelectRun(entry.runId);
                      }}
                      className={`min-w-0 cursor-pointer rounded-md px-2 py-1.5 transition-colors ${active ? "bg-muted" : "hover:bg-muted/60"}`}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className={`size-1.5 shrink-0 rounded-full ${tone.tone.dot}`} aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-xs text-foreground">{entry.title}</span>
                      </span>
                      <span className="mt-0.5 block truncate pl-3 text-[11px] text-subtle-foreground">
                        {tone.label} · {entry.presetScope ? PRESET_SCOPE_LABELS[entry.presetScope].label : "动态"} · v{entry.graphVersion}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-1.5 border-b border-border/70 px-3 py-1.5 md:hidden">
          <Select value={runId ?? ""} onValueChange={onSelectRun}>
            <SelectTrigger aria-label="切换运行" className={`${SELECT_TRIGGER_CLASS} flex-1`}><SelectValue placeholder="选择运行" /></SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {visible.map((entry) => (
                <SelectItem key={entry.runId} value={entry.runId}>
                  {entry.title} · {statusMeta(entry.status).label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" size="sm" variant={filter === "attention" ? "secondary" : "outline"}
            onClick={() => onFilter(filter === "attention" ? "all" : "attention")}>
            {filter === "attention" ? "全部" : "待处理"}
          </Button>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border/70 bg-card/80 px-3 py-2 backdrop-blur sm:px-4">
          <span className="min-w-0 truncate text-xs font-semibold text-foreground">{run?.title ?? "选择一个运行"}</span>
          {run ? <Badge variant="outline" className="shrink-0">{status.label}</Badge> : null}
          {run?.presetScope ? (
            <Badge variant="secondary" className="shrink-0">{PRESET_SCOPE_LABELS[run.presetScope].label}</Badge>
          ) : null}
          {run?.runInput?.["_midGraph"] === true ? (
            <Badge variant="outline" className="shrink-0">
              中段起跑 · 跳 {typeof run.runInput["_prunedCount"] === "number" ? run.runInput["_prunedCount"] : 0} 步
            </Badge>
          ) : null}
          {dirty ? <Badge variant="secondary" className="shrink-0">已热改</Badge> : null}
          {draft?.description ? (
            <p className="min-w-0 basis-full truncate text-[11px] text-muted-foreground" title={draft.description}>{draft.description}</p>
          ) : null}

          <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5 sm:ml-auto sm:w-auto sm:justify-end"> {approvals ? (
              <>
                <Button type="button" size="sm" variant="ghost" aria-expanded={proofOpen}
                  onClick={() => setProofOpen(!proofOpen)}>
                  <span className={`size-1.5 rounded-full ${blocked ? "bg-destructive" : "bg-emerald-500"}`} aria-hidden />
                  <span className={blocked ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"}>
                    {blocked ? `${violations.length} 条策略违规` : "通过策略校验"}
                  </span>
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy || draft === null}
                  aria-expanded={saveOpen} onClick={() => setSaveOpen(!saveOpen)}>
                  <Icon name={WORKFLOW_SAVE_ICON} />另存为预设
                </Button>
                <Button type="button" size="sm" disabled={busy || draft === null || blocked} onClick={() => void approveAndStart()}>
                  <Icon name={WORKFLOW_PLAY_ICON} />
                  {busy ? "提交中…" : dirty ? "应用修改并启动" : "批准并启动"}
                </Button> </>
            ) : (
              <>
                {gate ? (
                  <Button type="button" size="sm" variant="secondary" onClick={() => openGate(null)}>
                    <Icon name={WORKFLOW_GATE_ICON} />处理门禁 · {gate.node.label}
                  </Button>
                ) : null} {moves.map((move) => (
                  <Button key={move.label} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void move.run()}>
                    <Icon name={move.icon} />{move.label}
                  </Button>
                ))} </>
            )}
          </div>

          {approvals && missingGates.length > 0 ? (
            <Alert className="min-w-0 basis-full border-amber-500/40 bg-amber-500/10 py-1.5">
              <AlertDescription className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-amber-800 dark:text-amber-200">
                <span className="min-w-0 flex-1 break-words">
                  项目门禁未配置：{missingGates.map((tier) => GATE_TIER_LABELS[tier]).join("、")}。批准的图会在这些门禁上直接失败。
                </span>
                <Button type="button" size="sm" variant="outline" disabled={busy}
                  onClick={() => void fillProjectGates()}>
                  自动探测并填入项目门禁
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {proofOpen || blocked ? (
            <ul className="min-w-0 basis-full space-y-0.5">
              {blocked ? violations.slice(0, 8).map((violation) => (
                <li key={`${violation.code}:${violation.message}`} className="break-words text-[11px] text-destructive">
                  <span className="font-mono">{violation.code}</span>
                  {violation.message}
                </li>
              )) : <li className="text-[11px] text-subtle-foreground">这张图满足当前全部静态策略。</li>}
            </ul>
          ) : null} {saveOpen ? (
            <div className="flex min-w-0 basis-full flex-wrap items-center gap-1.5"> {SCOPES.map((scope) => (
                <Button key={scope} type="button" size="sm" variant="outline" disabled={busy}
                  onClick={() => void saveAs(scope)}>{PRESET_SCOPE_LABELS[scope].label}</Button>
              ))}
            </div>
          ) : null}
        </div>

        {detail.error || actions.error ? (
          <Alert className="mx-3 mt-2" variant="destructive">
            <AlertDescription>{detail.error ?? actions.error}</AlertDescription>
            </Alert>
        ) : null}

        <div className="relative flex min-h-[22rem] min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col p-2 sm:p-3">
            {draft === null ? ( detail.loading || runsLoading ? <Skeleton className="h-full w-full" />
                : <EmptyState message={runId === null ? "左侧选一个运行，或回到「运行」新建一个。" : "正在读取运行图…"} />
            ) : (
              <WorkflowDagCanvas graph={draft} runtimeByNode={runtime}
                blockedReasons={approvals ? blockers : undefined}
                selectedNodeId={selectedNodeId} onSelectNode={onSelectNode} surface="workbench"
                heightClassName="min-h-0 flex-1" editable={approvals} insertPresets={insertPresets}
                defaultProfile={profilesQuery.data?.profiles[0]?.id ?? "coder_standard"}
                onInsertOnEdge={(edge, node) => {
                  if (base === null) return;
                  const result = insertNodeOnEdge(base, edge, node);
                  applyDraft(result);
                  if (result.ok) onSelectNode(node.id);
                }} />
            )}
          </div>

          {selected ? (
            <WorkbenchDrawer title={selected.label} subtitle={`${selected.kind} · ${selected.id}`}
              onClose={() => onSelectNode(null)}> {approvals ? (
                <NodeEditDrawer node={selected} skipped={skipped.includes(selected.id)}
                  blocker={blockers.get(selected.id) ?? null} onToggleSkip={() => toggleSkip(selected.id)}
                  profiles={profilesQuery.data?.profiles ?? []} skills={skills}
                  onPatch={(patch: NodePatch) => {
                    if (base !== null) applyDraft(patchNode(base, selected.id, patch));
                  }} seats={seats}
                  onSeats={(entries) => {
                    if (base !== null) applyDraft(setFanoutEntries(base, selected.id, entries)); }}
                  violations={violations} editError={editError} />
              ) : (
                <NodeInspectorPanel runId={runId} nodeId={selected.id} graphNodes={draft?.nodes ?? []}
                  executions={executions} artifacts={artifactList} actions={actions}
                  onOpenGate={() => openGate(null)} onWaive={openGate} />
              )}
            </WorkbenchDrawer>
          ) : null}
        </div>
      </section>

      <HumanGateDialog open={gateOpen} onOpenChange={
        setGateOpen} runId={runId}
        node={gate?.node ?? null} artifacts={artifactList} waiveArtifactId={waiveArtifactId}
        pending={busy} error={actions.error} onSubmit={async (input) => {
          if (runId === null || !gate) return false;
          return actions.resolveGate({
            runId, nodeId: gate.node.id, visitIndex: gate.visitIndex, decision: input.decision,
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.answers === undefined ? {} : { answers: input.answers }) });
        }} onWaive={async (artifactId, reason) => {
          if (runId === null) return false;
          const result = await actions.waiveArtifact(runId, artifactId, reason);
          if (result) artifacts.refresh();
          return result !== null;
        }} />
      </div>
  );
}
