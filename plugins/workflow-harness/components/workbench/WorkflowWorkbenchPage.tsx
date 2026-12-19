import { useEffect, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useBbContext, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { parseWorkbenchSubPath } from "../../hooks/cockpit-logic.ts";
import { notifyWorkflowChanged, useWorkflowCatalog } from "../../hooks/use-workflow-data.ts";
import { WorkflowSettingsSection } from "../settings/WorkflowSettingsSection.tsx";
import { StudioView } from "../studio/StudioView.tsx";
import { ProjectSelect, projectById } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_MARK_ICON, WORKFLOW_RETRY_ICON } from "../ui/workflow-glyphs.tsx";
import { SessionCockpitView } from "./SessionCockpitView.tsx";

/** Full 3-space Workbench: 任务总览 (sessions) | 工作室 (studio) | 配置 (config). */

type SpaceKey = "sessions" | "studio" | "config";

const SPACES: readonly { id: SpaceKey; label: string }[] = [
  { id: "sessions", label: "任务总览" },
  { id: "studio", label: "工作室" },
  { id: "config", label: "配置" },
];

export function WorkflowWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const contextProjectId = useBbContext().projectId;
  const parsed = parseWorkbenchSubPath(subPath);

  const [space, setSpace] = useState<SpaceKey>(parsed.space);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    parsed.space === "sessions" ? parsed.sessionId : null,
  );
  const [projectId, setProjectId] = useState<string | null>(contextProjectId);

  const parsedSessionId = parsed.space === "sessions" ? parsed.sessionId : null;
  useEffect(() => {
    setSpace(parsed.space);
    if (parsedSessionId) setSelectedSessionId(parsedSessionId);
  }, [parsed.space, parsedSessionId]);

  const catalog = useWorkflowCatalog({ ...(projectId ? { projectId } : {}) });
  const projects = catalog.data?.projects ?? [];
  const project = projectById(projects, projectId);
  const repoPath = project?.environments[0]?.path ?? project?.defaultPath ?? null;

  const switchSpace = (next: SpaceKey) => {
    setSpace(next);
    navigate.toPluginPanel("workflow-harness", { subPath: next === "sessions" ? "" : next });
  };

  const selectSession = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    navigate.toPluginPanel("workflow-harness", { subPath: `session/${sessionId}` });
  };

  return (
    <div className="wh-root flex h-full min-h-0 min-w-0 flex-col gap-3 p-3 md:p-4">
      <header className="flex shrink-0 min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            <Icon name={WORKFLOW_MARK_ICON} className="size-4 text-foreground" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-foreground">Workflow Harness</h1>
          </div>
          <nav className="flex shrink-0 items-center gap-1" aria-label="工作台导航">
            {SPACES.map((entry) => (
              <Button key={entry.id} type="button" size="sm"
                variant={space === entry.id ? "secondary" : "ghost"}
                onClick={() => switchSpace(entry.id)}>
                {entry.label}
              </Button>
            ))}
          </nav>
        </div>

        <div className="flex min-w-0 items-center gap-1.5">
          <div className="w-44 min-w-0 max-w-full sm:w-56">
            <ProjectSelect
              projects={projects}
              value={projectId}
              onChange={setProjectId}
              allLabel="全部项目"
              label="项目筛选"
              loading={catalog.loading}
            />
          </div>
          <Button type="button" size="icon" variant="outline" className="shrink-0"
            aria-label="刷新" onClick={notifyWorkflowChanged}>
            <Icon name={WORKFLOW_RETRY_ICON} className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {space === "sessions" ? (
          <SessionCockpitView
            projectId={projectId}
            selectedSessionId={selectedSessionId}
            onSelectSession={selectSession}
          />
        ) : space === "studio" ? (
          <StudioView
            projectKey={projectId}
            repoPath={repoPath}
            initialEditKind={parsed.space === "studio" ? parsed.editKind : undefined}
            initialEditId={parsed.space === "studio" ? parsed.editId : undefined}
          />
        ) : (
          <div className="wh-scroll min-h-0 flex-1 overflow-y-auto">
            <WorkflowSettingsSection embedded initialProjectId={projectId} />
          </div>
        )}
      </main>
    </div>
  );
}
