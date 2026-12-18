import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { SettingsRow, SettingsRowList } from "@bb-ui/settings-section";
import { Textarea } from "@bb-ui/textarea";
import type { WritablePresetScope } from "../../lib/domain-types.ts";
import type { NodePackExecutionMode, NodePackNode } from "../../lib/node-pack.ts";
import { EXECUTION_LABELS } from "../../hooks/composer-picker-logic.ts";
import {
  WRITABLE_SCOPES, PRESET_SCOPE_LABELS, SkillPicker,
} from "../ui/catalog-pickers.tsx";
import {
  draftFromNode, draftToSaveInput, emptyDraft,
  type NodePackDraft, type PackWorkspaceMode,
} from "../../hooks/node-pack-draft.ts";
import type { NodePackSummary, WorkflowActionState } from "../../hooks/use-workflow-data.ts";
import type { ProfilesEditor } from "./ProfileEditor.tsx";

/**
 * Single-node skill pack manager: list the four tiers, author a pack with the
 * live profile and skill pickers, fork it into a writable tier, or delete the
 * writable copy that shadows a lower tier.
 *
 * The scope bar that picks the project lives in `WorkflowSettingsSection`, so
 * both libraries always agree on which tier a write lands in.
 */

const EXECUTION_MODES: readonly NodePackExecutionMode[] = ["inline", "harness_run"];
const WORKSPACE_MODES: readonly PackWorkspaceMode[] = [
  "repo_tree_readonly", "scoped_inplace", "worktree",
];
const WORKSPACE_LABELS: Record<PackWorkspaceMode, string> = {
  repo_tree_readonly: "只读仓库树", scoped_inplace: "原位受限改动", worktree: "独立 worktree",
};
const KIND_LABELS: Record<NodePackDraft["kind"], string> = {
  agent: "模型节点", fanout: "并行扇出",
};
const NEW_KEY = "new";

export function NodePackManager({
  packs, loading, error, projectKey, repoPath, profiles, skills, actions,
}: {
  readonly packs: readonly NodePackSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly profiles: Parameters<typeof ProfilesEditor>[0]["profiles"];
  readonly skills: Parameters<typeof ProfilesEditor>[0]["skills"];
  readonly actions: WorkflowActionState;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<NodePackDraft | null>(null);
  const [baseNode, setBaseNode] = useState<NodePackNode | null>(null);
  const [copyScope, setCopyScope] = useState<WritablePresetScope>("global");
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<NodePackSummary | null>(null);
  const location = {
    ...(projectKey === null ? {} : { projectKey }),
    ...(repoPath === null ? {} : { repoPath }) };
  const writable = (scope: WritablePresetScope): boolean =>
    scope === "global" || (scope === "project_external" ? projectKey !== null : repoPath !== null);
  const update = (patch: Partial<NodePackDraft>) =>
    setDraft((current) => (current === null ? null : { ...current, ...patch }));

  const expand = async (pack: NodePackSummary) => {
    const key = `${pack.scope}:${pack.id}`;
    if (openKey === key) {
      setOpenKey(null);
      setDraft(null);
      setBaseNode(null);
      return;
    }
    setOpenKey(key);
    setNotice(null);
    setDraft(null);
    setBaseNode(null);
    const loaded = await actions.read("node_pack.get", { id: pack.id, scope: pack.scope, ...location });
    if (!loaded) return;
    setBaseNode(loaded.pack.node);
    setDraft(draftFromNode(
      loaded.pack.node, loaded.pack.id, loaded.pack.title,
      loaded.pack.description ?? "", loaded.pack.executionMode,
    ));
  };

  const startNew = () => {
    setOpenKey(NEW_KEY);
    setDraft(emptyDraft());
    setBaseNode(null);
    setNotice(null);
  };

  const save = async (scope: WritablePresetScope) => {
    if (draft === null) return;
    setNotice(null);
    const body = draftToSaveInput(draft, baseNode ?? undefined);
    const saved = await actions.call("node_pack.save", {
      ...body, scope, overwrite: true, ...location });
    if (saved) setNotice(`已写入${PRESET_SCOPE_LABELS[saved.scope].label}：${saved.id}`);
  };

  if (loading) return <EmptyState message="正在读取四层单节点技能包…" />;
  if (error) return <EmptyState message={error} />;

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" onClick={startNew}>新建单节点</Button>
        <span className="min-w-0 text-[11px] text-muted-foreground">
          同名只显示生效的那一层（仓内 &gt; 项目外置 &gt; 全局 &gt; 内置）；内置只读，编辑即 Fork。
        </span>
      </div>

      {packs.length === 0 && openKey !== NEW_KEY ? (
        <EmptyState message="还没有任何单节点技能包：新建一个，或从工作流预设里提取一个节点。" />
      ) : (
        <SettingsRowList>
          {packs.map((pack) => {
            const meta = PRESET_SCOPE_LABELS[pack.scope];
            const own = pack.scope !== "builtin";
            const open = openKey === `${pack.scope}:${pack.id}`;
            return (
              <SettingsRow key={`${pack.scope}:${pack.id}`} className="flex-col items-stretch gap-1.5 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                    {pack.title}
                    <span className="ml-1.5 font-mono text-[11px] text-subtle-foreground">{pack.id}</span>
                  </span>
                  <Badge variant="secondary">{EXECUTION_LABELS[pack.executionMode]}</Badge>
                  <Pill variant="outline" size="sm">
                    {pack.nodeKind === "fanout" ? "扇出" : pack.profile} · {pack.skillCount} 技能
                  </Pill>
                  <Button type="button" size="sm" variant="ghost" onClick={() => void expand(pack)}>
                    {open ? "收起" : "管理"}
                  </Button>
                </div>
                {open && draft ? (
                  <PackEditor
                    draft={draft} update={update} profiles={profiles} skills={skills}
                    actions={actions} notice={notice} writable={writable}
                    copyScope={copyScope} onCopyScope={setCopyScope}
                    onSave={(scope) => void save(scope)}
                    onDelete={own ? () => setDeleting(pack) : undefined} />
                ) : null}
              </SettingsRow>
            );
          })}
        </SettingsRowList>
      )}

      {openKey === NEW_KEY && draft ? (
        <div className="rounded-md border border-primary/40 px-2 py-1.5">
          <PackEditor
            draft={draft} update={update} profiles={profiles} skills={skills}
            actions={actions} notice={notice} writable={writable}
            copyScope={copyScope} onCopyScope={setCopyScope}
            onSave={(scope) => void save(scope)} />
        </div>
      ) : null}

      <ConfirmDeleteDialog open={deleting !== null} onOpenChange={(open) => (open ? undefined : setDeleting(null))}>
        {deleting ? (
          <ConfirmDeleteDialogContent
            title="删除这一层技能包"
            description={`${deleting.title}（${deleting.id}）将从${PRESET_SCOPE_LABELS[deleting.scope].label}删除；同名的低层技能包会重新生效。`}
            confirmLabel="删除"
            pending={actions.pending !== null}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              void actions
                .call("node_pack.delete", { id: deleting.id, scope: deleting.scope as WritablePresetScope, ...location })
                .then((result) => {
                  setDeleting(null);
                  if (result?.deleted) setOpenKey(null);
                });
            }}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}

function PackEditor({
  draft, update, profiles, skills, actions, notice, writable,
  copyScope, onCopyScope, onSave, onDelete,
}: {
  readonly draft: NodePackDraft;
  readonly update: (patch: Partial<NodePackDraft>) => void;
  readonly profiles: Parameters<typeof ProfilesEditor>[0]["profiles"];
  readonly skills: Parameters<typeof ProfilesEditor>[0]["skills"];
  readonly actions: WorkflowActionState;
  readonly notice: string | null;
  readonly writable: (scope: WritablePresetScope) => boolean;
  readonly copyScope: WritablePresetScope;
  readonly onCopyScope: (scope: WritablePresetScope) => void;
  readonly onSave: (scope: WritablePresetScope) => void;
  readonly onDelete?: (() => void) | undefined;
}) {
  const own = onDelete !== undefined;
  const pending = actions.pending !== null;
  return (
    <div className="min-w-0 space-y-1.5 rounded-md border border-border px-2 py-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Input value={draft.id} aria-label="技能包 ID" className="min-w-0 flex-1 font-mono"
          onChange={(event) => update({ id: event.target.value })} />
        <Input value={draft.title} aria-label="技能包名称" className="min-w-0 flex-1"
          onChange={(event) => update({ title: event.target.value })} />
      </div>
      <Input value={draft.description} aria-label="技能包描述" placeholder="一句话描述（可选）"
        onChange={(event) => update({ description: event.target.value })} />
      <div className="grid min-w-0 gap-1.5 @min-[32rem]:grid-cols-2">
        <Select value={draft.executionMode} onValueChange={(next) => update({ executionMode: next as NodePackExecutionMode })}>
          <SelectTrigger aria-label="执行方式"><SelectValue placeholder="执行方式" /></SelectTrigger>
          <SelectContent>
            {EXECUTION_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>{EXECUTION_LABELS[mode]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={draft.kind} onValueChange={(next) => update({ kind: next as NodePackDraft["kind"] })}>
          <SelectTrigger aria-label="节点类型"><SelectValue placeholder="节点类型" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="agent">{KIND_LABELS.agent}</SelectItem>
            <SelectItem value="fanout">{KIND_LABELS.fanout}</SelectItem>
          </SelectContent>
        </Select>
        <Select value={draft.profile} onValueChange={(next) => update({ profile: next })}>
          <SelectTrigger aria-label="能力画像"><SelectValue placeholder="能力画像" /></SelectTrigger>
          <SelectContent>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>{profile.label} · {profile.id}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={draft.workspaceMode} onValueChange={(next) => update({ workspaceMode: next as PackWorkspaceMode })}>
          <SelectTrigger aria-label="工作区"><SelectValue placeholder="工作区" /></SelectTrigger>
          <SelectContent>
            {WORKSPACE_MODES.map((mode) => (
              <SelectItem key={mode} value={mode}>{WORKSPACE_LABELS[mode]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {draft.kind === "fanout" ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">席位并发</span>
          <Input value={String(draft.maxConcurrency)} aria-label="席位并发" inputMode="numeric" className="w-20 font-mono"
            onChange={(event) => {
              const next = Number.parseInt(event.target.value, 10);
              update({ maxConcurrency: Number.isFinite(next) && next >= 1 && next <= 32 ? next : 1 });
            }} />
          <span className="text-[11px] text-subtle-foreground">每个席位是一个只读子代理，汇总走 collect。</span>
        </div>
      ) : null}
      <SkillPicker skills={skills} selected={draft.skills} onChange={(next) => update({ skills: next })} />
      <Textarea value={draft.instructions} aria-label="节点指令" rows={4}
        onChange={(event) => update({ instructions: event.target.value })} />
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Select value={copyScope} onValueChange={(next) => onCopyScope(next as WritablePresetScope)}>
          <SelectTrigger aria-label="目标层" className="w-32"><SelectValue placeholder="目标层" /></SelectTrigger>
          <SelectContent>
            {WRITABLE_SCOPES.map((entry) => (
              <SelectItem key={entry.scope} value={entry.scope} disabled={!writable(entry.scope)}>
                {PRESET_SCOPE_LABELS[entry.scope].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" size="sm" disabled={pending || !writable(copyScope)} onClick={() => onSave(copyScope)}>
          {own ? "写入该层" : "Fork 到该层"}
        </Button>
        {own && onDelete ? (
          <Button type="button" size="sm" variant="ghost" className="ml-auto text-destructive" onClick={onDelete}>
            删除该层
          </Button>
        ) : null}
      </div>
      {!writable(copyScope) ? (
        <p className="text-[11px] text-subtle-foreground">请先在顶部选择一个具体项目，才能写入项目层。</p>
      ) : null}
      {notice ? <p className="text-[11px] text-muted-foreground">{notice}</p> : null}
      {actions.error ? <p className="text-[11px] text-destructive">{actions.error}</p> : null}
    </div>
  );
}
