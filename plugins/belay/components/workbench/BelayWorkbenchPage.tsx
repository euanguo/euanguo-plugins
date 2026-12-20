import { useEffect, useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useBbContext, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { parseWorkbenchSubPath } from "../../hooks/cockpit-logic.ts";
import { notifyBelayChanged, useBelayCatalog } from "../../hooks/use-belay-data.ts";
import { BelaySettingsSection } from "../settings/BelaySettingsSection.tsx";
import { SkillsAuditView } from "../skills/SkillsAuditView.tsx";
import { ProjectSelect, projectById } from "../ui/catalog-pickers.tsx";
import { BELAY_RETRY_ICON } from "../ui/belay-glyphs.tsx";
import { SessionCockpitView } from "./SessionCockpitView.tsx";

/** Full 3-space Workbench: 任务总览 (sessions) | 技能体检 (skills) | 配置 (config). */

type SpaceKey = "sessions" | "skills" | "config";

const SPACES: readonly { readonly id: SpaceKey; readonly label: string }[] = [
  { id: "sessions", label: "任务总览" },
  { id: "skills", label: "技能体检" },
  { id: "config", label: "配置" },
];

export function BelayWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const contextProjectId = useBbContext().projectId;
  const parsed = parseWorkbenchSubPath(subPath);

  const [space, setSpace] = useState<SpaceKey>(parsed.space);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    parsed.space === "sessions" ? parsed.sessionId : null,
  );
  const [projectId, setProjectId] = useState<string | null>(contextProjectId);
  const [skillsRefreshToken, setSkillsRefreshToken] = useState(0);

  const parsedSessionId = parsed.space === "sessions" ? parsed.sessionId : null;
  useEffect(() => {
    setSpace(parsed.space);
    if (parsedSessionId) setSelectedSessionId(parsedSessionId);
  }, [parsed.space, parsedSessionId]);

  const catalog = useBelayCatalog({ ...(projectId ? { projectId } : {}), sections: ["projects"] });
  const projects = catalog.data?.projects ?? [];
  const project = projectById(projects, projectId);
  const fallbackProject = project ?? projects[0] ?? null;
  const environment = fallbackProject?.environments[0] ?? null;
  const skillsRepoPath = environment?.path ?? fallbackProject?.defaultPath ?? null;
  const skillsHostId = environment?.hostId ?? fallbackProject?.defaultHostId ?? null;

  const projectPaths = useMemo(() => {
    if (!project) return null;
    const paths = [project.defaultPath, ...project.environments.map((e) => e.path)].filter(
      (p): p is string => typeof p === "string" && p.length > 0,
    );
    return paths.length > 0 ? [...new Set(paths)] : null;
  }, [project]);

  const switchSpace = (next: SpaceKey) => {
    setSpace(next);
    navigate.toPluginPanel("belay", { subPath: next === "sessions" ? "" : next });
  };

  const selectSession = (sessionId: string) => {
    setSelectedSessionId(sessionId);
    navigate.toPluginPanel("belay", { subPath: `session/${sessionId}` });
  };

  const handleRefresh = () => {
    notifyBelayChanged();
    setSkillsRefreshToken((n) => n + 1);
  };

  return (
    <div className="belay-root flex h-full min-h-0 min-w-0 flex-col gap-2.5 p-2.5 md:gap-3 md:p-4">
      <header className="flex shrink-0 min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <nav className="flex shrink-0 items-center gap-1" aria-label="Belay 工作台导航">
          {SPACES.map((entry) => (
            <Button
              key={entry.id}
              type="button"
              size="sm"
              variant={space === entry.id ? "secondary" : "ghost"}
              onClick={() => switchSpace(entry.id)}
            >
              {entry.label}
            </Button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:flex-none">
          <div className="min-w-0 flex-1 sm:w-56 sm:flex-none">
            <ProjectSelect
              projects={projects}
              value={projectId}
              onChange={setProjectId}
              allLabel="全部项目"
              label="项目筛选"
              loading={catalog.loading}
            />
          </div>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="shrink-0"
            aria-label="刷新"
            onClick={handleRefresh}
          >
            <Icon name={BELAY_RETRY_ICON} className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {space === "sessions" ? (
          <SessionCockpitView
            projectId={projectId}
            projectPaths={projectPaths}
            selectedSessionId={selectedSessionId}
            onSelectSession={selectSession}
          />
        ) : space === "skills" ? (
          <SkillsAuditView
            repoPath={skillsRepoPath}
            hostId={skillsHostId}
            projectName={fallbackProject?.name ?? null}
            refreshToken={skillsRefreshToken}
          />
        ) : (
          <div className="belay-scroll min-h-0 flex-1 overflow-y-auto">
            <BelaySettingsSection embedded initialProjectId={projectId} />
          </div>
        )}
      </main>
    </div>
  );
}
