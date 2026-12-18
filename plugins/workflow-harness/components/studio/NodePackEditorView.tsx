import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import {
  PRESET_SCOPE_LABELS, SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, SkillPicker, WRITABLE_SCOPES,
} from "../ui/catalog-pickers.tsx";
import { WORKFLOW_PLAY_ICON, WORKFLOW_SAVE_ICON } from "../ui/workflow-glyphs.tsx";
import {
  draftFromNode, draftToSaveInput, emptyDraft, type NodePackDraft, type PackWorkspaceMode,
} from "../../hooks/node-pack-draft.ts";
import { EXECUTION_LABELS } from "../../hooks/composer-picker-logic.ts";
import type { WritablePresetScope } from "../../lib/domain-types.ts";
import type { NodePackExecutionMode, NodePackNode, NodePackScope } from "../../lib/node-pack.ts";
import type { CatalogSkillView, ProfileRecord, WorkflowActionState } from "../../hooks/use-workflow-data.ts";

/**
 * Space 2 · 工作室, one single-node skill pack.
 *
 */
const MODES: readonly { readonly mode: NodePackExecutionMode; readonly title: string; readonly hint: string }[] = [
  { mode: "inline", title: "轻量直驱", hint: "在聊天框里注入打包的 Skill，立即开始聊" },
  { mode: "harness_run", title: "引擎托管", hint: "跑成一张单节点图：只读围栏、模型级联、多路扇出" } ];

const WORKSPACE_LABELS: Record<PackWorkspaceMode, string> = {
  repo_tree_readonly: "只读仓库树", scoped_inplace: "原位受限改动", worktree: "独立 worktree" };

export interface NodePackEditorViewProps {
  readonly packId: string | null;
  /** The physical tier the pack lives in, for a one-node engine run. */
  readonly packScope: NodePackScope;
  readonly packNode: NodePackNode | null;
  readonly packTitle: string;
  readonly packDescription: string;
  readonly packMode: NodePackExecutionMode;
  readonly loading: boolean;
  readonly error: string | null;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly actions: WorkflowActionState;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly onBack: () => void;
  readonly onRunStarted: (runId: string) => void;
}

export function NodePackEditorView({
  packId, packScope, packNode, packTitle, packDescription, packMode, loading, error,
  profiles, skills, actions, projectKey, repoPath, onBack, onRunStarted,
}: NodePackEditorViewProps) {
  const [draft, setDraft] = useState<NodePackDraft>(emptyDraft());
  const [baseNode, setBaseNode] = useState<NodePackNode | null>(null);
  const [scope, setScope] = useState<WritablePresetScope>("global");
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const location = { ...(projectKey === null ? {} : { projectKey }),
    ...(repoPath === null ? {} : { repoPath }) };
  const writable = (value: WritablePresetScope): boolean =>
    value === "global" || (value === "project_external" ? projectKey !== null : repoPath !== null);
  const update = (patch: Partial<NodePackDraft>) => setDraft((current) => ({ ...current, ...patch }));

  useEffect(() => {
    setNotice(null);
    if (packId === null || packNode === null) {
      setDraft(emptyDraft());
      setBaseNode(null);
      return;
    }
    setBaseNode(packNode);
    setDraft(draftFromNode(packNode, packId, packTitle, packDescription, packMode));
  }, [packId, packNode, packTitle, packDescription, packMode]);

  const busy = actions.pending !== null;

  const save = async () => {
    setNotice(null);
    const saved = await actions.call("node_pack.save", { ...draftToSaveInput(draft, baseNode ?? undefined),
      scope, overwrite: true, ...location });
    if (saved) setNotice(`已写入${PRESET_SCOPE_LABELS[saved.scope].label}：${saved.id}`);
  };

  const run = async () => {
    if (packId === null) return;
    const result = await actions.call("node_pack.run", {
      id: packId, scope: packScope, ...(projectKey === null ? {} : { projectId: projectKey }),
      ...(repoPath === null ? {} : { environmentPath: repoPath }), ...location });
    if (result) onRunStarted(result.runId);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-2">
        <Button type="button" size="sm" variant="ghost" className="px-1.5" onClick={onBack}>← 画廊</Button>
        <Input value={draft.title} aria-label="技能包名称" className="min-w-[8rem] flex-1"
          onChange={(event) => update({ title: event.target.value })} />
        <Select value={scope} onValueChange={(next) => setScope(next as WritablePresetScope)}>
          <SelectTrigger aria-label="写入层级" className={`${SELECT_TRIGGER_CLASS} w-28`}><SelectValue placeholder="层级" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}> {WRITABLE_SCOPES.map((entry) => (
              <SelectItem key={entry.scope} value={entry.scope} disabled={!writable(entry.scope)}>
                {PRESET_SCOPE_LABELS[entry.scope].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" size="sm" variant="outline" disabled={busy || !writable(scope)} onClick={() => void save()}>
          <Icon name={WORKFLOW_SAVE_ICON} />保存
        </Button>
        <Button type="button" size="sm" disabled={busy || packId === null} onClick={() => void run()}>
          <Icon name={WORKFLOW_PLAY_ICON} />以单节点运行
        </Button>
        {packId === null ? null : (
          <Button type="button" size="sm" variant="ghost" className="px-1.5 text-destructive" onClick={() => setDeleting(true)}>
            删除 </Button>
        )}
      </div>

      <div className="wh-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto min-w-0 max-w-3xl space-y-5 p-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] sm:p-6">
          {loading ? <p className="text-xs text-subtle-foreground">正在读取技能包…</p> : null}
          {error || actions.error ? (
            <Alert variant="destructive"><AlertDescription>{error ?? actions.error}</AlertDescription></Alert>
          ) : null}
          {notice ? <p className="text-[11px] text-emerald-700 dark:text-emerald-300">{notice}</p> : null}

          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">身份</h3>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <Input value={draft.id} aria-label="技能包 ID" placeholder="id：research" className="font-mono"
                onChange={(event) => update({ id: event.target.value })} />
              <Input value={draft.description} aria-label="技能包备注" placeholder="备注：说明这个单节点主要干嘛的（可选）"
                onChange={(event) => update({ description: event.target.value })} />
                </div>
          </section>

          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">怎么跑</h3>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              {MODES.map((entry) => {
                const active = draft.executionMode === entry.mode;
                return (
                  <div key={entry.mode} role="button" tabIndex={0} aria-pressed={active}
                    onClick={() => update({ executionMode: entry.mode })}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault(); update({ executionMode: entry.mode });
                    }}
                    className={`min-w-0 cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors ${active ? "border-primary/60 bg-secondary/70" : "border-border hover:border-primary/40"}`}>
                    <p className="text-xs font-medium text-foreground">{entry.title}</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{entry.hint}</p>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <Select value={draft.kind} onValueChange={(next) => update({ kind: next === "fanout" ? "fanout" : "agent" })}>
              <SelectTrigger aria-label="节点类型" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="节点类型" /></SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                <SelectItem value="agent">模型节点</SelectItem>
                <SelectItem value="fanout">并行扇出</SelectItem>
              </SelectContent>
              </Select>
            <Select value={draft.profile} onValueChange={(next) => update({ profile: next })}>
              <SelectTrigger aria-label="能力画像" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="能力画像" /></SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {profiles.map((profile) => (
                  <SelectItem key={profile.id} value={profile.id}>{profile.label}</SelectItem>
                ))}
                {profiles.some((profile) => profile.id === draft.profile) ? null : (
                  <SelectItem value={draft.profile}>{draft.profile}（自定义）</SelectItem>
                )}
              </SelectContent>
            </Select>
            <Select value={draft.workspaceMode} onValueChange={(next) => update({ workspaceMode: next as PackWorkspaceMode })}>
              <SelectTrigger aria-label="工作区" className={SELECT_TRIGGER_CLASS}><SelectValue placeholder="工作区" /></SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {(Object.keys(WORKSPACE_LABELS) as PackWorkspaceMode[]).map((mode) => (
                  <SelectItem key={mode} value={mode}>{WORKSPACE_LABELS[mode]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </section>

          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">打包原子技能</h3>
            <SkillPicker skills={skills} selected={draft.skills} onChange={(next) => update({ skills: next })} />
          </section>

          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">节点指令</h3>
            <Textarea value={draft.instructions} aria-label="节点指令" rows={8}
              placeholder="这一条消息一进来，这个节点要做什么、交出什么、不许做什么。"
              onChange={(event) => update({ instructions: event.target.value })} />
            <p className="text-[11px] text-subtle-foreground"> {EXECUTION_LABELS[draft.executionMode]} ·
              {draft.kind === "fanout" ? " 每个席位是一个只读子代理，汇总走 collect。" : " 一个席位，一个模型。"}
            </p>
          </section>
        </div>
      </div>

      <ConfirmDeleteDialog open={deleting} onOpenChange={
        setDeleting}> {packId === null ? null : (
          <ConfirmDeleteDialogContent title="删除这一层技能包"
            description={`${draft.title}（${packId}）将从${PRESET_SCOPE_LABELS[scope].label}删除；同名的低层技能包会重新生效。`}
            confirmLabel="删除" pending={busy}
            onCancel={() => setDeleting(false)} onConfirm={() => {
              void actions.call("node_pack.delete", { id: packId, scope, ...location }).then((result) => {
                setDeleting(false);
                if (result?.deleted) onBack();
              });
            }} />
        )}
      </ConfirmDeleteDialog>
    </div>
  );
}
