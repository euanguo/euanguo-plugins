import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { SettingsSection } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, useBbNavigate, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import {
  useWorkflowActions, useWorkflowCatalog, useWorkflowPolicy, useWorkflowProfiles,
} from "../../hooks/use-workflow-data.ts";
import { ProjectSelect, projectById } from "../ui/catalog-pickers.tsx";
import { PolicyEditor } from "./PolicyEditor.tsx";
import { ProfilesEditor } from "./ProfileEditor.tsx";

/**
 * What decides how a run behaves: the capability profiles a node resolves
 * through, and how tight the hard policy is.
 *
 * Two doors, one surface. Inside Workbench's 配置 space it drops the outer
 * `<SettingsSection>` header and uses the Workbench project switcher; inside BB's
 * global Settings it keeps the header and points at the studio, because the
 * presets and single-node packs live there now.
 */
export function WorkflowSettingsSection({
  initialProjectId = null, embedded = false,
}: PluginSettingsSectionProps & {
  readonly initialProjectId?: string | null;
  readonly embedded?: boolean;
}) {
  const contextProjectId = useBbContext().projectId;
  const navigate = useBbNavigate();
  const [scopeId, setScopeId] = useState<string | null>(initialProjectId ?? contextProjectId);
  const catalog = useWorkflowCatalog({
    ...(scopeId ? { projectId: scopeId } : {}),
    includeModels: true, includeSkills: true });
  const projects = catalog.data?.projects ?? [];
  const providers = catalog.data?.providers ?? [];
  const skills = catalog.data?.skills ?? [];
  const project = projectById(projects, scopeId);
  const projectKey = project?.id ?? null;
  const environment = project?.environments[0] ?? null;
  const repoPath = environment?.path ?? project?.defaultPath ?? null;
  const profiles = useWorkflowProfiles();
  const policy = useWorkflowPolicy(projectKey);
  const actions = useWorkflowActions();
  const [tab, setTab] = useState<"profiles" | "policy">("profiles");

  const body = (
    <div className="wh-root @container min-w-0 space-y-2">
      {embedded ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-muted-foreground">作用域</span>
          <div className="min-w-0 flex-1 basis-44">
            <ProjectSelect projects={projects} value={scopeId} onChange={setScopeId}
              allLabel="全局配置" label="作用域" loading={catalog.loading} />
          </div>
          <Button type="button" size="sm" variant="outline" className="ml-auto shrink-0"
            onClick={() => navigate.toPluginPanel("workflow-harness", { subPath: "studio" })}>
            前往工作室编排工作流与单节点 ↗
          </Button>
        </div>
      )}
      {project ? (
        <p className="min-w-0 break-all text-[11px] text-subtle-foreground">
          「{project.name}」的门禁自动检测用 {repoPath ?? "该项目的默认路径"}。
        </p>
      ) : null}
      {catalog.error ? <EmptyState message={catalog.error} /> : null}

      <Tabs value={tab} onValueChange={(value) => setTab(value === "policy" ? "policy" : "profiles")}>
        <TabsList className="w-full">
          <TabsTrigger value="profiles" className="flex-1">能力画像</TabsTrigger>
          <TabsTrigger value="policy" className="flex-1">硬安全策略与门禁</TabsTrigger>
        </TabsList>
        <TabsContent value="profiles" className="min-w-0">
          {profiles.error ? <EmptyState message={profiles.error} /> : (
            <ProfilesEditor profiles={profiles.data?.profiles ?? []} providers={providers}
              skills={skills} actions={actions} />
          )}
        </TabsContent>
        <TabsContent value="policy" className="min-w-0">
          {policy.data ? (
            <PolicyEditor bundle={policy.data} projectId={projectKey} repoPath={repoPath}
              hostId={environment?.hostId ?? project?.defaultHostId ?? null} actions={actions} />
          ) : <EmptyState message={policy.error ?? "正在读取策略…"} />}
        </TabsContent>
      </Tabs>
    </div>
  );

  if (embedded) return body;
  return (
    <SettingsSection title="Workflow Harness" description="能力画像与级联、硬安全策略。工作流与单节点技能包在工作室里编排。" bodyClassName="min-w-0 overflow-hidden">
      {body}
    </SettingsSection>
  );
}
