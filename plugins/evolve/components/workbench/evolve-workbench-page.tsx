import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { RenameDialog, useNameValidation } from "@bb-ui/rename-dialog";
import { ScrollArea } from "@bb-ui/scroll-area";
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
  EvolveTaskActivityProvider,
  TaskActivityPillButton,
} from "../../hooks/use-evolve-tasks.tsx";
import type {
  CodeSymbolHitDto,
  MemoryItemDto,
  WikiPageSummaryDto,
} from "../../lib/schemas/evolve.ts";
import { cleanDuplicateMemoryPrefix, getKindMeta } from "../../lib/ui/format.ts";
import {
  EVOLVE_PANEL_PATH,
  type EvolveSection,
  formatEvolveSubPath,
  parseEvolveSubPath,
} from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ProjectActivationManager } from "../settings/project-activation-manager.tsx";
import { CodegraphView } from "./codegraph-view.tsx";
import {
  type GovernanceLaunchContext,
  GovernanceLaunchDialog,
} from "./governance-launch-dialog.tsx";
import { HealthView } from "./health-view.tsx";
import { MemoryView } from "./memory-view.tsx";
import { OverviewView } from "./overview-view.tsx";
import { RulesSkillsView } from "./rules-skills-view.tsx";
import { SessionsView } from "./sessions-view.tsx";
import { StorageRootDialog } from "./storage-root-dialog.tsx";
import { WikiView } from "./wiki-view.tsx";

export function EvolveWorkbenchPage({ subPath }: PluginNavPanelProps) {
  return (
    <EvolveTaskActivityProvider>
      <EvolveWorkbenchInner subPath={subPath} />
    </EvolveTaskActivityProvider>
  );
}

function EvolveWorkbenchInner({ subPath }: PluginNavPanelProps) {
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
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const tabsObserverRef = useRef<ResizeObserver | null>(null);
  const tabsListRef = useRef<HTMLDivElement | null>(null);
  const [tabsFade, setTabsFade] = useState<"none" | "left" | "right" | "both">(
    "none",
  );

  const updateTabsFade = useCallback(() => {
    const scroller = tabsScrollRef.current;
    if (!scroller) return;
    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    if (maxScroll <= 4) {
      setTabsFade("none");
      return;
    }
    const left = scroller.scrollLeft > 4;
    const right = scroller.scrollLeft < maxScroll - 4;
    setTabsFade(left && right ? "both" : left ? "left" : right ? "right" : "none");
  }, []);

  const attachTabsScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (tabsObserverRef.current) {
        tabsObserverRef.current.disconnect();
        tabsObserverRef.current = null;
      }
      tabsScrollRef.current = node;
      if (!node) return;
      requestAnimationFrame(updateTabsFade);
      if (typeof ResizeObserver !== "undefined") {
        const obs = new ResizeObserver(updateTabsFade);
        obs.observe(node);
        if (tabsListRef.current) obs.observe(tabsListRef.current);
        tabsObserverRef.current = obs;
      }
    },
    [updateTabsFade],
  );

  // Keep active tab scrolled into view & refresh edge fade masks when section changes
  useEffect(() => {
    const list = tabsListRef.current;
    if (list && route.section) {
      const active = list.querySelector<HTMLElement>('[data-state="active"]');
      active?.scrollIntoView({
        behavior: "smooth",
        inline: "nearest",
        block: "nearest",
      });
    }
    const raf = requestAnimationFrame(updateTabsFade);
    return () => cancelAnimationFrame(raf);
  }, [route.section, updateTabsFade]);

  useEffect(() => {
    return () => {
      tabsObserverRef.current?.disconnect();
      tabsObserverRef.current = null;
    };
  }, []);

  // Cross-tab focus & governance/storage modal state
  const [focusedWikiId, setFocusedWikiId] = useState<string | null>(null);
  const [focusedMemoryId, setFocusedMemoryId] = useState<string | null>(null);
  const [focusedCodeQuery, setFocusedCodeQuery] = useState<string | null>(null);
  const [contextGateModeActive, setContextGateModeActive] = useState(false);
  const [consolidateSignal, setConsolidateSignal] = useState(0);
  const [governanceDialog, setGovernanceDialog] = useState<{
    open: boolean;
    context: GovernanceLaunchContext;
  }>({
    open: false,
    context: { scopes: ["pending", "health"] },
  });
  const [storageDialogOpen, setStorageDialogOpen] = useState(false);

  // Unified Command Search (Cmd/Ctrl+K)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<{
    memories: MemoryItemDto[];
    wiki: WikiPageSummaryDto[];
    code: CodeSymbolHitDto[];
  } | null>(null);

  const renameValidation = useNameValidation({
    emptyMessage: "显示名称不能为空",
    maxLength: { limit: 80, message: "显示名称最多 80 个字符" },
  });

  // Keyboard shortcut Cmd/Ctrl+K inside Evolve workbench
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (!activeProjectKey) return;
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeProjectKey]);

  // Debounced unified search when dialog is open
  useEffect(() => {
    if (!searchOpen || !activeProjectKey) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchHits(null);
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      void rpc
        .call("quickRecallUnified", {
          projectKey: activeProjectKey,
          query: trimmed,
          limit: 6,
        })
        .then((res) => setSearchHits(res))
        .catch(() => setSearchHits({ memories: [], wiki: [], code: [] }))
        .finally(() => setSearching(false));
    }, 220);
    return () => clearTimeout(timer);
  }, [activeProjectKey, rpc, searchOpen, searchQuery]);

  const diagnostics = dashboard.data?.diagnostics;
  const settings = dashboard.data?.settings;
  const switcherProjects = allProjects.filter(
    (p) => (!p.isImplicitMember && p.enabled) || p.projectKey === activeProjectKey,
  );

  const setProject = (projectKey: string) => {
    setActionError(null);
    setFocusedWikiId(null);
    setFocusedMemoryId(null);
    setFocusedCodeQuery(null);
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(projectKey, route.section),
    });
  };

  const setSection = (section: EvolveSection) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(activeProjectKey, section),
    });
  };

  const navigateToWikiPage = (pageId: string) => {
    setFocusedWikiId(pageId);
    setSection("wiki");
  };

  const navigateToMemoryItem = (memoryId: string) => {
    setFocusedMemoryId(memoryId);
    setSection("memory");
  };

  const navigateToCodeSymbol = (symbolName: string) => {
    setFocusedCodeQuery(symbolName);
    setSection("codegraph");
  };

  const openGovernanceLauncher = (context: GovernanceLaunchContext) => {
    setGovernanceDialog({ open: true, context });
  };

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

  const currentProject = detailState.data?.project ?? null;
  const totalSearchHits =
    (searchHits?.memories.length ?? 0) +
    (searchHits?.wiki.length ?? 0) +
    (searchHits?.code.length ?? 0);

  return (
    <div
      className="h-full min-h-0 w-full overflow-y-auto overflow-x-hidden"
      data-bb-plugin="evolve"
    >
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 p-3 sm:p-4 lg:p-5">
        {/* Compact Command Bar (Single-Row on Mobile & Desktop; avoids duplicating project name on <sm) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5 sm:gap-2.5 sm:pb-3">
          <div
            className={
              switcherProjects.length > 0 && activeProjectKey
                ? "hidden min-w-0 flex-1 items-center gap-2 sm:flex"
                : "flex min-w-0 flex-1 items-center gap-2"
            }
          >
            <h1 className="truncate text-base font-semibold text-foreground sm:text-lg">
              {currentProject?.displayName ?? "Evolve"}
            </h1>
            {currentProject?.topology === "composite-workspace" ? (
              <Badge
                variant="outline"
                className="evolve-badge-info shrink-0 border-0 text-[11px]"
              >
                <Icon name="Layers" className="mr-1 size-3" />
                {currentProject.members.length} 仓联邦
              </Badge>
            ) : null}
            {detailState.refreshing || dashboard.refreshing ? (
              <Icon
                name="Loading"
                className="size-3.5 shrink-0 animate-spin text-muted-foreground"
              />
            ) : null}
          </div>

          <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
            {switcherProjects.length > 0 && activeProjectKey ? (
              <Select value={activeProjectKey} onValueChange={setProject}>
                <SelectTrigger className="h-8 min-w-0 flex-1 text-xs sm:w-52 sm:flex-none">
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    <Icon
                      name={
                        detailState.refreshing || dashboard.refreshing
                          ? "Loading"
                          : currentProject?.topology === "composite-workspace"
                            ? "Layers"
                            : "FolderGit"
                      }
                      className={
                        detailState.refreshing || dashboard.refreshing
                          ? "size-3.5 shrink-0 animate-spin text-muted-foreground"
                          : "size-3.5 shrink-0 text-muted-foreground"
                      }
                    />
                    <span className="truncate">
                      <SelectValue placeholder="切换项目" />
                    </span>
                  </div>
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {switcherProjects.map((p) => (
                    <SelectItem
                      key={p.projectKey}
                      value={p.projectKey}
                      className="text-xs"
                    >
                      {p.displayName} (
                      {p.topology === "composite-workspace"
                        ? `${p.members.length}仓`
                        : `${p.worktrees.length}wt`}
                      {p.enabled ? "" : " · 关"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            {activeProjectKey ? (
              <>
                <TaskActivityPillButton />
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="全局检索与治理动作"
                  className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
                  onClick={() => setSearchOpen(true)}
                >
                  <Icon name="Search" className="size-3.5" />
                  <span className="hidden sm:inline">全局检索</span>
                  <kbd className="hidden rounded border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground md:inline">
                    ⌘K
                  </kbd>
                </Button>
              </>
            ) : null}

            <Button
              size="sm"
              variant="outline"
              aria-label={`项目范围 (${enabledProjects.length}/${topLevelProjects.length})`}
              className="h-8 shrink-0 gap-1 px-2.5 text-xs"
              onClick={() => setScopeOpen(true)}
            >
              <Icon name="SlidersHorizontal" className="size-3.5" />
              <span className="hidden sm:inline">项目</span>
              <span className="evolve-tabular">
                {enabledProjects.length}/{topLevelProjects.length}
              </span>
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon"
                  variant="outline"
                  className="size-8 shrink-0"
                  aria-label="更多操作"
                >
                  <Icon name="MoreHorizontal" className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                mobileTitle="项目操作"
                data-bb-plugin="evolve"
              >
                <DropdownMenuItem
                  disabled={syncing}
                  onSelect={() => void handleSyncProjects()}
                >
                  <Icon
                    name={syncing ? "Loading" : "FolderSync"}
                    className={
                      syncing
                        ? "mr-2 size-3.5 animate-spin"
                        : "mr-2 size-3.5"
                    }
                  />
                  扫描项目与 Worktrees
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    dashboard.refresh();
                    detailState.refresh();
                  }}
                >
                  <Icon name="RotateCcw" className="mr-2 size-3.5" />
                  刷新当前状态
                </DropdownMenuItem>
                {currentProject ? (
                  <>
                    <DropdownMenuItem
                      onSelect={() => {
                        setTimeout(
                          () =>
                            openGovernanceLauncher({
                              scopes: ["pending", "health", "consolidate"],
                              title: `Agent 全面治理 · ${currentProject.displayName}`,
                            }),
                          0,
                        );
                      }}
                    >
                      <Icon name="Play" className="mr-2 size-3.5" />
                      派发 Agent 协同治理线程
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        setTimeout(() => setStorageDialogOpen(true), 0);
                      }}
                    >
                      <Icon name="FolderSync" className="mr-2 size-3.5" />
                      配置本项目外置存储目录
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        setTimeout(() => handleOpenRename(), 0);
                      }}
                    >
                      <Icon name="Edit" className="mr-2 size-3.5" />
                      重命名显示名称
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={enablingCurrent}
                      onSelect={() =>
                        void handleToggleCurrentProject(!currentProject.enabled)
                      }
                    >
                      <Icon name="Pin" className="mr-2 size-3.5" />
                      {currentProject.enabled
                        ? "在本项目暂停 Evolve"
                        : "在本项目开启 Evolve"}
                    </DropdownMenuItem>
                  </>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={settingUp}
                  onSelect={() => void handleSetupRuntime()}
                >
                  <Icon name="Code" className="mr-2 size-3.5" />
                  {settingUp ? "安装原生运行时中..." : "安装 / 修复原生运行时"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Project Disabled Banner */}
        {currentProject && !currentProject.enabled ? (
          <Alert>
            <Icon name="Info" className="size-4" />
            <AlertTitle className="text-xs">本项目当前未开启 Evolve</AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                Agent 上下文与工具注入、Closeout 自动捕获均已暂停，外置历史数据安全保留。
              </span>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={enablingCurrent}
                onClick={() => void handleToggleCurrentProject(true)}
              >
                {enablingCurrent ? "开启中..." : "立即开启"}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Upstream Native Binary Health Banner */}
        {diagnostics &&
        (!diagnostics.upstreamLoaded || !diagnostics.codegraphAvailable) ? (
          <Alert>
            <Icon name="AlertTriangle" className="size-4" />
            <AlertTitle className="text-xs">
              {!diagnostics.upstreamLoaded
                ? "检测到上游原生分词依赖尚未初始化"
                : "宿主机 CodeGraph 原生库待初始化（记忆/Wiki/规则已就绪）"}
            </AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                将在 BB 插件私有目录中安装原生依赖，绝不写入业务仓库。
              </span>
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={settingUp}
                onClick={() => void handleSetupRuntime()}
              >
                {settingUp ? "安装中..." : "一键安装"}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Error Banner */}
        {dashboard.error || detailState.error || actionError ? (
          <Alert variant="destructive">
            <Icon name="AlertCircle" className="size-4" />
            <AlertTitle className="text-xs">Evolve 操作或数据加载失败</AlertTitle>
            <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="break-all">
                {actionError ?? detailState.error ?? dashboard.error}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  setActionError(null);
                  dashboard.refresh();
                  detailState.refresh();
                }}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Main Workspace */}
        {dashboard.loading && !dashboard.data ? (
          <div className="space-y-3">
            <Skeleton className="h-9 w-full max-w-96" />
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
                  ? `已检测到 ${topLevelProjects.length} 个项目，选择需要开启的项目即可启用外置知识库。`
                  : "点击下方按钮扫描 BB 项目与 Worktrees，Evolve 将在不改动业务仓任何文件的前提下初始化外置库。"}
              </p>
              {topLevelProjects.length > 0 ? (
                <Button size="sm" onClick={() => setScopeOpen(true)}>
                  选择要开启的项目 ({topLevelProjects.length})
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => void handleSyncProjects()}
                  disabled={syncing}
                >
                  立即扫描项目
                </Button>
              )}
            </div>
          </EmptyStatePanel>
        ) : detailState.loading && !detailState.data ? (
          <div className="space-y-3">
            <Skeleton className="h-9 w-full max-w-96" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : detailState.data ? (
          <Tabs
            value={route.section}
            onValueChange={(val) => setSection(val as EvolveSection)}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            <div
              ref={attachTabsScrollRef}
              onScroll={updateTabsFade}
              className={[
                "evolve-no-scrollbar -mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0",
                tabsFade === "both"
                  ? "evolve-tabs-fade-both"
                  : tabsFade === "left"
                    ? "evolve-tabs-fade-left"
                    : tabsFade === "right"
                      ? "evolve-tabs-fade-right"
                      : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <TabsList
                ref={tabsListRef}
                className="inline-flex h-auto w-max min-w-full flex-nowrap items-stretch justify-start gap-1 sm:min-w-0 sm:w-fit"
              >
                <TabsTrigger value="overview" className="shrink-0 px-2.5 text-xs sm:px-3">
                  总览
                </TabsTrigger>
                <TabsTrigger
                  value="memory"
                  className="shrink-0 gap-1.5 px-2.5 text-xs sm:px-3"
                >
                  <span>待审 & 记忆</span>
                  {detailState.data.pendingCandidates.length > 0 ? (
                    <Badge
                      variant="outline"
                      className="evolve-badge-warning evolve-tabular border-0 px-1.5 py-0 text-[10px]"
                    >
                      {detailState.data.pendingCandidates.length}
                    </Badge>
                  ) : (
                    <span className="evolve-tabular text-[10px] text-muted-foreground">
                      {detailState.data.memories.length}
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger
                  value="wiki"
                  className="shrink-0 gap-1.5 px-2.5 text-xs sm:px-3"
                >
                  <span>Wiki</span>
                  <span className="evolve-tabular text-[10px] text-muted-foreground">
                    {detailState.data.wikiPages.length}
                  </span>
                  {detailState.data.pendingWikiChangesCount > 0 ? (
                    <Badge
                      variant="outline"
                      className="evolve-badge-warning evolve-tabular border-0 px-1 py-0 text-[10px]"
                    >
                      +{detailState.data.pendingWikiChangesCount}
                    </Badge>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger
                  value="rules"
                  className="shrink-0 gap-1.5 px-2.5 text-xs sm:px-3"
                >
                  <span>规则 & 技能</span>
                  <span className="evolve-tabular text-[10px] text-muted-foreground">
                    {detailState.data.project.activeOverlayCount}
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="health"
                  className="shrink-0 gap-1.5 px-2.5 text-xs sm:px-3"
                >
                  <span>洞察 & 导出</span>
                  {detailState.data.unresolvedConflictsCount > 0 ? (
                    <Badge
                      variant="outline"
                      className="evolve-badge-danger evolve-tabular border-0 px-1.5 py-0 text-[10px]"
                    >
                      {detailState.data.unresolvedConflictsCount}
                    </Badge>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger
                  value="sessions"
                  className="shrink-0 gap-1.5 px-2.5 text-xs sm:px-3"
                >
                  <span>Sessions</span>
                  <span className="evolve-tabular text-[10px] text-muted-foreground">
                    {detailState.data.sessions.length}
                  </span>
                </TabsTrigger>
                <TabsTrigger
                  value="codegraph"
                  className="shrink-0 px-2.5 text-xs sm:px-3"
                >
                  CodeGraph
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="overview" className="mt-3">
              <OverviewView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                onNavigateSection={setSection}
                onSelectProject={setProject}
                onOpenGovernance={openGovernanceLauncher}
                onOpenStorageDialog={() => setStorageDialogOpen(true)}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="memory" className="mt-3">
              <MemoryView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                initialHighlightId={focusedMemoryId}
                initialContextGate={contextGateModeActive}
                consolidateSignal={consolidateSignal}
                onNavigateWiki={navigateToWikiPage}
                onOpenGovernance={openGovernanceLauncher}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="wiki" className="mt-3">
              <WikiView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                initialPageId={focusedWikiId}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="rules" className="mt-3">
              <RulesSkillsView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                onOpenGovernance={openGovernanceLauncher}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="health" className="mt-3">
              <HealthView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                onNavigateWiki={navigateToWikiPage}
                onNavigateMemory={navigateToMemoryItem}
                onOpenGovernance={openGovernanceLauncher}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="sessions" className="mt-3">
              <SessionsView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                onNavigateWiki={navigateToWikiPage}
                onNavigateMemory={navigateToMemoryItem}
                onOpenGovernance={openGovernanceLauncher}
                onRefresh={detailState.refresh}
              />
            </TabsContent>

            <TabsContent value="codegraph" className="mt-3">
              <CodegraphView
                key={detailState.data.project.projectKey}
                detail={detailState.data}
                codegraphAvailable={diagnostics?.codegraphAvailable ?? false}
                codegraphError={diagnostics?.codegraphError ?? null}
                initialQuery={focusedCodeQuery}
                onRefresh={detailState.refresh}
              />
            </TabsContent>
          </Tabs>
        ) : null}
      </div>

      {/* Unified Cross-Source Search Dialog (Cmd+K) */}
      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        <DialogContent className="max-w-xl" data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle className="text-sm">
              跨源检索 · {currentProject?.displayName ?? "当前项目"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              同时检索工作记忆、外置 Wiki 与 CodeGraph 符号，点击直达对应视图
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="输入关键词、约束概念或函数符号名..."
                className="h-9 pr-8 text-xs"
              />
              {searching ? (
                <Icon
                  name="Loading"
                  className="absolute right-2.5 top-2.5 size-4 animate-spin text-muted-foreground"
                />
              ) : null}
            </div>

            <ScrollArea
              viewportProps={{
                className: "max-h-80 h-auto overscroll-contain",
              }}
            >
              {!searchQuery.trim() ? (
                <div className="space-y-1.5 pr-3">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    快捷治理动作与工作台导航
                  </div>
                  {[
                    {
                      id: "triage",
                      label: "派发 AI 待审与健康综合治理线程",
                      badge: "Agent 协同",
                      onRun: () => {
                        setSearchOpen(false);
                        openGovernanceLauncher({
                          scopes: ["pending", "health", "consolidate"],
                          title: `Evolve 综合治理 · ${currentProject?.displayName ?? ""}`,
                        });
                      },
                    },
                    {
                      id: "context-gate",
                      label: "进入 Context Gate 三级上下文注入模拟检索",
                      badge: "检索模拟",
                      onRun: () => {
                        setSearchOpen(false);
                        setContextGateModeActive(true);
                        setSection("memory");
                      },
                    },
                    {
                      id: "consolidate",
                      label: "执行记忆分层与 Fuzzy 主题聚簇整理",
                      badge: "聚簇整理",
                      onRun: () => {
                        setSearchOpen(false);
                        setSection("memory");
                        setConsolidateSignal((n) => n + 1);
                      },
                    },
                    {
                      id: "lint",
                      label: "前往知识健康巡检、血缘关系图与冲突裁决",
                      badge: "Lint / 血缘",
                      onRun: () => {
                        setSearchOpen(false);
                        setSection("health");
                      },
                    },
                    {
                      id: "export",
                      label: "增量知识导出 (JSON / Markdown / Notion)",
                      badge: "导出",
                      onRun: () => {
                        setSearchOpen(false);
                        setSection("health");
                      },
                    },
                    {
                      id: "skills",
                      label: "检查 Skill 经验膨胀与规则合约",
                      badge: "Skills",
                      onRun: () => {
                        setSearchOpen(false);
                        setSection("rules");
                      },
                    },
                    {
                      id: "storage",
                      label: "配置当前项目外置存储目录（含零侵入迁移）",
                      badge: "外置存储",
                      onRun: () => {
                        setSearchOpen(false);
                        setStorageDialogOpen(true);
                      },
                    },
                  ].map((act) => (
                    <Button
                      key={act.id}
                      variant="ghost"
                      className="h-auto w-full justify-between gap-2 rounded-md border border-border/70 px-2.5 py-2 text-left text-xs font-normal"
                      onClick={act.onRun}
                    >
                      <span className="truncate font-medium text-foreground">
                        {act.label}
                      </span>
                      <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                        {act.badge}
                      </Badge>
                    </Button>
                  ))}
                </div>
              ) : searchHits && totalSearchHits === 0 && !searching ? (
                <EmptyState
                  icon="Search"
                  message={`未找到与「${searchQuery.trim()}」相关的记忆、Wiki 或符号。`}
                />
              ) : searchHits ? (
                <div className="space-y-3 pr-3">
                  {searchHits.wiki.length > 0 ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        Wiki 条目 ({searchHits.wiki.length})
                      </div>
                      {searchHits.wiki.map((w) => (
                        <Button
                          key={w.id}
                          variant="ghost"
                          onClick={() => {
                            setSearchOpen(false);
                            navigateToWikiPage(w.id);
                          }}
                          className="h-auto w-full min-w-0 flex-col items-start gap-0.5 overflow-hidden rounded-md border border-border/70 px-2.5 py-2 text-left font-normal"
                        >
                          <div className="flex w-full min-w-0 items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {w.title}
                            </span>
                            <Pill variant="outline" size="sm" className="shrink-0">
                              {w.type}
                            </Pill>
                          </div>
                          <span className="line-clamp-1 w-full break-words text-[11px] text-muted-foreground">
                            {w.snippet}
                          </span>
                        </Button>
                      ))}
                    </div>
                  ) : null}

                  {searchHits.memories.length > 0 ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        工作记忆 ({searchHits.memories.length})
                      </div>
                      {searchHits.memories.map((m) => (
                        <Button
                          key={m.id}
                          variant="ghost"
                          onClick={() => {
                            setSearchOpen(false);
                            navigateToMemoryItem(m.id);
                          }}
                          className="h-auto w-full min-w-0 flex-col items-start gap-0.5 overflow-hidden rounded-md border border-border/70 px-2.5 py-2 text-left font-normal"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className={`px-1.5 py-0 text-[10px] ${getKindMeta(m.type).badgeClass}`}
                            >
                              {getKindMeta(m.type).shortLabel}
                            </Badge>
                            {m.tier ? (
                              <Pill variant="outline" size="sm">
                                {m.recordKind === "fuzzy"
                                  ? `Fuzzy · ${m.fuzzyMemberCount ?? 0}`
                                  : m.tier}
                              </Pill>
                            ) : null}
                            {m.topic ? (
                              <Pill variant="outline" size="sm">
                                #{m.topic}
                              </Pill>
                            ) : null}
                            <Pill variant="secondary" size="sm">
                              P{m.priority}
                            </Pill>
                          </div>
                          <span className="line-clamp-2 w-full whitespace-normal break-words text-xs text-foreground [overflow-wrap:anywhere]">
                            {cleanDuplicateMemoryPrefix(m.content)}
                          </span>
                        </Button>
                      ))}
                    </div>
                  ) : null}

                  {searchHits.code.length > 0 ? (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-muted-foreground">
                        CodeGraph 符号 ({searchHits.code.length})
                      </div>
                      {searchHits.code.map((c) => (
                        <Button
                          key={`${c.sourceProjectKey ?? "local"}:${c.id}`}
                          variant="ghost"
                          onClick={() => {
                            setSearchOpen(false);
                            navigateToCodeSymbol(c.name);
                          }}
                          className="h-auto w-full min-w-0 items-center justify-between gap-2 overflow-hidden rounded-md border border-border/70 px-2.5 py-2 text-left font-normal"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-xs font-medium text-foreground">
                              {c.name}
                            </div>
                            <div className="truncate font-mono text-[10px] text-muted-foreground">
                              {c.filePath}:{c.startLine}
                            </div>
                          </div>
                          <Pill variant="outline" size="sm" className="shrink-0">
                            {c.kind}
                          </Pill>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </ScrollArea>
          </div>
        </DialogContent>
      </Dialog>

      {/* Project Scope Dialog */}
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
              containedScroll
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Rename Project Display Name Dialog */}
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
              {currentProject?.customDisplayName ? (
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

      {/* Agent Collaborative Governance Thread Launcher */}
      {detailState.data ? (
        <GovernanceLaunchDialog
          open={governanceDialog.open}
          onOpenChange={(open) =>
            setGovernanceDialog((prev) => ({ ...prev, open }))
          }
          detail={detailState.data}
          settings={settings}
          launchContext={governanceDialog.context}
          onSpawned={() => {
            dashboard.refresh();
            detailState.refresh();
          }}
        />
      ) : null}

      {/* Per-Project External Storage Directory Configuration */}
      <StorageRootDialog
        open={storageDialogOpen}
        onOpenChange={setStorageDialogOpen}
        project={currentProject}
        onUpdated={() => {
          dashboard.refresh();
          detailState.refresh();
        }}
      />
    </div>
  );
}
