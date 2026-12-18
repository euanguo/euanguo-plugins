import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import { WORKFLOW_SPARKLES_ICON } from "../ui/workflow-glyphs.tsx";
import type { SkeletonId } from "../../lib/compile-spec.ts";
import type { PresetScope } from "../../lib/domain-types.ts";
import type {
  PolicyViolationView,
  PresetSummary,
  WorkflowActionState,
  WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { useWorkflowPreset } from "../../hooks/use-workflow-data.ts";

/**
 * Two ways to get a run. "从预设启动" freezes the selected preset's exact graph
 * through `run.create`, so a custom global or project preset runs what it
 * declares instead of being mapped onto a built-in skeleton. "AI 动态合成"
 * drafts a skeleton-first graph through `run.synthesize`. Both hand the person
 * a draft graph to hot-edit and approve on the canvas.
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
  readonly projectId: string | null;
  readonly projectKey?: string | null;
  readonly environmentPath: string;
  readonly environmentId?: string | null;
  readonly hostId?: string | null;
  readonly baseBranch: string;
  readonly originThreadId?: string | null;
  readonly presets: readonly PresetSummary[];
  readonly loadingPresets: boolean;
  readonly actions: WorkflowActionState;
  readonly onDraft: (draft: WorkflowDraft) => void;
}

const SKELETONS: readonly { value: string; label: string }[] = [
  { value: "auto", label: "自动（骨架优先，服务端默认 tdd_fix）" },
  { value: "tdd_fix", label: "tdd_fix · 复现、修复、门禁、评审" },
  { value: "arena_interrogate", label: "arena_interrogate · 多候选 + 宿主仲裁" },
  { value: "parallel_research", label: "parallel_research · 只读并行调研" },
  { value: "openspec_delivery", label: "openspec_delivery · OpenSpec 多波交付" },
];

const SCOPE_LABELS: Record<PresetScope, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" },
  dynamic: { label: "动态", variant: "outline" },
};

function isOpenSpecPreset(preset: PresetSummary | null): boolean {
  if (!preset) return false;
  return `${preset.id} ${preset.title}`.toLowerCase().includes("openspec");
}

export function NewRunDialog({
  open,
  onOpenChange,
  projectId,
  projectKey = null,
  environmentPath,
  environmentId = null,
  hostId = null,
  baseBranch,
  originThreadId = null,
  presets,
  loadingPresets,
  actions,
  onDraft,
}: NewRunDialogProps) {
  const [tab, setTab] = useState<"preset" | "ai">("preset");
  const [presetId, setPresetId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [changeId, setChangeId] = useState("");
  const [skeleton, setSkeleton] = useState("auto");
  const [project, setProject] = useState(projectId ?? "");
  const [workspace, setWorkspace] = useState(environmentPath);
  const [branch, setBranch] = useState(baseBranch);
  const [formError, setFormError] = useState<string | null>(null);

  // Fill empty fields from the opening context without ever overwriting typing.
  useEffect(() => {
    if (!open) return;
    setProject((current) => (current.trim() ? current : (projectId ?? "")));
    setWorkspace((current) => (current.trim() ? current : environmentPath));
    setBranch((current) => (current.trim() ? current : baseBranch));
  }, [baseBranch, environmentPath, open, projectId]);

  const selectedPreset = presets.find((preset) => preset.id === presetId) ?? null;
  const preview = useWorkflowPreset(selectedPreset?.id ?? null, {
    projectKey: projectKey ?? project,
    repoPath: workspace.trim() || null,
  });
  const openspec = isOpenSpecPreset(selectedPreset);
  const busy = actions.pending !== null;

  const common = () => ({
    ...(project.trim() ? { projectId: project.trim(), projectKey: project.trim() } : {}),
    ...(workspace.trim() ? { environmentPath: workspace.trim(), repoPath: workspace.trim() } : {}),
    ...(environmentId ? { environmentId } : {}),
    ...(hostId ? { hostId } : {}),
    ...(originThreadId ? { originThreadId } : {}),
    ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
  });

  const validate = (): boolean => {
    setFormError(null);
    if (!project.trim()) {
      setFormError("需要项目 ID");
      return false;
    }
    if (!workspace.trim()) {
      setFormError("需要工作区路径（git 仓库或 worktree）");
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
      setFormError("OpenSpec 预设需要一个 change ID，它写进 run input");
      return;
    }
    const runInput: Record<string, unknown> = {
      ...(goal.trim() ? { task: goal.trim() } : {}),
      ...(openspec && changeId.trim() ? { changeId: changeId.trim() } : {}),
    };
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
    if (!validate()) return;
    if (!goal.trim()) {
      setFormError("需要任务目标，它写进 run input");
      return;
    }
    const result = await actions.synthesize({
      projectId: project.trim(),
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
            预设运行冻结该预设自己的图；AI 合成给出一张动态草稿。两者都会先进入图审批。
          </DialogDescription>
        </DialogHeader>

        <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <div className="grid min-w-0 gap-2 @min-[36rem]:grid-cols-2">
            <Input value={project} onChange={(event) => setProject(event.target.value)}
              aria-label="项目 ID" placeholder="项目 ID" />
            <Input value={workspace} onChange={(event) => setWorkspace(event.target.value)}
              aria-label="工作区路径" placeholder="工作区路径 /repos/acme-app" />
            <Input value={branch} onChange={(event) => setBranch(event.target.value)}
              aria-label="基线分支" placeholder="基线分支 main" />
            {openspec ? (
              <Input value={changeId} onChange={(event) => setChangeId(event.target.value)}
                aria-label="OpenSpec change ID" placeholder="OpenSpec change ID，例如 add-billing-export" />
            ) : null}
          </div>

          <Textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={3}
            aria-label="任务目标" placeholder="任务目标：例如「修复登录在 Safari 上的重定向循环，并补一条回归测试」" />

          <Tabs value={tab} onValueChange={(value) => setTab(value === "ai" ? "ai" : "preset")}>
            <TabsList className="w-full">
              <TabsTrigger value="preset" className="flex-1">
                从预设启动
              </TabsTrigger>
              <TabsTrigger value="ai" className="flex-1">
                AI 动态合成工作流
              </TabsTrigger>
            </TabsList>

            <TabsContent value="preset" className="space-y-2">
              <Alert>
                <AlertTitle>预设 → 原样冻结</AlertTitle>
                <AlertDescription>
                  走 run.create：传入 presetId 与 presetScope，服务端冻结该预设的图与策略快照；自定义预设不会被映射成内置骨架。
                </AlertDescription>
              </Alert>

              {loadingPresets ? (
                <EmptyState message="正在读取四层预设…" />
              ) : presets.length === 0 ? (
                <EmptyState message="没有任何预设：先在设置里从内置预设 Fork 一份。" />
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {presets.map((preset) => {
                    const scope = SCOPE_LABELS[preset.scope];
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
