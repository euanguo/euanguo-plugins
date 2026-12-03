import { useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { RenameDialog, useNameValidation } from "@bb-ui/rename-dialog";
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
import { ProjectActivationManager } from "../settings/project-activation-manager.tsx";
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
  const allProjects = dashboard.data?.projects ?? [];
  const topLevelProjects = allProjects.filter((p) => !p.isImplicitMember);
  const enabledProjects = topLevelProjects.filter((p) => p.enabled);
  const queryProjectKey =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("project")
      : null;
  const activeProjectKey =
    route.projectKey ??
    queryProjectKey ??
    enabledProjects[0]?.projectKey ??
    null;
  const detailState = useEvolveProjectDetail(activeProjectKey);

  const [settingUp, setSettingUp] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [enablingCurrent, setEnablingCurrent] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const renameValidation = useNameValidation({
    emptyMessage: "显示名称不能为空",
    maxLength: { limit: 80, message: "显示名称最多 80 个字符" },
  });

  const diagnostics = dashboard.data?.diagnostics;
  const settings = dashboard.data?.settings;
  const switcherProjects = allProjects.filter(
    (p) => (!p.isImplicitMember && p.enabled) || p.projectKey === activeProjectKey,
  );

  const handleToggleCurrentProject = async (enabled: boolean) => {
    if (!activeProjectKey) return;
    setEnablingCurrent(true);
    setActionError(null);
    try {
      await rpc.call("setProjectActivation", {
        projectKey: activeProjectKey,
        enabled,
      });
      dashboard.refresh();
      detailState.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setEnablingCurrent(false);
    }
  };

  const setProject = (projectKey: string) => {
    setActionError(null);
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
    setActionError(null);
    try {
      const res = await rpc.call("setupNativeRuntime", {});
      if ((!res.serverOk || !res.hostOk) && res.error) {
        setActionError(res.error);
      }
      dashboard.refresh();
      detailState.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingUp(false);
    }
  };

  const handleSyncProjects = async () => {
    setSyncing(true);
    setActionError(null);
    try {
      await rpc.call("syncBbProjects", {});
      dashboard.refresh();
      detailState.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleOpenRename = () => {
    const current = detailState.data?.project;
    if (!current) return;
    renameValidation.clearMessage();
    setRenameDraft(current.displayName);
    setRenameOpen(true);
  };

  const handleSubmitRename = async (customDisplayName: string | null) => {
    const current = detailState.data?.project;
    if (!current) return;
    let nextValue: string | null = customDisplayName;
    if (customDisplayName !== null) {
      const valid = renameValidation.validate(customDisplayName);
      if (!valid) return;
      nextValue = valid;
    }
    setRenaming(true);
    setActionError(null);
    try {
      await rpc.call("renameProjectDisplayName", {
        projectKey: current.projectKey,
        customDisplayName: nextValue,
      });
      setRenameOpen(false);
      dashboard.refresh();
      detailState.refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRenaming(false);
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
              {detailState.data?.project ? (
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-6 shrink-0"
                  aria-label="重命名显示名称"
                  onClick={handleOpenRename}
                >
                  <Icon name="Edit" className="size-3.5 text-muted-foreground" />
                </Button>
              ) : null}
              {detailState.data?.project.topology === "composite-workspace" ? (
                <Badge variant="outline" className="evolve-badge-info border-0">
                  <Icon name="Layers" className="mr-1 size-3" />
                  多仓联邦 ({detailState.data.project.members.length} 仓)
                </Badge>
              ) : null}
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
              内置并桥接上游 self-evolving-workflow，同一项目与全部 Git Worktrees 共享外置 Memory / Wiki / Rule Overlays / Sessions / CodeGraph
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {switcherProjects.length > 0 && activeProjectKey ? (
              <Select value={activeProjectKey} onValueChange={setProject}>
                <SelectTrigger className="h-8 w-full min-w-[180px] text-xs sm:w-52">
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    <Icon name="FolderGit" className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      <SelectValue placeholder="切换项目" />
                    </span>
                  </div>
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {switcherProjects.map((p) => (
                    <SelectItem key={p.projectKey} value={p.projectKey} className="text-xs">
                      {p.displayName} (
                      {p.topology === "composite-workspace"
                        ? `${p.members.length} 仓`
                        : `${p.worktrees.length}wt`}
                      {p.enabled ? "" : " · 已关闭"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setScopeOpen(true)}
            >
              <Icon name="SlidersHorizontal" className="mr-1 size-3.5" />
              开启项目 ({enabledProjects.length}/{topLevelProjects.length})
            </Button>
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

        {/* Project Disabled Banner */}
        {detailState.data && !detailState.data.project.enabled ? (
          <Alert>
            <Icon name="Info" className="size-4" />
            <AlertTitle>本项目当前未开启 Evolve</AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                Agent 上下文与工具注入、Closeout 自动捕获均已暂停，也不会占用默认侧栏列表。
              </span>
              <Button
                size="sm"
                disabled={enablingCurrent}
                onClick={() => void handleToggleCurrentProject(true)}
              >
                {enablingCurrent ? "开启中..." : "在本项目开启 Evolve"}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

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
      {dashboard.error || detailState.error || actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertTitle>Evolve 操作或数据加载失败</AlertTitle>
          <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="break-all">
              {actionError ?? detailState.error ?? dashboard.error}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setActionError(null);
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
              {topLevelProjects.length > 0
                ? "当前没有开启 Evolve 的项目"
                : "尚未发现已绑定的 BB 项目"}
            </p>
            <p className="text-xs text-muted-foreground">
              {topLevelProjects.length > 0
                ? `已检测到 ${topLevelProjects.length} 个 BB 项目，请勾选需要开启 Evolve 的项目；其余项目将保持静默并从侧栏隐藏。`
                : "点击上方“扫描 Worktrees”或打开任意项目线程，Evolve 将在不改动项目任何文件的前提下建立外置知识库。"}
            </p>
            {topLevelProjects.length > 0 ? (
              <Button size="sm" onClick={() => setScopeOpen(true)}>
                选择要开启的项目 ({topLevelProjects.length})
              </Button>
            ) : (
              <Button size="sm" onClick={handleSyncProjects} disabled={syncing}>
                立即扫描并建立外置库
              </Button>
            )}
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
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              onNavigateSection={setSection}
              onSelectProject={setProject}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="memory" className="mt-4">
            <MemoryView
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="wiki" className="mt-4">
            <WikiView
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="rules" className="mt-4">
            <RulesSkillsView
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="sessions" className="mt-4">
            <SessionsView
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              onRefresh={detailState.refresh}
            />
          </TabsContent>

          <TabsContent value="codegraph" className="mt-4">
            <CodegraphView
              key={detailState.data.project.projectKey}
              detail={detailState.data}
              codegraphAvailable={diagnostics?.codegraphAvailable ?? false}
              codegraphError={diagnostics?.codegraphError ?? null}
              onRefresh={detailState.refresh}
            />
          </TabsContent>
        </Tabs>
      ) : null}
      </div>

      <Dialog open={scopeOpen} onOpenChange={setScopeOpen}>
        <DialogContent className="max-w-xl" data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>配置开启 Evolve 的项目</DialogTitle>
            <DialogDescription>
              开启的项目会显示在侧栏并启用对话注入与 Closeout；关闭的项目完全静默且保留其外置历史数据。
            </DialogDescription>
          </DialogHeader>
          {settings ? (
            <ProjectActivationManager
              settings={settings}
              projects={allProjects}
              onUpdated={() => {
                dashboard.refresh();
                detailState.refresh();
              }}
              maxListHeightClass="max-h-80"
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <RenameDialog
        open={renameOpen}
        onOpenChange={(open) => {
          if (!renaming) setRenameOpen(open);
        }}
        shellClassName="max-w-sm"
      >
        {(inputRef) => (
          <div className="space-y-3" data-bb-plugin="evolve">
            <DialogHeader>
              <DialogTitle>重命名显示名称</DialogTitle>
              <DialogDescription>
                仅修改 Evolve 外置显示名称，不会改动磁盘目录或仓库文件。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Input
                ref={inputRef}
                value={renameDraft}
                onChange={(e) => {
                  setRenameDraft(e.target.value);
                  renameValidation.clearMessage();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void handleSubmitRename(renameDraft);
                  }
                }}
                placeholder="输入工作区或项目显示名..."
              />
              {renameValidation.validationMessage ? (
                <p className="text-xs text-destructive">
                  {renameValidation.validationMessage}
                </p>
              ) : null}
            </div>
            <DialogFooter className="gap-2 sm:justify-between">
              {detailState.data?.project.customDisplayName ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={renaming}
                  onClick={() => void handleSubmitRename(null)}
                >
                  恢复默认名
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={renaming}
                  onClick={() => setRenameOpen(false)}
                >
                  取消
                </Button>
                <Button
                  size="sm"
                  disabled={renaming || !renameDraft.trim()}
                  onClick={() => void handleSubmitRename(renameDraft)}
                >
                  {renaming ? "保存中..." : "保存"}
                </Button>
              </div>
            </DialogFooter>
          </div>
        )}
      </RenameDialog>
    </div>
  );
}
