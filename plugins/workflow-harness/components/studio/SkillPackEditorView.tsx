import { useState } from "react";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { PackWorkspaceMode, TierScope, WritableScope } from "../../lib/domain-types.ts";
import { validateSkillPackDraft, type SkillPackDraft } from "../../hooks/studio-logic.ts";
import type {
  CatalogSkillView, ProfileRecord, WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { ConfirmActionDialog } from "../cockpit/WaiveAndSignoffDialogs.tsx";
import {
  SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, SkillPicker, TIER_SCOPE_LABELS, WRITABLE_SCOPES,
} from "../ui/catalog-pickers.tsx";

/** Single-node atomic Skill Pack editor with live Profile and atomic Skill pickers. */

const WORKSPACE_MODES: readonly { id: PackWorkspaceMode; label: string }[] = [
  { id: "repo_tree_readonly", label: "只读（repo_tree_readonly）" },
  { id: "scoped_inplace", label: "原位受限（scoped_inplace）" },
  { id: "worktree", label: "独立 Worktree（worktree）" },
];

export function SkillPackEditorView({
  initialDraft, originalScope, isNew, profiles, skills, projectKey, repoPath, actions, onBack, onSaved,
}: {
  readonly initialDraft: SkillPackDraft;
  readonly originalScope: TierScope;
  readonly isNew: boolean;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly actions: WorkflowActionState;
  readonly onBack: () => void;
  readonly onSaved: (id: string, scope: WritableScope) => void;
}) {
  const [draft, setDraft] = useState<SkillPackDraft>(initialDraft);
  const [notice, setNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isFork = !isNew && (originalScope === "builtin" || originalScope !== draft.scope);
  const canDelete = !isNew && originalScope !== "builtin";

  const save = async () => {
    setNotice(null);
    setLocalError(null);
    const check = validateSkillPackDraft(draft);
    if (!check.spec) {
      setLocalError(check.error ?? "配置校验失败");
      return;
    }
    const result = await actions.call("skill_pack.save", {
      id: check.spec.id,
      scope: draft.scope,
      spec: check.spec,
      overwrite: true,
      ...(projectKey ? { projectKey } : {}),
      ...(repoPath ? { repoPath } : {}),
    });
    if (result) {
      setNotice(`已保存至 ${TIER_SCOPE_LABELS[draft.scope].label}`);
      onSaved(result.id, result.scope);
    }
  };

  const remove = async () => {
    if (originalScope === "builtin") return;
    const result = await actions.call("skill_pack.delete", {
      id: draft.id,
      scope: originalScope,
      ...(projectKey ? { projectKey } : {}),
      ...(repoPath ? { repoPath } : {}),
    });
    if (result?.deleted) {
      setConfirmDelete(false);
      onBack();
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2.5">
        <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={onBack}>← 画廊</Button>
        <div className="min-w-0 flex-1 basis-36">
          <Input value={draft.title} aria-label="技能包标题" placeholder="技能包标题"
            onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </div>
        <div className="min-w-0 basis-32">
          <Select value={draft.scope} onValueChange={(v) => setDraft({ ...draft, scope: v as WritableScope })}>
            <SelectTrigger aria-label="保存作用域" className={SELECT_TRIGGER_CLASS}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {WRITABLE_SCOPES.map(({ scope }) => (
                <SelectItem key={scope} value={scope}>{TIER_SCOPE_LABELS[scope].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" disabled={actions.pending !== null} onClick={() => void save()}>
            {isFork ? "Fork 到该层" : "保存"}
          </Button>
          {canDelete ? (
            <Button type="button" size="sm" variant="destructive" disabled={actions.pending !== null}
              onClick={() => setConfirmDelete(true)}>
              删除
            </Button>
          ) : null}
        </div>
      </div>

      {localError || actions.error || notice ? (
        <p className={`text-xs ${localError || actions.error ? "text-destructive" : "text-muted-foreground"}`}>
          {localError ?? actions.error ?? notice}
        </p>
      ) : null}

      <div className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3">
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <span className="block text-[11px] text-muted-foreground">技能包 ID</span>
            <Input value={draft.id} aria-label="技能包 ID" placeholder="snake_or_kebab_id"
              onChange={(e) => setDraft({ ...draft, id: e.target.value })} />
          </div>
          <div className="min-w-0 space-y-1">
            <span className="block text-[11px] text-muted-foreground">简介</span>
            <Input value={draft.description} aria-label="技能包简介" placeholder="适用场景说明（可选）"
              onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </div>
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <span className="block text-[11px] text-muted-foreground">能力画像（Profile）</span>
            {profiles.length > 0 ? (
              <Select value={draft.profile} onValueChange={(v) => setDraft({ ...draft, profile: v })}>
                <SelectTrigger aria-label="能力画像" className={SELECT_TRIGGER_CLASS}>
                  <SelectValue placeholder="选择画像" />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  {profiles.map((p) => <SelectItem key={p.id} value={p.id}>{p.label} ({p.id})</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input value={draft.profile} aria-label="能力画像 ID"
                onChange={(e) => setDraft({ ...draft, profile: e.target.value })} />
            )}
          </div>
          <div className="min-w-0 space-y-1">
            <span className="block text-[11px] text-muted-foreground">工作区模式</span>
            <Select value={draft.workspaceMode} onValueChange={(v) => setDraft({ ...draft, workspaceMode: v as PackWorkspaceMode })}>
              <SelectTrigger aria-label="工作区模式" className={SELECT_TRIGGER_CLASS}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {WORKSPACE_MODES.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">原子技能（已过滤编排类 Skill）</span>
          <SkillPicker skills={skills} selected={draft.skills} onChange={(next) => setDraft({ ...draft, skills: next })} />
        </div>

        <div className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">执行指令（instructions）</span>
          <Textarea rows={6} value={draft.instructions} aria-label="执行指令"
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        </div>
      </div>

      <ConfirmActionDialog
        open={confirmDelete}
        title="删除单节点技能包"
        description={`从 ${TIER_SCOPE_LABELS[originalScope].label} 删除「${draft.title}」。`}
        confirmLabel="确认删除"
        pending={actions.pending === "skill_pack.delete"}
        onOpenChange={setConfirmDelete}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
