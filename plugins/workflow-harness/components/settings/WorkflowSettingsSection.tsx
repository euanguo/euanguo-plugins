import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { SettingsSection } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import type { PresetScope, WritablePresetScope } from "../../lib/domain-types.ts";
import {
  useWorkflowActions,
  useWorkflowPolicy,
  useWorkflowPresets,
  useWorkflowProfiles,
  type ActionInput,
  type PresetSummary,
  type WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import { PolicyEditor, ProfilesEditor } from "./ProfileAndPolicyEditors.tsx";

/**
 * Settings for the three things that decide what a run can do: which preset it
 * started from, which model cascade a profile may use, and how tight the hard
 * policy is. Preset ids resolve top-down, so the list shows the winning scope
 * per id and every write names the scope it writes to.
 */

const SCOPE_META: Record<PresetScope, { label: string; variant: "default" | "secondary" | "outline" | "destructive" }> = {
  builtin: { label: "内置", variant: "outline" },
  global: { label: "全局", variant: "secondary" },
  project_external: { label: "项目外置", variant: "default" },
  project_repo: { label: "项目仓内", variant: "destructive" },
  dynamic: { label: "动态", variant: "outline" },
};

const WRITABLE: readonly { scope: WritablePresetScope; label: string }[] = [
  { scope: "global", label: "全局" },
  { scope: "project_external", label: "项目外置" },
  { scope: "project_repo", label: "项目仓内" },
];

export function WorkflowSettingsSection(_props: PluginSettingsSectionProps) {
  const context = useBbContext();
  const presets = useWorkflowPresets();
  const profiles = useWorkflowProfiles();
  const policy = useWorkflowPolicy(context.projectId);
  const actions = useWorkflowActions();
  const [tab, setTab] = useState<"presets" | "profiles" | "policy">("presets");

  return (
    <SettingsSection
      title="Workflow Harness"
      description="四层预设、能力画像与级联、硬安全策略。写操作落到唯一物理真相所在的那一层。"
    >
      <div className="min-w-0 p-3">
        <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
          <TabsList className="w-full">
            <TabsTrigger value="presets" className="flex-1">
              预设
            </TabsTrigger>
            <TabsTrigger value="profiles" className="flex-1">
              能力画像
            </TabsTrigger>
            <TabsTrigger value="policy" className="flex-1">
              硬安全策略
            </TabsTrigger>
          </TabsList>

          <TabsContent value="presets" className="min-w-0">
            <PresetManager presets={presets.data?.presets ?? []} loading={presets.loading} error={presets.error} actions={actions} />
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
              <PolicyEditor bundle={policy.data} global={policy.data.global} projectId={context.projectId ?? ""} actions={actions} />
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
  presets,
  loading,
  error,
  actions,
}: {
  readonly presets: readonly PresetSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly actions: WorkflowActionState;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [spec, setSpec] = useState<ActionInput<"preset.save">["spec"] | null>(null);
  const [copyScope, setCopyScope] = useState<WritablePresetScope>("global");
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PresetSummary | null>(null);

  const keyOf = (preset: PresetSummary) => `${preset.scope}:${preset.id}`;

  const expand = async (preset: PresetSummary) => {
    const key = keyOf(preset);
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    setOpenKey(key);
    setTitle(preset.title);
    setSpec(null);
    setNotice(null);
    const loaded = await actions.call("preset.get", {
      id: preset.id,
      scope: preset.scope,
    });
    if (loaded) setSpec(loaded.preset.spec);
  };

  const write = async (id: string, nextTitle: string, scope: WritablePresetScope, overwrite: boolean) => {
    if (!spec) return;
    const saved = await actions.savePreset({ id, title: nextTitle, scope, spec, overwrite });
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

      <ul className="min-w-0 divide-y divide-border">
        {presets.map((preset) => {
          const key = keyOf(preset);
          const meta = SCOPE_META[preset.scope];
          const writable = preset.scope !== "builtin" && preset.scope !== "dynamic";
          return (
            <li key={key} className="min-w-0 py-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge variant={meta.variant}>{meta.label}</Badge>
                <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                  {preset.title}
                  <span className="ml-1.5 font-mono text-[11px] text-subtle-foreground">{preset.id}</span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void expand(preset);
                  }}
                >
                  {openKey === key ? "收起" : "管理"}
                </Button>
              </div>

              {openKey === key ? (
                <div className="mt-1.5 space-y-1.5 rounded-md border border-border px-2 py-1.5">
                  {preset.scope === "builtin" ? (
                    <p className="text-[11px] text-muted-foreground">
                      内置预设只读：编辑会自动 Fork 到你选择的可写层。
                    </p>
                  ) : null}
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Input
                      value={title}
                      aria-label="预设名称"
                      className="min-w-0 flex-1"
                      onChange={(event) => setTitle(event.target.value)}
                    />
                    {writable ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={actions.pending !== null || spec === null}
                        onClick={() => {
                          void write(
                            preset.id,
                            title.trim() || preset.title,
                            preset.scope as WritablePresetScope,
                            true,
                          );
                        }}
                      >
                        保存名称
                      </Button>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Select
                      value={copyScope}
                      onValueChange={(value) => setCopyScope(value as WritablePresetScope)}
                    >
                      <SelectTrigger aria-label="目标层" className="w-32">
                        <SelectValue placeholder="目标层" />
                      </SelectTrigger>
                      <SelectContent>
                        {WRITABLE.map((entry) => (
                          <SelectItem key={entry.scope} value={entry.scope}>
                            {entry.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      size="sm"
                      disabled={actions.pending !== null || spec === null}
                      onClick={() => {
                        void write(preset.id, title.trim() || preset.title, copyScope, true);
                      }}
                    >
                      {preset.scope === "builtin" ? "Fork 到该层" : "复制到该层"}
                    </Button>
                    {writable ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="ml-auto text-destructive"
                        onClick={() => setDeleting(preset)}
                      >
                        删除该层
                      </Button>
                    ) : null}
                  </div>
                  {spec === null ? (
                    <p className="text-[11px] text-subtle-foreground">正在读取预设规格…</p>
                  ) : null}
                  {notice ? <p className="text-[11px] text-muted-foreground">{notice}</p> : null}
                  {actions.error ? <p className="text-[11px] text-destructive">{actions.error}</p> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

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
                .deletePreset(deleting.id, deleting.scope as WritablePresetScope)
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
