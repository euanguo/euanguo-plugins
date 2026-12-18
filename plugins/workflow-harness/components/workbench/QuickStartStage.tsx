import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Skeleton } from "@bb-ui/skeleton";
import { PRESET_SCOPE_LABELS } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON, WORKFLOW_SPARKLES_ICON } from "../ui/workflow-glyphs.tsx";
import type { NodePackSummary, PresetSummary } from "../../hooks/use-workflow-data.ts";

/**
 * The cold start: no grey empty frames, one way in.
 *
 */
export function QuickStartStage({
  projectName, presets, packs, loading, drafting, onDraft, onPickPreset, onPickPack, onOpenStudio,
}: {
  readonly projectName: string | null;
  readonly presets: readonly PresetSummary[];
  readonly packs: readonly NodePackSummary[];
  readonly loading: boolean;
  readonly drafting: boolean;
  readonly onDraft: (goal: string) => void;
  readonly onPickPreset: (preset: PresetSummary) => void;
  readonly onPickPack: (pack: NodePackSummary) => void;
  readonly onOpenStudio: () => void;
}) {
  const [goal, setGoal] = useState("");

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-5 p-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] sm:space-y-6 sm:p-6">
      <div className="min-w-0 space-y-2">
        <h2 className="text-base font-semibold text-foreground">开始一次工作流</h2>
        <p className="text-xs text-subtle-foreground">
          {projectName === null ? "选一个项目，或直接描述目标让宿主起草一张图。" : `${projectName} · 描述目标，宿主会起草一张待审批的图。`}
        </p>
        <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center">
          <Input value={goal} aria-label="这一轮要达成的目标" className="min-w-0 flex-1" placeholder="这一轮要达成什么？"
            onChange={(event) => setGoal(event.target.value)} onKeyDown={(event) => {
              if (event.key !== "Enter" || goal.trim().length === 0) return;
              event.preventDefault();
              onDraft(goal.trim());
            }} />
            <Button type="button" size="sm" disabled={drafting || goal.trim().length === 0}
            onClick={() => onDraft(goal.trim())}>
          <Icon name={WORKFLOW_SPARKLES_ICON} />
            {drafting ? "起草中…" : "AI 起草流程"}
          </Button>
        </div>
      </div>

      <div className="min-w-0 space-y-2">
    <div className="flex min-w-0 items-baseline justify-between gap-2">
          <h3 className="text-xs font-semibold text-foreground">工作流模板</h3>
          <Button type="button" size="sm" variant="link" className="px-0" onClick={onOpenStudio}>去工作室编排 ↗</Button>
        </div> {loading ? <Skeleton className="h-24 w-full" /> : presets.length === 0 ? (
          <EmptyState message="还没有可用的模板：去工作室从内置模板 Fork 一份。" />
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
            {presets.slice(0, 9).map((preset) => ( <div
                key={`${preset.scope}:${preset.id}`}
                role="button" tabIndex={0} aria-label={`以 ${preset.title} 开始`}
                onClick={() => onPickPreset(preset)} onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onPickPreset(preset);
                }}
                className="min-w-0 cursor-pointer rounded-lg border border-border p-2.5 transition-colors hover:border-primary/50 hover:bg-muted/40"
              >
            <div className="flex min-w-0 items-start gap-1.5">
                  <Icon name={WORKFLOW_MARK_ICON} className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{preset.title}</span>
                </div> {preset.description ? (
                  <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{preset.description}</p>
                ) : null}
                <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
                  <Badge variant="outline" className="shrink-0">{PRESET_SCOPE_LABELS[preset.scope].label}</Badge>
                  <span className="shrink-0 text-[11px] text-subtle-foreground">{preset.nodeCount} 步</span>
                        </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="min-w-0 space-y-2">
    <h3 className="text-xs font-semibold text-foreground">单节点技能包</h3>
        <p className="text-[11px] text-subtle-foreground">也可在任意聊天输入框点工作流图标随时调用。</p>
        <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
          {packs.slice(0, 8).map((pack) => (
            <div key={`${pack.scope}:${pack.id}`} role="button" tabIndex={0} aria-label={`运行单节点 ${pack.title}`}
              onClick={() => onPickPack(pack)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPickPack(pack); } }}
              className="min-w-0 cursor-pointer rounded-lg border border-border p-2.5 transition-colors hover:border-primary/50 hover:bg-muted/40">
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon name={WORKFLOW_NODE_ICON} className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{pack.title}</span>
                <span className="shrink-0 text-[10px] text-subtle-foreground">{pack.skillCount} 技能</span>
              </div>
              {pack.description ? <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{pack.description}</p> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
