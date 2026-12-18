import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Skeleton } from "@bb-ui/skeleton";
import {
  experimental_useEnvironment, experimental_useThread, useBbContext, useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { NewRunDialog, isOpenSpecPreset } from "../gate/NewRunDialog.tsx";
import { QuickStartStage } from "./QuickStartStage.tsx";
import { RunMonitorView, type RunFilter } from "./RunMonitorView.tsx";
import { WorkflowSettingsSection } from "../settings/WorkflowSettingsSection.tsx";
import { packInsertPresets } from "../graph/insert-presets.ts";
import { ProjectSelect, defaultEnvironmentOf, projectById } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_MARK_ICON, WORKFLOW_PLAY_ICON, WORKFLOW_RETRY_ICON } from "../ui/workflow-glyphs.tsx";
import {
  WorkflowStudioView, parseStudioRoute, type StudioRoute,
} from "../studio/WorkflowStudioView.tsx";
import {
  useWorkflowActions, useWorkflowCatalog, useWorkflowNodePacks, useWorkflowProfiles,
  useWorkflowPresets, useWorkflowRuns, type NodePackSummary, type PresetSummary,
} from "../../hooks/use-workflow-data.ts";

/**
 * The whole `/workflow-harness` page: one calm header, three spaces.
 *
 */
const PANEL_PATH = "workflow-harness";
const ATTENTION = new Set(["awaiting_graph_approval", "awaiting_human", "failed"]);

type Space = "run" | "studio" | "config";

const SPACES: readonly { readonly id: Space; readonly label: string }[] = [
  { id: "run", label: "运行" }, { id: "studio", label: "工作室" }, { id: "config", label: "配置" } ];

function spaceOf(subPath: string): Space {
  const head = subPath.split("/").filter(Boolean)[0];
  return head === "studio" ? "studio" : head === "config" ? "config" : "run";
}

function runIdFrom(subPath: string): string | null {
  const segments = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  return segments[0] === "run" && segments[1] ? segments[1] : null;
}

export function WorkflowWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const context = useBbContext();
  const navigate = useBbNavigate();
  const threadState = experimental_useThread(context.threadId ?? "");
  const envId = threadState.status === "ready" ? (threadState.thread.environmentId ?? "") : "";
  const environmentState = experimental_useEnvironment(envId);
  const environment = environmentState.status === "ready" ? environmentState.environment : null;

  const catalog = useWorkflowCatalog({ ...(context.projectId === null ? {} : { projectId: context.projectId }),
    includeModels: false, includeSkills: true });
  const projects = useMemo(() => catalog.data?.projects ?? [], [catalog.data]);
  const skills = catalog.data?.skills ?? [];
  const [projectFilter, setProjectFilter] = useState<string | null>(context.projectId);
  const activeProject = projectById(projects, projectFilter);
  const projectKey = activeProject?.id ?? null;
  const fallback = defaultEnvironmentOf(activeProject);
  const repoPath = environment?.path ?? activeProject?.defaultPath ?? fallback?.path ?? null;

  const actions = useWorkflowActions();
  const profiles = useWorkflowProfiles();
  const presetList = useWorkflowPresets({ projectKey, repoPath });
  const packList = useWorkflowNodePacks({ projectKey, repoPath });
  const presets = presetList.data?.presets ?? [];
  const packs = packList.data?.packs ?? [];
  const insertPresets = useMemo(() => packInsertPresets(packs), [packs]);

  const space = spaceOf(subPath);
  const studioRoute = parseStudioRoute(subPath) ?? { kind: "gallery" as const };
  const runsQuery = useWorkflowRuns({ ...(projectKey === null ? {} : { projectId: projectKey }), limit: 100 });
  const runs = runsQuery.data?.runs ?? [];
  const attention = useMemo(() => runs.filter((run) => ATTENTION.has(run.status)).length, [runs]);

  const [filter, setFilter] = useState<RunFilter>("all");
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [initialPresetId, setInitialPresetId] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const runId = pickedRunId ?? runIdFrom(subPath) ?? runs[0]?.runId ?? null;

  const go = (next: string) => navigate.toPluginPanel(PANEL_PATH, next === "" ? {} : { subPath: next });
  const goRun = (nextRunId: string) => {
    setPickedRunId(nextRunId);
    setSelectedNodeId(null);
    go(`run/${nextRunId}`);
  };
  const launch = (preset: PresetSummary) => {
    // An OpenSpec pipeline needs a Change, so it goes through the launcher.
    if (isOpenSpecPreset(preset)) {
      setInitialPresetId(preset.id);
      setNewRunOpen(true);
      return;
    } void actions.createRun({
      presetId: preset.id, presetScope: preset.scope,
      ...(projectKey === null ? {} : { projectId: projectKey, projectKey }),
      ...(repoPath === null ? {} : { environmentPath: repoPath, repoPath }),
      ...(fallback === null ? {} : { environmentId: fallback.id }) }).then((result) => {
      if (result) goRun(result.runId);
    });
  };
  const startPack = (pack: NodePackSummary) => { void actions.call("node_pack.run", {
      id: pack.id, scope: pack.scope,
      ...(projectKey === null ? {} : { projectId: projectKey }),
      ...(repoPath === null ? {} : { environmentPath: repoPath }) }).then((result) => {
      if (result) goRun(result.runId);
    });
  };
  const draftFromGoal = async (goal: string) => {
    if (projectKey === null || repoPath === null) {
      setProblem("先选一个带工作区的项目，起草才有落点。");
      return;
    }
    setDrafting(true);
    setProblem(null);
    try {
      const result = await actions.synthesize({ projectId: projectKey, environmentPath: repoPath, request: goal });
      if (result) goRun(result.runId);
    } finally {
      setDrafting(false);
    }
  };

  const studioProps = { route: studioRoute, presets, packs, loading: presetList.loading || packList.loading,
    error: presetList.error ?? packList.error, profiles: profiles.data?.profiles ?? [], skills,
    insertPresets, actions, projectKey, repoPath,
    onNavigate: (route: StudioRoute) =>
      go(route.kind === "gallery" ? "studio" : `studio/${route.kind}/${route.id}`),
    onTrialRun: (presetId: string) => {
      const preset = presets.find((entry) => entry.id === presetId);
      if (preset) launch(preset);
    },
    onRunStarted: goRun } as const;

  return (
    <div className="wh-root flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="@container flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2 sm:gap-3 sm:px-4">
        <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
          <Icon name={WORKFLOW_MARK_ICON} className="size-4 shrink-0 text-muted-foreground" /> Workflow Harness
        </h1>
        <div className="order-2 w-full min-w-0 sm:order-none sm:w-auto sm:max-w-56">
          <ProjectSelect projects={projects} value={projectFilter} onChange={setProjectFilter}
            allLabel="全部项目" label="项目" loading={catalog.loading} />
        </div>

        <div className="order-3 grid w-full min-w-0 grid-cols-3 items-center gap-0.5 rounded-md border border-border p-0.5 sm:order-none sm:mx-auto sm:flex sm:w-auto">
          {SPACES.map((entry) => (
            <Button key={entry.id} type="button" size="sm" variant={space === entry.id ? "secondary" : "ghost"}
              aria-pressed={space === entry.id}
              onClick={() => {
                if (entry.id === "run") go(runId === null ? "" : `run/${runId}`);
                else go(entry.id);
              }}>
              {entry.label}
              {entry.id === "run" && attention > 0 ? (
                <Badge variant="secondary" className="px-1 py-0 text-[10px]">{attention}</Badge>
              ) : null}
            </Button>
          ))}
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          <Button type="button" size="sm" onClick={() => { setInitialPresetId(null); setNewRunOpen(true); }}>
            <Icon name={WORKFLOW_PLAY_ICON} />新建运行
          </Button>
          <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="刷新" onClick={() => {
            runsQuery.refresh(); presetList.refresh(); packList.refresh(); catalog.refresh();
          }}>
            <Icon name={WORKFLOW_RETRY_ICON} />
          </Button>
        </div>
      </header>

      {catalog.error || problem ? (
        <Alert className="mx-3 mt-2" variant={problem ? "destructive" : "default"}>
          <AlertDescription>{problem ?? catalog.error}</AlertDescription>
        </Alert>
      ) : null}

      {space === "config" ? (
        <div className="wh-scroll min-h-0 flex-1 overflow-y-auto p-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:p-4">
          <WorkflowSettingsSection embedded initialProjectId={projectKey} />
        </div>
      ) : space === "studio" ? (
        <WorkflowStudioView {...studioProps} />
      ) : runsQuery.loading && runs.length === 0 ? (
        <div className="p-4"><Skeleton className="h-48 w-full" /></div>
      ) : runs.length === 0 ? (
        <div className="wh-scroll min-h-0 flex-1 overflow-y-auto">
          <QuickStartStage projectName={activeProject?.name ?? null} presets={presets} packs={packs}
            loading={presetList.loading || packList.loading} drafting={drafting}
            onDraft={(goal) => void draftFromGoal(goal)} onPickPreset={launch} onPickPack={startPack}
            onOpenStudio={() => go("studio")} />
        </div>
      ) : (
        <RunMonitorView key={runId ?? "none"} runs={runs} runsLoading={runsQuery.loading}
          runId={runId} onSelectRun={goRun} filter={filter} onFilter={setFilter}
          selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId}
          insertPresets={insertPresets} skills={skills} projectKey={projectKey} repoPath={repoPath} />
      )}

      <NewRunDialog open={newRunOpen} onOpenChange={setNewRunOpen} projectId={projectKey}
        originThreadId={context.threadId ?? null} projects={projects} loadingProjects={catalog.loading}
        actions={actions} onDraft={(draft) => goRun(draft.runId)} initialPresetId={initialPresetId} />
    </div>
  );
}
