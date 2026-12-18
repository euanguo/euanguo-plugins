import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { SettingsSection } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import {
  useWorkflowActions, useWorkflowCatalog, useWorkflowNodePacks, useWorkflowPolicy,
  useWorkflowPresets, useWorkflowProfiles,
} from "../../hooks/use-workflow-data.ts";
import { ProjectSelect, projectById } from "../ui/catalog-pickers.tsx";
import { NodePackManager } from "./NodePackManager.tsx";
import { PolicyEditor } from "./PolicyEditor.tsx";
import { PresetManager } from "./PresetManager.tsx";
import { ProfilesEditor } from "./ProfileEditor.tsx";

/**
 * Settings for what decides a run's behavior: which preset or single-node pack
 * a mention resolves to, which model cascade a profile may use, and how tight
 * the hard policy is.
 *
 * One scope bar drives all tabs and both libraries: "全局配置" edits the global
 * floor plus global presets/packs, and a live BB project adds its external and
 * repository tiers plus gate auto-detection. No field asks for a typed project
 * or environment id.
 */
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
  const nodePacks = useWorkflowNodePacks({ projectKey, repoPath });
  const profiles = useWorkflowProfiles();
  const policy = useWorkflowPolicy(projectKey);
  const actions = useWorkflowActions();
  const [tab, setTab] = useState<"presets" | "profiles" | "policy">("presets");
  const [library, setLibrary] = useState<"presets" | "node-packs">("presets");

  return (
    <SettingsSection
      title="Workflow Harness"
      description="四层工作流与单节点技能包、能力画像与级联、硬安全策略。写操作落到唯一物理真相所在的那一层。"
    >
      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-muted-foreground">作用域</span>
          <ProjectSelect projects={projects} value={scopeId} onChange={setScopeId}
            allLabel="全局配置" label="作用域" loading={catalog.loading} />
        </div>
        <p className="text-[11px] text-subtle-foreground">
          {project
            ? `「${project.name}」的预设与技能包按仓内 → 项目外置 → 全局 → 内置解析；门禁自动检测用 ${repoPath ?? "该项目的默认路径"}。`
            : "当前是全局配置：编辑全局预设、全局技能包、全局底线与能力画像。选一个项目即可编辑它的项目层与门禁。"}
        </p>
        {catalog.error ? <EmptyState message={catalog.error} /> : null}

        <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
          <TabsList className="w-full">
            <TabsTrigger value="presets" className="flex-1">预设</TabsTrigger>
            <TabsTrigger value="profiles" className="flex-1">能力画像</TabsTrigger>
            <TabsTrigger value="policy" className="flex-1">硬安全策略</TabsTrigger>
          </TabsList>
          <TabsContent value="presets" className="min-w-0 space-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Button type="button" size="sm" variant={library === "presets" ? "secondary" : "ghost"}
                aria-pressed={library === "presets"} onClick={() => setLibrary("presets")}>
                工作流预设
              </Button>
              <Button type="button" size="sm" variant={library === "node-packs" ? "secondary" : "ghost"}
                aria-pressed={library === "node-packs"} onClick={() => setLibrary("node-packs")}>
                单节点技能包
              </Button>
            </div>
            {library === "presets" ? (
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
            ) : (
              <NodePackManager
                packs={nodePacks.data?.packs ?? []}
                loading={nodePacks.loading}
                error={nodePacks.error}
                projectKey={projectKey}
                repoPath={repoPath}
                profiles={profiles.data?.profiles ?? []}
                skills={skills}
                actions={actions}
              />
            )}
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
