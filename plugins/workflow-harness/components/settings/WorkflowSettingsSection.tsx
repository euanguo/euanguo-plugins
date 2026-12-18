import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { SettingsRow, SettingsRowList, SettingsSection, SettingsWithControl } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import type { PresetScope, WritablePresetScope } from "../../lib/domain-types.ts";
import {
  useWorkflowActions, useWorkflowPolicy, useWorkflowPresets, useWorkflowProfiles,
  type ActionInput, type ActionOutput, type PresetSummary, type WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { PolicyEditor } from "./PolicyEditor.tsx";
import { ProfilesEditor } from "./ProfileEditor.tsx";

/**
 * Settings for what decides a run's behavior: which preset it started from,
 * which model cascade a profile may use, how tight the hard policy is, and the
 * read-only M3 import from the legacy plugin. Preset ids resolve top-down, so
 * each row names the scope it won from and every read/write is project-scoped;
 * a write may target a new id, which is how a builtin is forked under a name.
 */
const SCOPE_META: Record<PresetScope, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" }, global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" }, dynamic: { label: "动态", variant: "outline" },
};

const WRITABLE: readonly { scope: WritablePresetScope; label: string }[] = [
  { scope: "global", label: "全局" },
  { scope: "project_external", label: "项目外置" },
  { scope: "project_repo", label: "项目仓内" },
];

export function WorkflowSettingsSection(_props: PluginSettingsSectionProps) {
  const projectKey = useBbContext().projectId;
  const presets = useWorkflowPresets({ projectKey });
  const profiles = useWorkflowProfiles();
  const policy = useWorkflowPolicy(projectKey);
  const actions = useWorkflowActions();
  const [tab, setTab] = useState<"presets" | "profiles" | "policy" | "migration">("presets");

  return (
    <SettingsSection
      title="Workflow Harness"
      description="四层预设、能力画像与级联、硬安全策略，以及从 spec-harness 的只读导入。写操作落到唯一物理真相所在的那一层。"
    >
      <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
        <TabsList className="w-full">
          <TabsTrigger value="presets" className="flex-1">预设</TabsTrigger>
          <TabsTrigger value="profiles" className="flex-1">能力画像</TabsTrigger>
          <TabsTrigger value="policy" className="flex-1">硬安全策略</TabsTrigger>
          <TabsTrigger value="migration" className="flex-1">迁移</TabsTrigger>
        </TabsList>
        <TabsContent value="presets" className="min-w-0">
          <PresetManager
            presets={presets.data?.presets ?? []}
            loading={presets.loading}
            error={presets.error}
            projectKey={projectKey}
            actions={actions}
          />
        </TabsContent>
        <TabsContent value="profiles" className="min-w-0">
          {profiles.error ? (
            <EmptyState message={profiles.error} />
          ) : (
            <ProfilesEditor profiles={profiles.data?.profiles ?? []} actions={actions} />
          )}
        </TabsContent>
        <TabsContent value="policy" className="min-w-0">
          {policy.data ? (
            <PolicyEditor bundle={policy.data} global={policy.data.global} projectId={projectKey ?? ""} actions={actions} />
          ) : (
            <EmptyState message={policy.error ?? "正在读取策略…"} />
          )}
        </TabsContent>
        <TabsContent value="migration" className="min-w-0">
          <SpecHarnessImport actions={actions} />
        </TabsContent>
      </Tabs>
    </SettingsSection>
  );
}

function PresetManager({
  presets, loading, error, projectKey, actions,
}: {
  readonly presets: readonly PresetSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly projectKey: string | null;
  readonly actions: WorkflowActionState;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [targetId, setTargetId] = useState("");
  const [spec, setSpec] = useState<ActionInput<"preset.save">["spec"] | null>(null);
  const [copyScope, setCopyScope] = useState<WritablePresetScope>("global");
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PresetSummary | null>(null);
  const scopeOf = () => (projectKey === null ? {} : { projectKey });

  const expand = async (preset: PresetSummary) => {
    const key = `${preset.scope}:${preset.id}`;
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    setOpenKey(key);
    setTitle(preset.title);
    setTargetId(preset.id);
    setSpec(null);
    setNotice(null);
    const loaded = await actions.call("preset.get", { id: preset.id, scope: preset.scope, ...scopeOf() });
    if (loaded) setSpec(loaded.preset.spec);
  };

  const write = async (preset: PresetSummary, scope: WritablePresetScope) => {
    if (!spec) return;
    const saved = await actions.savePreset({
      id: targetId.trim() || preset.id, title: title.trim() || preset.title,
      scope, spec, overwrite: true, ...scopeOf(),
    });
    if (saved) setNotice(`已写入 ${saved.scope}：${saved.id}`);
  };

  if (loading) return <EmptyState message="正在读取四层预设…" />;
  if (error) return <EmptyState message={error} />;
  if (presets.length === 0) return <EmptyState message="没有任何预设文件。" />;
  const counts = WRITABLE.map(
    (entry) => `${entry.label} ${presets.filter((preset) => preset.scope === entry.scope).length}`,
  ).join(" · ");

  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[11px] text-muted-foreground">
        同名只显示生效的那一层（仓内 &gt; 项目外置 &gt; 全局 &gt; 内置）。{counts}
      </p>
      <SettingsRowList>
        {presets.map((preset) => {
          const meta = SCOPE_META[preset.scope];
          const writable = preset.scope !== "builtin" && preset.scope !== "dynamic";
          const open = openKey === `${preset.scope}:${preset.id}`;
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
                    <Input value={targetId} aria-label="预设 ID" className="min-w-0 flex-1 font-mono"
                      onChange={(event) => setTargetId(event.target.value)} />
                    <Input value={title} aria-label="预设名称" className="min-w-0 flex-1"
                      onChange={(event) => setTitle(event.target.value)} />
                    {writable ? (
                      <Button type="button" size="sm" variant="outline"
                        disabled={actions.pending !== null || spec === null}
                        onClick={() => void write(preset, preset.scope as WritablePresetScope)}>
                        保存名称
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Select value={copyScope} onValueChange={(value) => setCopyScope(value as WritablePresetScope)}>
                      <SelectTrigger aria-label="目标层" className="w-32"><SelectValue placeholder="目标层" /></SelectTrigger>
                      <SelectContent>
                        {WRITABLE.map((entry) => (
                          <SelectItem key={entry.scope} value={entry.scope}>{entry.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button type="button" size="sm" disabled={actions.pending !== null || spec === null}
                      onClick={() => void write(preset, copyScope)}>
                      {preset.scope === "builtin" ? "Fork 到该层" : "复制 / 改名到该层"}
                    </Button>
                    {writable ? (
                      <Button type="button" size="sm" variant="ghost" className="ml-auto text-destructive"
                        onClick={() => setDeleting(preset)}>
                        删除该层
                      </Button>
                    ) : null}
                  </div>
                  {spec === null ? <p className="text-[11px] text-subtle-foreground">正在读取预设规格…</p> : null}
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
            description={`${deleting.title}（${deleting.id}）将从 ${deleting.scope} 删除；同名的低层预设会重新生效。`}
            confirmLabel="删除"
            pending={actions.pending !== null}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              void actions
                .deletePreset(deleting.id, deleting.scope as WritablePresetScope, scopeOf())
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

type ImportResult = ActionOutput<"migration.import_spec_harness">;

function SpecHarnessImport({ actions }: { readonly actions: WorkflowActionState }) {
  const [dbPath, setDbPath] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const busy = actions.pending !== null;

  const runImport = async (dryRun: boolean) => {
    if (!dbPath.trim()) return;
    const result = await actions.importSpecHarness({
      specHarnessDbPath: dbPath.trim(),
      ...(projectKey.trim() ? { projectKey: projectKey.trim() } : {}),
      dryRun,
    });
    if (result) setPreview(result);
  };

  return (
    <div className="min-w-0 space-y-3">
      <SettingsRowList>
        <SettingsWithControl label="spec-harness 数据库路径"
          description="只读打开旧插件的 SQLite 库；源库与源文件永远不会被写入。">
          <Input value={dbPath} onChange={(event) => setDbPath(event.target.value)}
            aria-label="spec-harness 数据库路径" placeholder="/data/sample-portal/spec-harness.db" className="min-w-0" />
        </SettingsWithControl>
        <SettingsWithControl label="只导入某个项目（可选）"
          description="匹配 spec-harness 的 project_key 或 bb_project_id。">
          <Input value={projectKey} onChange={(event) => setProjectKey(event.target.value)}
            aria-label="项目 key" placeholder="acme-app" className="min-w-0" />
        </SettingsWithControl>
        <SettingsRow className="flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy || !dbPath.trim()}
            onClick={() => void runImport(true)}>
            Dry-Run 预览
          </Button>
          <Button type="button" size="sm"
            disabled={busy || preview === null || !preview.sourceFound || preview.dryRun === false}
            onClick={() => void runImport(false)}>
            应用导入
          </Button>
          <span className="text-[11px] text-muted-foreground">
            先预览再应用；级联按顺序合并，门禁与受保护 glob 只做单调收紧。
          </span>
        </SettingsRow>
      </SettingsRowList>

      {preview ? (
        <div className="space-y-2 rounded-md border border-border px-3 py-2 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant={preview.sourceFound ? "secondary" : "destructive"}>
              {preview.sourceFound ? "源库已读取" : "源库缺失"}
            </Badge>
            <Badge variant="outline">{preview.dryRun ? "Dry-Run" : "已应用"}</Badge>
            <span className="text-muted-foreground">
              {preview.importedProfiles.length} 个画像 · {preview.importedPolicies.length} 个项目策略 ·{" "}
              {preview.importedHoldoutsCount} 条 holdout
            </span>
          </div>
          {preview.importedProfiles.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              画像：{preview.importedProfiles.map((profile) => `${profile.id}（${profile.candidates.length} 级）`).join("、")}
            </p>
          ) : null}
          {preview.importedPolicies.map((policy) => (
            <p key={policy.projectId} className="text-[11px] text-muted-foreground">
              <span className="font-mono text-foreground">{policy.projectId}</span>：fast {policy.fast.length} ·
              milestone {policy.milestone.length} · holdout {policy.holdout.length} · globs {policy.protectedGlobs.length}
            </p>
          ))}
          {preview.warnings.length > 0 ? (
            <ul className="space-y-0.5">
              {preview.warnings.slice(0, 8).map((warning) => (
                <li key={warning} className="text-[11px] text-amber-700 dark:text-amber-300">{warning}</li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-muted-foreground">没有警告。</p>
          )}
        </div>
      ) : null}
      {actions.error ? <p className="text-xs text-destructive">{actions.error}</p> : null}
    </div>
  );
}
