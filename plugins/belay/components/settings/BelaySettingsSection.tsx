import { useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { SettingsSection } from "@bb-ui/settings-section";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useBbContext, useBbNavigate, type PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";
import {
  useBelayActions,
  useBelayCatalog,
  useBelayPolicy,
  useBelayProfiles,
} from "../../hooks/use-belay-data.ts";
import { ProjectSelect, projectById } from "../ui/catalog-pickers.tsx";
import { PolicyEditor } from "./PolicyEditor.tsx";
import { ProfilesEditor } from "./ProfileEditor.tsx";

/** Two doors, one surface: embedded in Workbench 配置 space and standalone in BB Settings. */
export function BelaySettingsSection({
  initialProjectId = null,
  embedded = false,
}: PluginSettingsSectionProps & {
  readonly initialProjectId?: string | null;
  readonly embedded?: boolean;
}) {
  const contextProjectId = useBbContext().projectId;
  const navigate = useBbNavigate();
  const [scopeId, setScopeId] = useState<string | null>(initialProjectId ?? contextProjectId);
  const effectiveProjectId = embedded ? initialProjectId : scopeId;
  const catalog = useBelayCatalog({
    ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
    sections: ["projects", "providers"],
  });
  const projects = catalog.data?.projects ?? [];
  const providers = catalog.data?.providers ?? [];
  const project = projectById(projects, effectiveProjectId);
  const projectKey = project?.id ?? null;
  const environment = project?.environments[0] ?? null;
  const repoPath = environment?.path ?? project?.defaultPath ?? null;
  const hostId = environment?.hostId ?? project?.defaultHostId ?? null;
  const profiles = useBelayProfiles();
  const policy = useBelayPolicy(projectKey);
  const actions = useBelayActions();
  const [tab, setTab] = useState<"profiles" | "policy">("policy");

  const body = (
    <div className="belay-root @container min-w-0 space-y-2">
      {embedded ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-muted-foreground">作用域</span>
          <div className="min-w-0 flex-1 basis-44">
            <ProjectSelect
              projects={projects}
              value={scopeId}
              onChange={setScopeId}
              allLabel="全局配置"
              label="作用域"
              loading={catalog.loading}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto shrink-0"
            onClick={() => navigate.toPluginPanel("belay", { subPath: "skills" })}
          >
            前往技能体检 ↗
          </Button>
        </div>
      )}
      {project ? (
        <p className="min-w-0 break-all text-[11px] text-subtle-foreground">
          「{project.name}」门禁自动检测路径：{repoPath ?? "该项目的默认路径"}
        </p>
      ) : null}
      {catalog.error ? <EmptyState message={catalog.error} /> : null}

      <Tabs value={tab} onValueChange={(value) => setTab(value === "profiles" ? "profiles" : "policy")}>
        <TabsList className="w-full">
          <TabsTrigger value="policy" className="flex-1">单调安全策略与门禁</TabsTrigger>
          <TabsTrigger value="profiles" className="flex-1">盲审席位画像</TabsTrigger>
        </TabsList>
        <TabsContent value="policy" className="min-w-0">
          {policy.data ? (
            <PolicyEditor
              bundle={policy.data}
              projectId={projectKey}
              repoPath={repoPath}
              hostId={hostId}
              actions={actions}
            />
          ) : (
            <EmptyState message={policy.error ?? "正在读取策略…"} />
          )}
        </TabsContent>
        <TabsContent value="profiles" className="min-w-0">
          {profiles.error ? (
            <EmptyState message={profiles.error} />
          ) : (
            <ProfilesEditor
              profiles={profiles.data?.profiles ?? []}
              providers={providers}
              actions={actions}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );

  if (embedded) return body;
  return (
    <SettingsSection
      title="Belay"
      description="单调安全策略、三档宿主机门禁与异构盲审席位配置。"
      bodyClassName="min-w-0 overflow-hidden"
    >
      {body}
    </SettingsSection>
  );
}
