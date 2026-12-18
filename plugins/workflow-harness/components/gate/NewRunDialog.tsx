import { useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import {
  COMPACT_DIALOG_SHELL_CLASS, CUSTOM_VALUE, EnvironmentSelect, NO_VALUE, PRESET_SCOPE_LABELS,
  ProjectSelect, SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, defaultEnvironmentOf,
  environmentById, projectById,
} from "../ui/catalog-pickers.tsx";
import { WORKFLOW_PLAY_ICON } from "../ui/workflow-glyphs.tsx";
import { inspectEntryPoints } from "../../lib/graph-slice.ts";
import { DEFAULT_GLOBAL_POLICY } from "../../lib/policy.ts";
import { policySnapshot } from "../../hooks/graph-draft.ts";
import type {
  CatalogProjectView, PresetSummary, WorkflowActionState, WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { useWorkflowCatalog, useWorkflowPolicy, useWorkflowPresets } from "../../hooks/use-workflow-data.ts";

/** One unified launcher: pick preset, optional mid-graph entry point, and diff base. */
export interface WorkflowDraft {
  readonly runId: string;
  readonly graph: WorkflowGraphView;
  readonly graphHash: string;
  readonly violations: readonly { readonly code: string; readonly message: string }[];
}

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectId: string | null;
  readonly originThreadId?: string | null;
  readonly projects: readonly CatalogProjectView[];
  readonly loadingProjects?: boolean;
  readonly actions: WorkflowActionState;
  readonly onDraft: (draft: WorkflowDraft) => void;
  readonly initialPresetId?: string | null;
}

const ENTRY_DEFAULT = "__entry__";

/** An OpenSpec pipeline cannot start without naming the change it delivers. */
export function isOpenSpecPreset(preset: PresetSummary | null): boolean {
  return preset !== null && `${preset.id} ${preset.title}`.toLowerCase().includes("openspec");
}

export function NewRunDialog({
  open, onOpenChange, projectId, originThreadId = null, projects,
  loadingProjects = false, actions, onDraft, initialPresetId = null,
}: NewRunDialogProps) {
  const [presetId, setPresetId] = useState<string | null>(null);
  const [startNodeId, setStartNodeId] = useState<string>(ENTRY_DEFAULT);
  const [diffBaseRef, setDiffBaseRef] = useState("");
  const [goal, setGoal] = useState("");
  const [changeId, setChangeId] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [envId, setEnvId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [branch, setBranch] = useState("main");
  const [manual, setManual] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [presetGraph, setPresetGraph] = useState<WorkflowGraphView | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setProject((current) => {
      if (current !== null && projects.some((entry) => entry.id === current)) return current;
      if (projectId !== null && projects.some((entry) => entry.id === projectId)) return projectId;
      return projects[0]?.id ?? projectId;
    });
  }, [open, projectId, projects]);

  const selected = projectById(projects, project);
  const environment = environmentById(selected, envId) ?? defaultEnvironmentOf(selected);

  useEffect(() => {
    if (!open) return;
    if (environment !== null && environment.id !== envId) setEnvId(environment.id);
    if (manual) return;
    setWorkspace(environment?.path ?? "");
    setBranch(environment?.baseBranch ?? "main");
  }, [envId, environment, manual, open]);

  useEffect(() => {
    if (open && (projects.length === 0 || (selected?.environments.length ?? 0) === 0)) setAdvanced(true);
  }, [open, projects.length, selected]);

  const presets = useWorkflowPresets({
    projectKey: selected?.id ?? projectId, repoPath: workspace.trim() || environment?.path });
  const policyQuery = useWorkflowPolicy(selected?.id ?? projectId);

  useEffect(() => {
    if (!open) return;
    const available = presets.data?.presets ?? [];
    setPresetId((current) => {
      if (current !== null && available.some((preset) => preset.id === current)) return current;
      if (initialPresetId !== null && available.some((preset) => preset.id === initialPresetId)) return initialPresetId;
      return available[0]?.id ?? null;
    });
  }, [open, initialPresetId, presets.data]);

  const preset = presets.data?.presets.find((entry) => entry.id === presetId) ?? null;

  useEffect(() => {
    if (!open || preset === null) { setPresetGraph(null); return; }
    let cancelled = false;
    setStartNodeId(ENTRY_DEFAULT);
    void actions.getPreset(preset.id, preset.scope, {
      projectKey: selected?.id ?? projectId, repoPath: workspace.trim() || environment?.path,
    }).then((detail) => { if (!cancelled) setPresetGraph(detail?.graph ?? null); });
    return () => { cancelled = true; };
  }, [actions, environment?.path, open, preset, projectId, selected?.id, workspace]);

  const policy = useMemo(
    () => (policyQuery.data ? policySnapshot(policyQuery.data.effective) : DEFAULT_GLOBAL_POLICY),
    [policyQuery.data],
  );
  const entryReports = useMemo(
    () => (presetGraph ? inspectEntryPoints(presetGraph, policy) : []),
    [policy, presetGraph],
  );
  const pickedReport = startNodeId === ENTRY_DEFAULT
    ? null
    : entryReports.find((entry) => entry.nodeId === startNodeId) ?? null;
  const openspec = isOpenSpecPreset(preset);
  const changes = useWorkflowCatalog(
    {
      ...(selected?.id ? { projectId: selected.id } : {}),
      ...(workspace.trim() ? { repoPath: workspace.trim() } : {}),
      includeModels: false, includeSkills: false, includeOpenSpec: true,
    },
    { enabled: open && openspec && workspace.trim().length > 0 },
  );
  const options = changes.data?.openspecChanges ?? [];
  const busy = actions.pending !== null;

  const start = async () => {
    setError(null);
    if (selected === null) { setError("先选择一个项目"); return; }
    if (!workspace.trim()) { setError("展开高级选项，手填一个 git 仓库或 worktree 路径"); return; }
    if (preset === null) { setError("先选择一个工作流模板"); return; }
    if (openspec && !changeId.trim()) { setError("OpenSpec 模板需要先选定这次要交付的 Change"); return; }
    const runInput = {
      ...(goal.trim() ? { task: goal.trim() } : {}),
      ...(openspec && changeId.trim() ? { changeId: changeId.trim() } : {}),
    };
    const result = await actions.createRun({
      presetId: preset.id, presetScope: preset.scope,
      projectId: selected.id, projectKey: selected.id,
      environmentPath: workspace.trim(), repoPath: workspace.trim(),
      ...(environment !== null ? { environmentId: environment.id } : {}),
      ...(originThreadId ? { originThreadId } : {}),
      ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
      ...(startNodeId !== ENTRY_DEFAULT ? { startFromNodeId: startNodeId } : {}),
      ...(diffBaseRef.trim() ? { diffBaseRef: diffBaseRef.trim() } : {}),
      ...(Object.keys(runInput).length > 0 ? { runInput } : {}),
    });
    if (!result) return;
    onDraft({ runId: result.runId, graph: result.graph, graphHash: result.graphHash, violations: [] });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent compactContentClassName={COMPACT_DIALOG_SHELL_CLASS}
        className="wh-root flex min-h-0 min-w-0 flex-col overflow-hidden md:max-h-[85dvh] sm:max-w-xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>新建运行</DialogTitle>
          <DialogDescription>选模板并按需指定中段起跑节点；创建后先停在画布等你审图与启动。</DialogDescription>
        </DialogHeader>

        <div className="wh-scroll min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <ProjectSelect projects={projects} value={project} onChange={setProject} label="项目" loading={loadingProjects} />
            <EnvironmentSelect project={selected} value={environment?.id ?? null}
              onChange={(next) => { setManual(false); setEnvId(next?.id ?? null); }} />
          </div>

          <div className="min-w-0 space-y-2">
            <Select value={presetId ?? NO_VALUE} onValueChange={(next) => setPresetId(next === NO_VALUE ? null : next)}>
              <SelectTrigger aria-label="工作流模板" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="选择模板" /></SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value={NO_VALUE}>选择模板…</SelectItem>
                {(presets.data?.presets ?? []).map((entry) => (
                  <SelectItem key={`${entry.scope}:${entry.id}`} value={entry.id}>
                    {entry.title} · {PRESET_SCOPE_LABELS[entry.scope].label} · {entry.nodeCount} 步
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {preset?.description ? (
              <p className="text-[11px] leading-4 text-muted-foreground">{preset.description}</p>
            ) : null}

            {presetGraph && entryReports.length > 1 ? (
              <Select value={startNodeId} onValueChange={setStartNodeId}>
                <SelectTrigger aria-label="起始节点" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="从头运行（完整流）" /></SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value={ENTRY_DEFAULT}>从头运行（完整流）</SelectItem>
                  {presetGraph.nodes.filter((node) => node.id !== presetGraph.entryNodeId).map((node) => {
                    const report = entryReports.find((entry) => entry.nodeId === node.id);
                    const disabled = !report?.eligible;
                    return (
                      <SelectItem key={node.id} value={node.id} disabled={disabled}>
                        {disabled ? `不可起点 · ${node.label}` : `中段起跑 · ${node.label}`}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            ) : null}

            {pickedReport?.requiresDiffBase ? (
              <Input value={diffBaseRef} aria-label="Diff 基准引用"
                placeholder="Diff 基准（留空自动取 merge-base，或填 main / HEAD~2 / SHA）"
                onChange={(event) => setDiffBaseRef(event.target.value)} />
            ) : null}

            {openspec ? (
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <Select value={options.includes(changeId) ? changeId : CUSTOM_VALUE}
                  onValueChange={(next) => setChangeId(next === CUSTOM_VALUE ? "" : next)}>
                  <SelectTrigger aria-label="OpenSpec Change" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="选择 Change" /></SelectTrigger>
                  <SelectContent className={SELECT_CONTENT_CLASS}>
                    {options.map((change) => <SelectItem key={change} value={change}>{change}</SelectItem>)}
                    <SelectItem value={CUSTOM_VALUE}>手填 / 新建 Change</SelectItem>
                  </SelectContent>
                </Select>
                <Input value={changeId} aria-label="OpenSpec Change 名称" placeholder="Change 名，例如 add-billing-export"
                  onChange={(event) => setChangeId(event.target.value)} />
              </div>
            ) : null}
          </div>

          <Textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={2}
            aria-label="任务说明" placeholder="可选：一句话说明这次任务目标或前置结论" />

          <Collapsible open={advanced} onOpenChange={setAdvanced}>
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="px-1.5">
                {advanced ? "收起高级选项" : "高级：手动路径或基线分支"}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid min-w-0 grid-cols-1 gap-2 pt-1.5 sm:grid-cols-2">
              <Input value={workspace} aria-label="工作区路径" placeholder="工作区路径"
                onChange={(event) => { setManual(true); setWorkspace(event.target.value); }} />
              <Input value={branch} aria-label="基线分支" placeholder="基线分支"
                onChange={(event) => { setManual(true); setBranch(event.target.value); }} />
            </CollapsibleContent>
          </Collapsible>

          {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
          {actions.error ? <Alert variant="destructive"><AlertDescription>{actions.error}</AlertDescription></Alert> : null}
        </div>

        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="button" disabled={busy} onClick={() => void start()}>
            <Icon name={WORKFLOW_PLAY_ICON} />
            {busy ? "提交中…" : "创建并审批"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
