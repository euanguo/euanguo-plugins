import { useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  useEvolveDashboard,
  useEvolveProjectDetail,
} from "../../hooks/use-evolve-data.ts";
import {
  EVOLVE_PANEL_PATH,
  type EvolveSection,
  formatEvolveSubPath,
  parseEvolveSubPath,
} from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { CodegraphView } from "./codegraph-view.tsx";
import { MemoryView } from "./memory-view.tsx";
import { OverviewView } from "./overview-view.tsx";
import { RulesSkillsView } from "./rules-skills-view.tsx";
import { SessionsView } from "./sessions-view.tsx";
import { WikiView } from "./wiki-view.tsx";

export function EvolveWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const route = parseEvolveSubPath(subPath);
  const navigate = useBbNavigate();
  const rpc = useRpc<EvolveRpcContract>();

  const dashboard = useEvolveDashboard();
  const projects = dashboard.data?.projects ?? [];
  const queryProjectKey =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("project")
      : null;
  const activeProjectKey =
    route.projectKey ?? queryProjectKey ?? projects[0]?.projectKey ?? null;
  const detailState = useEvolveProjectDetail(activeProjectKey);

  const [settingUp, setSettingUp] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const diagnostics = dashboard.data?.diagnostics;

  const setProject = (projectKey: string) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(projectKey, route.section),
    });
  };

  const setSection = (section: EvolveSection) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(activeProjectKey, section),
    });
  };

  const handleSetupRuntime = async () => {
    setSettingUp(true);
    try {
      await rpc.call("setupNativeRuntime", {});
      dashboard.refresh();
      detailState.refresh();
    } finally {
      setSettingUp(false);
    }
  };

  const handleSyncProjects = async () => {
    setSyncing(true);
    try {
      await rpc.call("syncBbProjects", {});
      dashboard.refresh();
      detailState.refresh();
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className="h-full min-h-0 w-full overflow-y-auto overflow-x-hidden"
      data-bb-plugin="evolve"
    >
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 p-3 sm:gap-4 sm:p-4 lg:p-6">
        {/* Top Workbench Bar */}
        <div className="flex flex-col gap-3 border-b border-border pb-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold text-foreground">
                {detailState.data?.project.displayName ?? "Evolve 无侵入知识与工作流引擎"}
              </h1>
              <Badge className="evolve-badge-success border-0">
                <Icon name="Lock" className="mr-1 size-3" />
                零侵入外置库
              </Badge>
              {diagnostics ? (
                <Badge variant="outline" className="font-mono text-[11px]">
                  {diagnostics.upstreamName}@{diagnostics.upstreamVersion}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              内置并巧接上游 self-evolving-workflow，同一项目与全部 Git Worktrees 共享外置 Memory / Wiki / Rule Overlays / Sessions / CodeGraph
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {projects.length > 0 && activeProjectKey ? (
              <Select value={activeProjectKey} onValueChange={setProject}>
                <SelectTrigger className="h-8 w-full min-w-[180px] text-xs sm:w-52">
                  <Icon name="FolderGit" className="mr-1.5 size-3.5 shrink-0 text-muted-foreground" />
                  <SelectValue placeholder="切换项目" />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {projects.map((p) => (
                    <SelectItem key={p.projectKey} value={p.projectKey} className="text-xs">
                      {p.displayName} ({p.worktrees.length}wt)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={syncing}
              onClick={handleSyncProjects}
            >
              <Icon
                name={syncing ? "Loading" : "FolderSync"}
                className={syncing ? "mr-1 size-3.5 animate-spin" : "mr-1 size-3.5"}
              />
              扫描 Worktrees
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                dashboard.refresh();
                detailState.refresh();
              }}
            >
              <Icon name="Clock" className="mr-1 size-3.5" />
              刷新状态
            </Button>
          </div>
        </div>

      {/* Upstream Native Binary Health Banner */}
      {diagnostics && (!diagnostics.upstreamLoaded || !diagnostics.codegraphAvailable) ? (
        <Alert>
          <Icon name="AlertTriangle" className="size-4" />
          <AlertTitle>
            {!diagnostics.upstreamLoaded
              ? "检测到上游原生分词依赖尚未初始化（--omit=optional 环境）"
              : "宿主机 CodeGraph 原生库待安装（Memory / Wiki / Rules 已就绪）"}
          </AlertTitle>
          <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              点击右侧按钮可将 <code className="font-mono">@node-rs/jieba</code> 与{" "}
              <code className="font-mono">@colbymchenry/codegraph</code> 原生包安装到 BB 插件私有目录中（绝不写入业务仓库）。
            </span>
            <Button
              size="sm"
              disabled={settingUp}
              onClick={handleSetupRuntime}
            >
              {settingUp ? "安装中..." : "一键安装原生运行时"}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Error State (never swallow RPC failures as empty screen) */}
      {dashboard.error || detailState.error ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertTitle>Evolve 数据加载失败</AlertTitle>
          <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="break-all">{detailState.error ?? dashboard.error}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                dashboard.refresh();
                detailState.refresh();
              }}
            >
              重试加载
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Main Content */}
      {dashboard.loading && !dashboard.data ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-96" />
          <Skeleton className="h-44 w-full" />
        </div>
      ) : !activeProjectKey ? (
        <EmptyStatePanel className="py-12">
          <div className="mx-auto max-w-md space-y-3 text-center">
            <p className="text-sm font-medium text-foreground">
              尚未发现已绑定的 BB 项目
            </p>
            <p className="text-xs text-muted-foreground">
              点击上方“扫描 BB 项目 & Worktrees”或打开任意项目线程，Evolve 将在不改动项目任何文件的前提下建立外置知识库。
            </p>
            <Button size="sm" onClick={handleSyncProjects} disabled={syncing}>
              立即扫描并建立外置库
            </Button>
          </div>
        </EmptyStatePanel>
      ) : detailState.loading && !detailState.data ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-96" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : detailState.data ? (
        <Tabs
          value={route.section}
          onValueChange={(val) => setSection(val as EvolveSection)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 sm:w-fit">
            <TabsTrigger value="overview">总览</TabsTrigger>
            <TabsTrigger value="memory">
              记忆 & 待审
              {detailState.data.pendingCandidates.length > 0
                ? ` (${detailState.data.pendingCandidates.length})`
                : ""}
            </TabsTrigger>
            <TabsTrigger value="wiki">
              外置 Wiki ({detailState.data.wikiPages.length})
            </TabsTrigger>
            <TabsTrigger value="rules">
              规则 & Skills ({detailState.data.overlays.length})
            </TabsTrigger>
            <TabsTrigger value="sessions">
              Sessions ({detailState.data.sessions.length})
            </TabsTrigger>
            <TabsTrigger value="codegraph">CodeGraph</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-4">
            <OverviewView
              detail={detailState.data}
              onNavigateSection={setSection}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="memory" className="mt-4">
            <MemoryView
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="wiki" className="mt-4">
            <WikiView
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="rules" className="mt-4">
            <RulesSkillsView
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="sessions" className="mt-4">
            <SessionsView
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="codegraph" className="mt-4">
            <CodegraphView
              detail={detailState.data}
              codegraphAvailable={diagnostics?.codegraphAvailable ?? false}
              codegraphError={diagnostics?.codegraphError ?? null}
              onRefresh={detailState.refresh}
            />
          </TabsContent>
        </Tabs>
      ) : null}
      </div>
    </div>
  );
}
