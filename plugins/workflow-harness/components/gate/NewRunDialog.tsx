import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@bb-ui/collapsible";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import {
  CUSTOM_VALUE, EnvironmentSelect, NO_VALUE, PRESET_SCOPE_LABELS, ProjectSelect, defaultEnvironmentOf,
  environmentById, projectById, type CatalogEnvironmentView,
} from "../ui/catalog-pickers.tsx";
import { WORKFLOW_SPARKLES_ICON } from "../ui/workflow-glyphs.tsx";
import type { SkeletonId } from "../../lib/compile-spec.ts";
import type {
  CatalogProjectView, PolicyViolationView, PresetSummary, WorkflowActionState, WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { useWorkflowCatalog, useWorkflowPreset, useWorkflowPresets } from "../../hooks/use-workflow-data.ts";

/**
 * Two ways to get a run. "从预设启动" freezes the selected preset's exact graph,
 * so a custom global or project preset runs what it declares instead of being
 * mapped onto a built-in skeleton. "AI 动态合成" drafts a skeleton-first graph.
 * Both hand the person a draft graph to hot-edit and approve on the canvas.
 * Projects and workspaces come from the live BB catalog, never from typed ids.
 */
export interface WorkflowDraft {
  readonly runId: string;
  readonly graph: WorkflowGraphView;
  readonly graphHash: string;
  readonly violations: readonly PolicyViolationView[];
}

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Preferred project; the first live BB project when absent or unknown. */
  readonly projectId: string | null;
  readonly originThreadId?: string | null;
  readonly projects: readonly CatalogProjectView[];
  /** True while the first catalog read is in flight. */
  readonly loadingProjects?: boolean;
  readonly actions: WorkflowActionState;
  readonly onDraft: (draft: WorkflowDraft) => void;
}

const SKELETONS: readonly { value: string; label: string }[] = [
  { value: "auto", label: "自动（按任务挑选最合适的骨架）" },
  { value: "tdd_fix", label: "复现 → 修复 → 门禁 → 评审" },
  { value: "arena_interrogate", label: "多候选方案 + 宿主仲裁" },
  { value: "parallel_research", label: "只读并行调研" },
  { value: "openspec_delivery", label: "OpenSpec 多波交付" } ];

function isOpenSpecPreset(preset: PresetSummary | null): boolean {
  if (!preset) return false;
  return `${preset.id} ${preset.title}`.toLowerCase().includes("openspec");
}

export function NewRunDialog({
  open, onOpenChange, projectId, originThreadId = null, projects,
  loadingProjects = false, actions, onDraft,
}: NewRunDialogProps) {
  const [tab, setTab] = useState<"preset" | "ai">("preset");
  const [presetId, setPresetId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [changeId, setChangeId] = useState("");
  const [skeleton, setSkeleton] = useState("auto");
  const [project, setProject] = useState<string | null>(null);
  const [envId, setEnvId] = useState<string | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [branch, setBranch] = useState("main");
  const [manual, setManual] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // The first live project (or the caller's) wins; a project that vanished
  // from the catalog is replaced instead of leaving a dead selection behind.
  useEffect(() => {
    if (!open) return;
    setProject((current) => {
      if (current !== null && projects.some((entry) => entry.id === current)) return current;
      if (projectId !== null && projects.some((entry) => entry.id === projectId)) return projectId;
      return projects[0]?.id ?? projectId;
    });
  }, [open, projectId, projects]);

  const selectedProject = projectById(projects, project);
  const environment = environmentById(selectedProject, envId) ?? defaultEnvironmentOf(selectedProject);

  useEffect(() => {
    if (!open) return;
    if (environment !== null && environment.id !== envId) setEnvId(environment.id);
    if (manual) return;
    setWorkspace(environment?.path ?? "");
    setBranch(environment?.baseBranch ?? "main");
    setHostId(environment?.hostId ?? null);
  }, [envId, environment, manual, open]);

  // Only a workspace-less BB needs the manual path fields up front.
  useEffect(() => {
    if (open && (projects.length === 0 || (selectedProject?.environments.length ?? 0) === 0)) setAdvanced(true);
  }, [open, projects.length, selectedProject]);

  // Closing and reopening starts from the live environment again, not last
  // session's manual override.
  useEffect(() => {
    if (open) return;
    setManual(false);
    setAdvanced(false);
  }, [open]);

  const presetsQuery = useWorkflowPresets({
    projectKey: selectedProject?.id ?? projectId,
    repoPath: workspace.trim() || environment?.path,
  });
  const presets = presetsQuery.data?.presets ?? [];

  useEffect(() => {
    if (!open) return;
    setPresetId((current) =>
      current !== null && presets.some((preset) => preset.id === current) ? current : (presets[0]?.id ?? null));
  }, [open, presets]);

  const selectedPreset = presets.find((preset) => preset.id === presetId) ?? null;
  const preview = useWorkflowPreset(selectedPreset?.id ?? null, {
    projectKey: selectedProject?.id ?? projectId,
    repoPath: workspace.trim() || null,
  });
  const openspec = isOpenSpecPreset(selectedPreset);
  const changes = useWorkflowCatalog(
    {
      ...(selectedProject?.id ? { projectId: selectedProject.id } : {}),
      ...(workspace.trim() ? { repoPath: workspace.trim() } : {}),
      includeModels: false, includeSkills: false, includeOpenSpec: true },
    { enabled: open && openspec && workspace.trim().length > 0 },
  );
  const changeOptions = changes.data?.openspecChanges ?? [];
  const customChange = changeId !== "" && !changeOptions.includes(changeId);
  const busy = actions.pending !== null;

  const pickEnvironment = (next: CatalogEnvironmentView | null) => {
    setManual(false);
    setEnvId(next?.id ?? null);
  };

  const common = () => ({
    ...(selectedProject ? { projectId: selectedProject.id, projectKey: selectedProject.id } : {}),
    ...(workspace.trim() ? { environmentPath: workspace.trim(), repoPath: workspace.trim() } : {}),
    ...(environment !== null ? { environmentId: environment.id } : {}),
    ...(hostId ? { hostId } : {}),
    ...(originThreadId ? { originThreadId } : {}),
    ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
  });

  const validate = (): boolean => {
    setFormError(null);
    if (selectedProject === null) {
      setFormError("先选择一个项目");
      return false;
    }
    if (!workspace.trim()) {
      setFormError("需要工作区路径：展开高级选项手填一个 git 仓库或 worktree 路径");
      return false;
    }
    return true;
  };

  const startFromPreset = async () => {
    if (!validate()) return;
    if (!selectedPreset) {
      setFormError("先选择一个预设");
      return;
    }
    if (openspec && !changeId.trim()) {
      setFormError("OpenSpec 预设需要选择一个 Change（或手填一个新的 Change 名）");
      return;
    }
    const runInput: Record<string, unknown> = {
      ...(goal.trim() ? { task: goal.trim() } : {}),
      ...(openspec && changeId.trim() ? { changeId: changeId.trim() } : {}) };
    const result = await actions.createRun({
      presetId: selectedPreset.id,
      presetScope: selectedPreset.scope,
      ...common(),
      ...(Object.keys(runInput).length > 0 ? { runInput } : {}),
    });
    if (!result) return;
    onDraft({ runId: result.runId, graph: result.graph, graphHash: result.graphHash, violations: [] });
    onOpenChange(false);
  };

  const synthesize = async (skeletonId: SkeletonId | null) => {
    if (!validate() || selectedProject === null) return;
    if (!goal.trim()) {
      setFormError("先写下这次要达成的目标，AI 会据此起草图");
      return;
    }
    const result = await actions.synthesize({
      projectId: selectedProject.id,
      environmentPath: workspace.trim(),
      request: goal.trim(),
      ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
      ...(skeletonId ? { skeletonId } : {}),
    });
    if (!result) return;
    onDraft(result);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>新建运行</DialogTitle>
          <DialogDescription>
            预设运行原样冻结该预设的图；AI 合成给出一张动态草稿。两者都会先进入图审批，批准后才开始执行。
          </DialogDescription>
        </DialogHeader>

        <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="grid min-w-0 gap-2 @min-[36rem]:grid-cols-2">
            <ProjectSelect projects={projects} value={project} onChange={setProject} label="项目" loading={loadingProjects} />
            <EnvironmentSelect project={selectedProject} value={environment?.id ?? null} onChange={pickEnvironment} />
          </div>

          <Collapsible open={advanced} onOpenChange={setAdvanced}>
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost">
                {advanced ? "收起高级选项" : "高级选项：手动指定路径或基线分支"}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid min-w-0 gap-2 pt-2 @min-[36rem]:grid-cols-2">
              <Input value={workspace} aria-label="工作区路径" placeholder="工作区路径 /repos/acme-app" onChange={(event) => { setManual(true); setWorkspace(event.target.value); }} />
              <Input value={branch} aria-label="基线分支" placeholder="基线分支 main" onChange={(event) => { setManual(true); setBranch(event.target.value); }} />
            </CollapsibleContent>
          </Collapsible>

          <Textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={3}
            aria-label="任务目标" placeholder="任务目标：例如「修复登录在 Safari 上的重定向循环，并补一条回归测试」" />

          <Tabs value={tab} onValueChange={(value) => setTab(value === "ai" ? "ai" : "preset")}>
            <TabsList className="w-full">
              <TabsTrigger value="preset" className="flex-1">从预设启动</TabsTrigger>
              <TabsTrigger value="ai" className="flex-1">AI 动态合成工作流</TabsTrigger>
            </TabsList>

            <TabsContent value="preset" className="space-y-2">
              <Alert>
                <AlertTitle>原样执行，不做映射</AlertTitle>
                <AlertDescription>
                  被选中的预设（无论是内置、全局，还是项目外置、项目仓内）都按它自己的图冻结成这次运行，不会被换成某个内置模板。
                </AlertDescription>
              </Alert>

              {presetsQuery.loading ? (
                <EmptyState message="正在读取四层预设…" />
              ) : presets.length === 0 ? (
                <EmptyState message={presetsQuery.error ?? "没有任何预设：先在设置里从内置预设 Fork 一份。"} />
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {presets.map((preset) => {
        const scope = PRESET_SCOPE_LABELS[preset.scope];
        const active = presetId === preset.id;
                    return (
                      <Card key={`${preset.scope}:${preset.id}`} role="button" tabIndex={0} aria-pressed={active}
                        onClick={() => setPresetId(preset.id)}
                        onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        setPresetId(preset.id);
        }}
                        className={`flex min-w-0 cursor-pointer items-center justify-between gap-2 px-2 py-1.5 ${active ? "border-primary ring-1 ring-primary/30" : "hover:border-primary/50"}`}>
                        <span className="min-w-0 truncate text-left text-xs">
                          {preset.title} <span className="font-mono opacity-60">{preset.id}</span>
                        </span>
                        <Badge variant={scope.variant} className="shrink-0">{scope.label}</Badge>
                      </Card>
                  );
        })}
                </div>
              )}

              {openspec ? (
                <div className="grid min-w-0 gap-2 @min-[36rem]:grid-cols-2">
                  <Select
                    value={customChange ? CUSTOM_VALUE : changeId || NO_VALUE}
                    onValueChange={(next) => setChangeId(next === CUSTOM_VALUE || next === NO_VALUE ? "" : next)}
                  >
                    <SelectTrigger aria-label="OpenSpec Change"><SelectValue placeholder="选择 OpenSpec Change" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_VALUE}>暂不指定</SelectItem>
                      {changeOptions.map((change) => <SelectItem key={change} value={change}>{change}</SelectItem>)}
                      <SelectItem value={CUSTOM_VALUE}>手动输入 / 新建 Change</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input value={changeId} aria-label="OpenSpec Change 名称" placeholder="Change 名，例如 add-billing-export" onChange={(event) => setChangeId(event.target.value)} />
                </div>
              ) : null}

              {preview.data?.preset.graph ? (
                <div className="rounded-lg border border-border p-2">
                  <WorkflowDagCanvas graph={preview.data.preset.graph} compact />
                </div>
              ) : selectedPreset ? (
                <EmptyState message={preview.error ?? "正在读取预设图…"} />
              ) : null}
            </TabsContent>

            <TabsContent value="ai" className="space-y-2">
              <Select value={skeleton} onValueChange={setSkeleton}>
                <SelectTrigger aria-label="骨架"><SelectValue placeholder="选择骨架" /></SelectTrigger>
                <SelectContent>
                  {SKELETONS.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                合成结果是动态草稿：冻结在这条运行里，审批前后都可以另存为全局、项目外置或项目仓内预设。
              </p>
            </TabsContent>
          </Tabs>

          {formError ? <Alert variant="destructive"><AlertDescription>{formError}</AlertDescription></Alert> : null}
          {actions.error ? <Alert variant="destructive"><AlertDescription>{actions.error}</AlertDescription></Alert> : null}
        </div>

        <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="button" disabled={busy || (tab === "preset" && selectedPreset === null)}
            onClick={() => {
        if (tab === "preset") void startFromPreset();
        else void synthesize(skeleton === "auto" ? null : (skeleton as SkeletonId));
        }}>
            <Icon name={WORKFLOW_SPARKLES_ICON} />
            {busy ? "提交中…" : tab === "preset" ? "创建运行并审批" : "合成图草稿并审批"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
