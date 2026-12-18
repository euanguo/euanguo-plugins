import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { SettingsRow, SettingsRowList, SettingsSection } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import type { WritablePresetScope } from "../../lib/domain-types.ts";
import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";
import {
  graphToSpec, patchNode, setFanoutEntries, type NodePatch,
} from "../graph/graph-draft.ts";
import { NodeEditor } from "../graph/NodeEditor.tsx";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import {
  PRESET_SCOPE_LABELS, ProjectSelect, projectById,
} from "../ui/catalog-pickers.tsx";
import {
  useWorkflowActions, useWorkflowCatalog, useWorkflowPolicy, useWorkflowPresets,
  useWorkflowProfiles, type ActionInput, type PresetSummary, type WorkflowActionState,
  type WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import { PolicyEditor } from "./PolicyEditor.tsx";
import { ProfilesEditor } from "./ProfileEditor.tsx";

/**
 * Settings for what decides a run's behavior: which preset it started from,
 * which model cascade a profile may use, and how tight the hard policy is.
 *
 * One scope bar drives both tabs: "全局配置" edits the global floor and global
 * presets, and a live BB project adds its external + repo tiers plus gate
 * auto-detection. No field here asks for a typed project or environment id.
 */
const WRITABLE: readonly { scope: WritablePresetScope }[] = [
  { scope: "global" }, { scope: "project_external" }, { scope: "project_repo" },
];

export function WorkflowSettingsSection({
  initialProjectId = null,
}: PluginSettingsSectionProps & { readonly initialProjectId?: string | null }) {
  const contextProjectId = useBbContext().projectId;
  const [scopeId, setScopeId] = useState<string | null>(initialProjectId ?? contextProjectId);
  const catalog = useWorkflowCatalog({
    ...(scopeId ? { projectId: scopeId } : {}),
    includeModels: true,
    includeSkills: true,
  });
  const projects = catalog.data?.projects ?? [];
  const providers = catalog.data?.providers ?? [];
  const skills = catalog.data?.skills ?? [];
  const project = projectById(projects, scopeId);
  const projectKey = project?.id ?? null;
  const environment = project?.environments[0] ?? null;
  const repoPath = environment?.path ?? project?.defaultPath ?? null;

  const presets = useWorkflowPresets({ projectKey, repoPath });
  const profiles = useWorkflowProfiles();
  const policy = useWorkflowPolicy(projectKey);
  const actions = useWorkflowActions();
  const [tab, setTab] = useState<"presets" | "profiles" | "policy">("presets");

  return (
    <SettingsSection
      title="Workflow Harness"
      description="四层预设、能力画像与级联、硬安全策略。写操作落到唯一物理真相所在的那一层。"
    >
      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-muted-foreground">作用域</span>
          <ProjectSelect projects={projects} value={scopeId} onChange={setScopeId}
            allLabel="全局配置" label="作用域" loading={catalog.loading} />
        </div>
        <p className="text-[11px] text-subtle-foreground">
          {project
            ? `「${project.name}」的预设按仓内 → 项目外置 → 全局 → 内置解析；门禁自动检测用 ${repoPath ?? "该项目的默认路径"}。`
            : "当前是全局配置：编辑全局预设、全局底线与能力画像。选一个项目即可编辑它的项目层与门禁。"}
        </p>
        {catalog.error ? <EmptyState message={catalog.error} /> : null}

        <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
          <TabsList className="w-full">
            <TabsTrigger value="presets" className="flex-1">预设</TabsTrigger>
            <TabsTrigger value="profiles" className="flex-1">能力画像</TabsTrigger>
            <TabsTrigger value="policy" className="flex-1">硬安全策略</TabsTrigger>
          </TabsList>
          <TabsContent value="presets" className="min-w-0">
            <PresetManager
              presets={presets.data?.presets ?? []}
              loading={presets.loading}
              error={presets.error}
              projectKey={projectKey}
              repoPath={repoPath}
              profiles={profiles.data?.profiles ?? []}
              skills={skills}
              actions={actions}
            />
          </TabsContent>
          <TabsContent value="profiles" className="min-w-0">
            {profiles.error ? (
              <EmptyState message={profiles.error} />
            ) : (
              <ProfilesEditor profiles={profiles.data?.profiles ?? []} providers={providers} skills={skills} actions={actions} />
            )}
          </TabsContent>
          <TabsContent value="policy" className="min-w-0">
            {policy.data ? (
              <PolicyEditor
                bundle={policy.data}
                projectId={projectKey}
                repoPath={repoPath}
                hostId={environment?.hostId ?? project?.defaultHostId ?? null}
                actions={actions}
              />
            ) : (
              <EmptyState message={policy.error ?? "正在读取策略…"} />
            )}
          </TabsContent>
        </Tabs>
      </div>
    </SettingsSection>
  );
}

function PresetManager({
  presets, loading, error, projectKey, repoPath, profiles, skills, actions }: {
  readonly presets: readonly PresetSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly profiles: Parameters<typeof ProfilesEditor>[0]["profiles"];
  readonly skills: Parameters<typeof ProfilesEditor>[0]["skills"];
  readonly actions: WorkflowActionState;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [targetId, setTargetId] = useState("");
  const [spec, setSpec] = useState<ActionInput<"preset.save">["spec"] | null>(null);
  const [graph, setGraph] = useState<WorkflowGraphView | null>(null);
  const [edited, setEdited] = useState<WorkflowGraphView | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [skillDraft, setSkillDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [copyScope, setCopyScope] = useState<WritablePresetScope>("global");
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PresetSummary | null>(null);
  const location = {
    ...(projectKey === null ? {} : { projectKey }),
    ...(repoPath === null ? {} : { repoPath }) };
  const writable = (scope: WritablePresetScope): boolean =>
    scope === "global" || (scope === "project_external" ? projectKey !== null : repoPath !== null);

  const expand = async (preset: PresetSummary) => {
    const key = `${preset.scope}:${preset.id}`;
    if (openKey === key) {
      setOpenKey(null);
      setEdited(null);
      setEditing(false);
      return;
    }
    setOpenKey(key);
    setTitle(preset.title);
    setTargetId(preset.id);
    setSpec(null);
    setGraph(null);
    setEdited(null);
    setSelectedNodeId(null);
    setEditing(false);
    setEditError(null);
    setNotice(null);
    // A read through `getPreset` must not invalidate the whole cache: expanding
    // a preset used to refetch every mounted query.
    const loaded = await actions.getPreset(preset.id, preset.scope, location);
    if (!loaded) return;
    setSpec(loaded.spec);
    setGraph(loaded.graph);
    setSelectedNodeId(loaded.graph.nodes[0]?.id ?? null);
  };

  const specToWrite = (preset: PresetSummary): ActionInput<"preset.save">["spec"] | null => {
    if (edited) {
      const id = targetId.trim() || preset.id;
      return graphToSpec({ ...edited, id }, title.trim() || preset.title);
    }
    return spec;
  };

  const write = async (preset: PresetSummary, scope: WritablePresetScope) => {
    const body = specToWrite(preset);
    if (!body) return;
    const saved = await actions.savePreset({
      id: targetId.trim() || preset.id, title: title.trim() || preset.title,
      scope, spec: body, overwrite: true, ...location });
    if (saved) setNotice(`已写入${PRESET_SCOPE_LABELS[saved.scope].label}：${saved.id}`);
  };

  const patch = (patchBody: NodePatch) => {
    if (!graph || selectedNodeId === null) return;
    const result = patchNode(edited ?? graph, selectedNodeId, patchBody);
    if (!result.ok) { setEditError(result.error); return; }
    setEdited(result.graph);
    setEditError(null);
  };

  const updateSeats = (entries: readonly Record<string, unknown>[]) => {
    if (!graph || selectedNodeId === null) return;
    const result = setFanoutEntries(edited ?? graph, selectedNodeId, entries);
    if (!result.ok) { setEditError(result.error); return; }
    setEdited(result.graph);
    setEditError(null);
  };

  if (loading) return <EmptyState message="正在读取四层预设…" />;
  if (error) return <EmptyState message={error} />;
  if (presets.length === 0) return <EmptyState message="没有任何预设文件。" />;
  const counts = WRITABLE.map(
    (entry) => `${PRESET_SCOPE_LABELS[entry.scope].label} ${presets.filter((preset) => preset.scope === entry.scope).length}`,
  ).join(" · ");

  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[11px] text-muted-foreground">
        同名只显示生效的那一层（仓内 &gt; 项目外置 &gt; 全局 &gt; 内置）。{counts}
      </p>
      <SettingsRowList>
        {presets.map((preset) => {
        const meta = PRESET_SCOPE_LABELS[preset.scope];
        const own = preset.scope === "global" || preset.scope === "project_external" || preset.scope === "project_repo";
        const open = openKey === `${preset.scope}:${preset.id}`;
        const shown = edited ?? graph;
        const selected = shown?.nodes.find((node: WorkflowNodeSpec) => node.id === selectedNodeId) ?? null;
        const seats = selected?.kind === "fanout" && selected.items.kind === "static" ? selected.items.entries : null;
          return (
            <SettingsRow key={`${preset.scope}:${preset.id}`} className="flex-col items-stretch gap-1.5 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge variant={meta.variant}>{meta.label}</Badge>
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                  {preset.title}
                  <span className="ml-1.5 font-mono text-[11px] text-subtle-foreground">{preset.id}</span>
                </span>
                <Button type="button" size="sm" variant="ghost" onClick={() => void expand(preset)}>
                  {open ? "收起" : "管理"}
                </Button>
              </div>
              {open ? (
                <div className="space-y-1.5 rounded-md border border-border px-2 py-1.5">
                  {preset.scope === "builtin" ? (
                    <p className="text-[11px] text-muted-foreground">
                      内置预设只读：编辑会自动 Fork 到你选择的可写层，也可以换一个新 ID。
                    </p>
                  ) : null}
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Input value={targetId} aria-label="预设 ID" className="min-w-0 flex-1 font-mono" onChange={(event) => setTargetId(event.target.value)} />
                    <Input value={title} aria-label="预设名称" className="min-w-0 flex-1" onChange={(event) => setTitle(event.target.value)} />
                    {own && writable(preset.scope as WritablePresetScope) ? (
                      <Button type="button" size="sm" variant="outline" disabled={actions.pending !== null || (spec === null && edited === null)} onClick={() => void write(preset, preset.scope as WritablePresetScope)}>
                        保存到该层
                      </Button>
                    ) : null}
                  </div>

                  {shown === null ? <p className="text-[11px] text-subtle-foreground">正在读取预设图…</p> : (
                    <div className="space-y-1">
                      <div className="rounded-md border border-border p-1.5">
                        <WorkflowDagCanvas graph={shown} compact selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId} />
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Button type="button" size="sm" variant={editing ? "secondary" : "outline"} onClick={() => setEditing(!editing)}>
                          {editing ? "结束节点编辑" : "编辑节点"}
                        </Button>
                        {edited ? (
                          <>
                            <Badge variant="secondary">有未保存的节点修改</Badge>
                            <Button type="button" size="sm" variant="ghost" onClick={() => setEdited(null)}>放弃修改</Button>
                          </>
                        ) : null}
                        <span className="min-w-0 text-[11px] text-subtle-foreground">
                          节点修改会以图的形式写回该层预设。
                        </span>
                      </div>
                      {editing && selected ? (
                        <div className="rounded-md border border-border px-2 py-1.5">
                          <NodeEditor
                            node={selected}
                            profiles={profiles}
                            availableSkills={skills}
                            skillDraft={skillDraft}
                            onSkillDraft={setSkillDraft}
                            onPatch={patch}
                            seats={seats}
                            onSeats={updateSeats}
                          />
                        </div>
                      ) : null}
                      {editError ? <p className="text-[11px] text-destructive">{editError}</p> : null}
                    </div>
                  )}

                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Select value={copyScope} onValueChange={(value) => setCopyScope(value as WritablePresetScope)}>
                      <SelectTrigger aria-label="目标层" className="w-32"><SelectValue placeholder="目标层" /></SelectTrigger>
                      <SelectContent>
                        {WRITABLE.map((entry) => (
                          <SelectItem key={entry.scope} value={entry.scope} disabled={!writable(entry.scope)}>
                            {PRESET_SCOPE_LABELS[entry.scope].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button type="button" size="sm" disabled={actions.pending !== null || !writable(copyScope) || (spec === null && edited === null)} onClick={() => void write(preset, copyScope)}>
                      {preset.scope === "builtin" ? "Fork 到该层" : "复制 / 改名到该层"}
                    </Button>
                    {own ? (
                      <Button type="button" size="sm" variant="ghost" className="ml-auto text-destructive" onClick={() => setDeleting(preset)}>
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
              ) : null}
            </SettingsRow>
        );
        })}
      </SettingsRowList>

      <ConfirmDeleteDialog open={deleting !== null} onOpenChange={(open) => (open ? undefined : setDeleting(null))}>
        {deleting ? (
          <ConfirmDeleteDialogContent
            title="删除这一层预设"
            description={`${deleting.title}（${deleting.id}）将从${PRESET_SCOPE_LABELS[deleting.scope].label}删除；同名的低层预设会重新生效。`}
            confirmLabel="删除"
            pending={actions.pending !== null}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              void actions
                .deletePreset(deleting.id, deleting.scope as WritablePresetScope, location)
                .then((deleted) => {
        setDeleting(null);
        if (deleted) setOpenKey(null);
        });
        }}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}
