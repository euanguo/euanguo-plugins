import { useEffect, useState } from "react";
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
  CUSTOM_VALUE, EnvironmentSelect, NO_VALUE, PRESET_SCOPE_LABELS, ProjectSelect, defaultEnvironmentOf,
  environmentById, projectById,
} from "../ui/catalog-pickers.tsx";
import { WORKFLOW_PLAY_ICON, WORKFLOW_SPARKLES_ICON } from "../ui/workflow-glyphs.tsx";
import type { SkeletonId } from "../../lib/compile-spec.ts";
import type {
  CatalogProjectView, PresetSummary, WorkflowActionState, WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { useWorkflowCatalog, useWorkflowPresets } from "../../hooks/use-workflow-data.ts";

/**
 * One lean launcher, no second dialog.
 *
 */
export interface WorkflowDraft {
  readonly runId: string;
  readonly graph: WorkflowGraphView;
  readonly graphHash: string;
  readonly violations: readonly { readonly code: string; readonly message: string }[];
}

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Preferred project; the first live BB project when absent or unknown. */
  readonly projectId: string | null;
  readonly originThreadId?: string | null;
  readonly projects: readonly CatalogProjectView[];
  readonly loadingProjects?: boolean;
  readonly actions: WorkflowActionState;
  readonly onDraft: (draft: WorkflowDraft) => void;
  /** Opens with this template already picked (a Workbench gallery card). */
  readonly initialPresetId?: string | null;
}

const SKELETONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "auto", label: "自动挑选最合适的骨架" },
  { value: "tdd_fix", label: "复现 → 修复 → 门禁 → 评审" },
  { value: "arena_interrogate", label: "多候选方案 + 宿主仲裁" },
  { value: "parallel_research", label: "只读并行调研" },
  { value: "openspec_delivery", label: "OpenSpec 多波交付" } ];

/** An OpenSpec pipeline cannot start without naming the change it delivers. */
export function isOpenSpecPreset(preset: PresetSummary | null): boolean {
  return preset !== null && `${preset.id} ${preset.title}`.toLowerCase().includes("openspec");
}

export function NewRunDialog({
  open, onOpenChange, projectId, originThreadId = null, projects,
  loadingProjects = false, actions, onDraft, initialPresetId = null,
}: NewRunDialogProps) {
  const [mode, setMode] = useState<"preset" | "ai">("preset");
  const [presetId, setPresetId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [changeId, setChangeId] = useState("");
  const [skeleton, setSkeleton] = useState("auto");
  const [project, setProject] = useState<string | null>(null);
  const [envId, setEnvId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [branch, setBranch] = useState("main");
  const [manual, setManual] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The first live project (or the caller's) wins; a project that vanished from
  // the catalog is replaced instead of leaving a dead selection behind.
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

  // Only a workspace-less BB needs the manual path fields up front.
  useEffect(() => {
    if (open && (projects.length === 0 || (selected?.environments.length ?? 0) === 0)) setAdvanced(true);
  }, [open, projects.length, selected]);

  const presets = useWorkflowPresets({
    projectKey: selected?.id ?? projectId, repoPath: workspace.trim() || environment?.path });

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
  const openspec = isOpenSpecPreset(preset);
  const changes = useWorkflowCatalog( {
      ...(selected?.id ? { projectId: selected.id } : {}),
      ...(workspace.trim() ? { repoPath: workspace.trim() } : {}),
      includeModels: false, includeSkills: false, includeOpenSpec: true },
    { enabled: open && openspec && workspace.trim().length > 0 });
  const options = changes.data?.openspecChanges ?? [];
  const busy = actions.pending !== null;

  const common = () => ({ ...(selected ? { projectId: selected.id, projectKey: selected.id } : {}),
    ...(workspace.trim() ? { environmentPath: workspace.trim(), repoPath: workspace.trim() } : {}),
    ...(environment !== null ? { environmentId: environment.id } : {}),
    ...(originThreadId ? { originThreadId } : {}),
    ...(branch.trim() ? { baseBranch: branch.trim() } : {}) });

  /** Refuse loudly and return `false`, so the button handler stays a one-liner. */
  const ready = (): boolean => {
    setError(null);
    if (selected === null) setError("先选择一个项目");
    else if (!workspace.trim()) setError("展开高级选项，手填一个 git 仓库或 worktree 路径");
    else return true;
    return false;
  };

  const start = async () => {
    if (!ready()) return;
    if (preset === null) {
      setError("先选择一个工作流模板");
      return;
    }
    if (openspec && !changeId.trim()) {
      setError("OpenSpec 模板需要先选定这次要交付的 Change");
      return;
    }
    const runInput = {
      ...(goal.trim() ? { task: goal.trim() } : {}),
      ...(openspec && changeId.trim() ? { changeId: changeId.trim() } : {}) };
    const result = await actions.createRun({ presetId: preset.id, presetScope: preset.scope, ...common(),
      ...(Object.keys(runInput).length > 0 ? { runInput } : {}) });
    if (!result) return;
    onDraft({ runId: result.runId, graph: result.graph, graphHash: result.graphHash, violations: [] });
    onOpenChange(false);
  };

  const draft = async () => {
    if (!ready() || selected === null) return;
    if (!goal.trim()) {
      setError("写下这次要达成的目标，起草才有依据");
      return;
    }
    const result = await actions.synthesize({
      projectId: selected.id, environmentPath: workspace.trim(), request: goal.trim(),
      ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
      ...(skeleton === "auto" ? {} : { skeletonId: skeleton as SkeletonId }) });
    if (!result) return;
    onDraft(result);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="wh-root flex max-h-[86dvh] min-w-0 flex-col overflow-hidden sm:max-w-xl">
        <DialogHeader className="shrink-0">
      <DialogTitle>新建运行</DialogTitle>
          <DialogDescription>选一个模板或让宿主起草一张图；两者都会先停在画布上等你审批。</DialogDescription>
          </DialogHeader>

        <div className="wh-scroll min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <ProjectSelect projects={projects} value={project} onChange={
              setProject} label="项目" loading={loadingProjects} />
            <EnvironmentSelect project={selected} value={environment?.id ?? null}
              onChange={(next) => {
                setManual(false); setEnvId(next?.id ?? null); }} />
              </div>

          <div className="grid grid-cols-2 gap-1">
            <Button type="button" size="sm" variant={mode === "preset" ? "secondary" : "ghost"}
              aria-pressed={mode === "preset"} onClick={() => setMode("preset")}>用模板</Button>
            <Button type="button" size="sm" variant={mode === "ai" ? "secondary" : "ghost"}
              aria-pressed={mode === "ai"} onClick={() => setMode("ai")}>
            <Icon name={WORKFLOW_SPARKLES_ICON} />AI 起草
            </Button>
          </div>

          {mode === "preset" ? (
            <div className="min-w-0 space-y-2">
              <Select value={presetId ?? NO_VALUE} onValueChange={(next) => setPresetId(next === NO_VALUE ? null : next)}>
                <SelectTrigger aria-label="工作流模板"><SelectValue placeholder="选择模板" /></SelectTrigger>
                <SelectContent>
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
              ) : null} {openspec ? (
                <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                  <Select value={options.includes(changeId) ? changeId : CUSTOM_VALUE}
                    onValueChange={(next) => setChangeId(next === CUSTOM_VALUE ? "" : next)}>
                    <SelectTrigger aria-label="OpenSpec Change"><SelectValue placeholder="选择 Change" /></SelectTrigger>
                    <SelectContent>
                      {options.map((change) =>
                    <SelectItem key={change} value={change}>{change}</SelectItem>)}
                      <SelectItem value={CUSTOM_VALUE}>手填 / 新建 Change</SelectItem>
                      </SelectContent>
                  </Select>
                  <Input value={changeId} aria-label="OpenSpec Change 名称" placeholder="Change 名，例如 add-billing-export"
                    onChange={(event) => setChangeId(event.target.value)} />
                    </div>
              ) : null}
            </div>
          ) : ( <Select value={skeleton} onValueChange={
            setSkeleton}>
              <SelectTrigger aria-label="骨架"><SelectValue placeholder="选择骨架" /></SelectTrigger>
              <SelectContent>
                {SKELETONS.map((entry) =>
              <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}
              </SelectContent>
              </Select>
          )}

          <Textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={2}
            aria-label={mode === "ai" ? "任务目标" : "任务说明"}
            placeholder={mode === "ai" ? "这条运行要达成什么？" : "可选：一句话说明这次任务"} />

          <Collapsible open={advanced} onOpenChange={
            setAdvanced}> <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="px-1.5">
                {advanced ? "收起高级选项" : "高级：手动路径或基线分支"}
              </Button>
            </CollapsibleTrigger>
          <CollapsibleContent className="grid min-w-0 gap-2 pt-1.5 sm:grid-cols-2">
              <Input value={workspace} aria-label="工作区路径" placeholder="工作区路径"
                onChange={(event) => {
                  setManual(true); setWorkspace(event.target.value); }} />
              <Input value={branch} aria-label="基线分支" placeholder="基线分支"
                onChange={(event) => {
                  setManual(true); setBranch(event.target.value); }} />
                </CollapsibleContent>
          </Collapsible>

          {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
          {actions.error ? <Alert variant="destructive"><AlertDescription>{actions.error}</AlertDescription></Alert> : null}
        </div>

        <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="button" disabled={busy} onClick={() => {
            if (mode === "preset") void start(); else void draft(); }}>
            <Icon name={mode === "preset" ? WORKFLOW_PLAY_ICON : WORKFLOW_SPARKLES_ICON} />
            {busy ? "提交中…" : mode === "preset" ? "创建并审批" : "起草并审批"}
          </Button>
        </DialogFooter>
        </DialogContent>
    </Dialog>
  );
}
