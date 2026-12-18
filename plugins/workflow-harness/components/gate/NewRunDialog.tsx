import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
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
import { Icon } from "@bb-ui/icon";
import type { SkeletonId } from "../../lib/skeleton-data.ts";
import type {
  PolicyViolationView,
  PresetSummary,
  WorkflowActionState,
  WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { rememberDynamicGraph, useWorkflowPreset } from "../../hooks/use-workflow-data.ts";

/**
 * Two ways to get a run: start from a preset, or describe the job and let the
 * skeleton-first synthesizer draft a graph. Both end in the same place — a
 * frozen draft the person hot-edits and approves on the canvas.
 *
 * The M1 read contract exposes `run.synthesize` and not a preset-run create, so
 * starting from a preset synthesizes from that preset's pre-proved skeleton and
 * says so on screen instead of pretending it froze the preset itself.
 */

export interface SynthesizedDraft {
  readonly runId: string;
  readonly graph: WorkflowGraphView;
  readonly graphHash: string;
  readonly violations: readonly PolicyViolationView[];
}

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectId: string | null;
  readonly environmentPath: string;
  readonly baseBranch: string;
  readonly presets: readonly PresetSummary[];
  readonly loadingPresets: boolean;
  readonly actions: WorkflowActionState;
  readonly onSynthesized: (draft: SynthesizedDraft) => void;
}

const SKELETONS: readonly { value: string; label: string }[] = [
  { value: "auto", label: "自动（骨架优先，服务端默认 tdd_fix）" },
  { value: "tdd_fix", label: "tdd_fix · 复现、修复、门禁、评审" },
  { value: "arena_interrogate", label: "arena_interrogate · 多候选 + 宿主仲裁" },
  { value: "parallel_research", label: "parallel_research · 只读并行调研" },
  { value: "openspec_delivery", label: "openspec_delivery · OpenSpec 多波交付" },
];

const SCOPE_LABELS: Record<PresetSummary["scope"], { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" },
  dynamic: { label: "动态", variant: "outline" },
};

const PRESET_SKELETONS: Record<string, SkeletonId> = {
  "tdd-bugfix": "tdd_fix",
  "arena-interrogate": "arena_interrogate",
  "research-rfc": "parallel_research",
  "openspec-delivery": "openspec_delivery",
};

/** Preset id or title → the skeleton it was proved from. */
export function skeletonForPreset(preset: PresetSummary): SkeletonId | null {
  const direct = PRESET_SKELETONS[preset.id];
  if (direct) return direct;
  const haystack = `${preset.id} ${preset.title}`.toLowerCase();
  if (haystack.includes("arena")) return "arena_interrogate";
  if (haystack.includes("research") || haystack.includes("rfc")) return "parallel_research";
  if (haystack.includes("openspec")) return "openspec_delivery";
  if (haystack.includes("tdd") || haystack.includes("bug")) return "tdd_fix";
  return null;
}

export function NewRunDialog({
  open,
  onOpenChange,
  projectId,
  environmentPath,
  baseBranch,
  presets,
  loadingPresets,
  actions,
  onSynthesized,
}: NewRunDialogProps) {
  const [tab, setTab] = useState<"preset" | "ai">("preset");
  const [presetId, setPresetId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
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
  const preview = useWorkflowPreset(selectedPreset?.id ?? null);
  const mappedSkeleton = selectedPreset ? skeletonForPreset(selectedPreset) : null;
  const busy = actions.pending !== null;

  const start = async (skeletonId: SkeletonId | null) => {
    setFormError(null);
    if (!project.trim()) {
      setFormError("需要项目 ID");
      return;
    }
    if (!workspace.trim()) {
      setFormError("需要工作区路径（git 仓库或 worktree）");
      return;
    }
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
    rememberDynamicGraph(result.runId, result.graph);
    onSynthesized({
      runId: result.runId,
      graph: result.graph,
      graphHash: result.graphHash,
      violations: result.violations,
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>新建运行</DialogTitle>
          <DialogDescription>
            两种入口都会先合成一张待审批的图，再由你在画布上热改并批准。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div className="grid min-w-0 gap-2 @min-[36rem]:grid-cols-2">
            <Input
              value={project}
              onChange={(event) => setProject(event.target.value)}
              aria-label="项目 ID"
              placeholder="项目 ID"
            />
            <Input
              value={workspace}
              onChange={(event) => setWorkspace(event.target.value)}
              aria-label="工作区路径"
              placeholder="工作区路径 /repos/acme-app"
            />
            <Input
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
              aria-label="基线分支"
              placeholder="基线分支 main"
            />
          </div>

          <Textarea
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            rows={3}
            aria-label="任务目标"
            placeholder="任务目标：例如「修复登录在 Safari 上的重定向循环，并补一条回归测试」"
          />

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
                <AlertTitle>预设 → 预证明骨架</AlertTitle>
                <AlertDescription>
                  读取契约里没有 run.create：这里用该预设对应的骨架调用 run.synthesize，
                  得到一张可热改、可另存为预设的草稿，再进入图审批。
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
                    return (
                      <Button
                        key={`${preset.scope}:${preset.id}`}
                        type="button"
                        variant={presetId === preset.id ? "secondary" : "ghost"}
                        className="h-auto w-full min-w-0 justify-between gap-2 px-2 py-1.5"
                        onClick={() => setPresetId(preset.id)}
                      >
                        <span className="min-w-0 truncate text-left text-xs">
                          {preset.title} <span className="font-mono opacity-60">{preset.id}</span>
                        </span>
                        <Badge variant={scope.variant} className="shrink-0">
                          {scope.label}
                        </Badge>
                      </Button>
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

              {selectedPreset ? (
                <p className="text-[11px] text-muted-foreground">
                  将使用骨架：
                  <span className="ml-1 font-mono">
                    {mappedSkeleton ?? "未匹配"}
                  </span>
                  {mappedSkeleton ? null : " · 该预设没有可映射的骨架，改走 AI 动态合成"}
                </p>
              ) : null}
            </TabsContent>

            <TabsContent value="ai" className="space-y-2">
              <Select value={skeleton} onValueChange={setSkeleton}>
                <SelectTrigger aria-label="骨架">
                  <SelectValue placeholder="选择骨架" />
                </SelectTrigger>
                <SelectContent>
                  {SKELETONS.map((entry) => (
                    <SelectItem key={entry.value} value={entry.value}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                合成结果是动态草稿：只冻结在这条运行里，审批前后都可以另存为全局、项目外置或项目仓内预设。
              </p>
            </TabsContent>
          </Tabs>

          {formError ? (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          {actions.error ? (
            <Alert variant="destructive">
              <AlertDescription>{actions.error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={busy || (tab === "preset" && mappedSkeleton === null)}
            onClick={() => {
              void start(
                tab === "preset"
                  ? mappedSkeleton
                  : skeleton === "auto"
                    ? null
                    : (skeleton as SkeletonId),
              );
            }}
          >
            <Icon name={WORKFLOW_SPARKLES_ICON} />
            {busy ? "合成中…" : "合成图草稿并审批"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
