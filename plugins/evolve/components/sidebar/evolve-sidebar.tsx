import { useMemo, useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { useEvolveDashboard } from "../../hooks/use-evolve-data.ts";
import type {
  ProjectSummary,
  WorkspaceMemberRole,
} from "../../lib/schemas/evolve.ts";
import {
  formatWorktreeLabel,
  matchesWorktreeFilter,
} from "../../lib/ui/format.ts";
import {
  EVOLVE_PANEL_PATH,
  type EvolveSection,
  formatEvolveSubPath,
  parseEvolveSubPath,
} from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { EvolveMarkGlyph } from "../ui/evolve-icon.tsx";

function roleShortLabel(role: WorkspaceMemberRole): string {
  if (role === "primary") return "主";
  if (role === "reference") return "参";
  return "隐";
}

export function EvolveSidebar({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useEvolveDashboard();
  const rpc = useRpc<EvolveRpcContract>();
  const navigate = useBbNavigate();
  const route = parseEvolveSubPath(subPath);
  const [filter, setFilter] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
  const [onlyPending, setOnlyPending] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const topLevelProjects = useMemo(
    () => (data?.projects ?? []).filter((p) => !p.isImplicitMember),
    [data?.projects],
  );

  const allProjects = useMemo(() => {
    if (!route.projectKey) return topLevelProjects;
    const selectedImplicit = (data?.projects ?? []).find(
      (p) => p.projectKey === route.projectKey && p.isImplicitMember,
    );
    return selectedImplicit
      ? [selectedImplicit, ...topLevelProjects]
      : topLevelProjects;
  }, [data?.projects, route.projectKey, topLevelProjects]);

  const enabledProjects = useMemo(
    () => topLevelProjects.filter((p) => p.enabled),
    [topLevelProjects],
  );
  const disabledCount = topLevelProjects.length - enabledProjects.length;
  const projectsWithPending = useMemo(
    () => enabledProjects.filter((p) => p.pendingCandidateCount > 0),
    [enabledProjects],
  );
  const totalPending = data?.totalPendingCandidates ?? 0;

  const activeProjectKey =
    route.projectKey ??
    enabledProjects[0]?.projectKey ??
    topLevelProjects[0]?.projectKey ??
    null;

  const visibleBase = useMemo(() => {
    let base = showDisabled
      ? allProjects
      : allProjects.filter(
          (p) => p.enabled || p.projectKey === route.projectKey,
        );
    if (onlyPending) {
      base = base.filter((p) => p.pendingCandidateCount > 0);
    }
    return [...base].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.pendingCandidateCount !== b.pendingCandidateCount) {
        return b.pendingCandidateCount - a.pendingCandidateCount;
      }
      return b.updatedAt - a.updatedAt;
    });
  }, [allProjects, onlyPending, route.projectKey, showDisabled]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return visibleBase;
    return visibleBase.filter(
      (p) =>
        p.displayName.toLowerCase().includes(q) ||
        p.projectKey.toLowerCase().includes(q) ||
        (p.normalizedRemote ?? "").toLowerCase().includes(q) ||
        p.worktrees.some((w) => matchesWorktreeFilter(w, q)) ||
        p.members.some(
          (m) =>
            m.dirName.toLowerCase().includes(q) ||
            m.memberDisplayName.toLowerCase().includes(q) ||
            (m.branch ?? "").toLowerCase().includes(q),
        ),
    );
  }, [filter, visibleBase]);

  const compositeProjects = useMemo(
    () => filtered.filter((p) => p.topology === "composite-workspace"),
    [filtered],
  );
  const standaloneProjects = useMemo(
    () => filtered.filter((p) => p.topology !== "composite-workspace"),
    [filtered],
  );

  const navigateTo = (projectKey: string, section: EvolveSection) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(projectKey, section),
    });
  };

  const handleToggleProject = async (projectKey: string, enabled: boolean) => {
    setTogglingKey(projectKey);
    setActionError(null);
    try {
      await rpc.call("setProjectActivation", { projectKey, enabled });
      refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingKey(null);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setActionError(null);
    try {
      await rpc.call("syncBbProjects", {});
      refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleJumpFirstPending = () => {
    const first = projectsWithPending[0];
    if (!first) return;
    navigateTo(first.projectKey, "memory");
  };

  const renderProjectRow = (proj: ProjectSummary) => {
    const isSelected = proj.projectKey === activeProjectKey;
    const isComposite = proj.topology === "composite-workspace";
    const metaSummary = [
      proj.memoryCount > 0 ? `${proj.memoryCount} 记忆` : null,
      proj.wikiCount > 0 ? `${proj.wikiCount} Wiki` : null,
      proj.activeOverlayCount > 0 ? `${proj.activeOverlayCount} 规则` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <div
        key={proj.projectKey}
        className={
          isSelected
            ? "rounded-md border border-border bg-accent/50 transition-colors"
            : "rounded-md border border-transparent transition-colors hover:bg-accent/25"
        }
      >
        <div className="flex items-start gap-1.5 px-1.5 py-1.5">
          <Button
            variant="ghost"
            onClick={() => navigateTo(proj.projectKey, route.section)}
            className="h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0.5 px-0.5 py-0.5 text-left font-normal hover:bg-transparent"
          >
            <div className="flex w-full items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon
                  name={isComposite ? "Layers" : "FolderGit"}
                  className={
                    isSelected
                      ? "size-3.5 shrink-0 text-primary"
                      : "size-3.5 shrink-0 text-muted-foreground"
                  }
                />
                <span
                  className={
                    proj.enabled
                      ? "truncate text-xs font-medium text-foreground"
                      : "truncate text-xs font-medium text-muted-foreground"
                  }
                >
                  {proj.displayName}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!proj.enabled ? (
                  <Badge variant="secondary" className="px-1 py-0 text-[10px]">
                    关
                  </Badge>
                ) : null}
                <span className="evolve-tabular text-[10px] text-muted-foreground">
                  {isComposite
                    ? `${proj.members.length}仓`
                    : `${proj.worktrees.length}wt`}
                </span>
              </div>
            </div>
            <div className="flex w-full items-center justify-between gap-1 pl-5 text-[10px] text-muted-foreground">
              <span className="truncate">
                {metaSummary || "尚未沉淀知识"}
              </span>
              {proj.openSessionCount > 0 ? (
                <span className="evolve-text-info shrink-0">
                  {proj.openSessionCount} 会话
                </span>
              ) : null}
            </div>
          </Button>

          {proj.enabled && proj.pendingCandidateCount > 0 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => navigateTo(proj.projectKey, "memory")}
                  aria-label={`进入 ${proj.displayName} 待审队列 (${proj.pendingCandidateCount})`}
                  className="evolve-badge-warning evolve-tabular mt-0.5 h-5 min-w-5 shrink-0 rounded px-1.5 text-[10px] font-semibold hover:opacity-90"
                >
                  {proj.pendingCandidateCount}
                </Button>
              </TooltipTrigger>
              <TooltipContent>点击直达待审候选 ({proj.pendingCandidateCount})</TooltipContent>
            </Tooltip>
          ) : null}
        </div>

        {/* Selected Project Compact Context Bar: Members / Worktrees + Activation Toggle */}
        {isSelected ? (
          <div className="space-y-1.5 border-t border-border/60 px-2 py-1.5">
            {isComposite && proj.members.length > 0 ? (
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-muted-foreground">
                  联邦成员仓（点击进入）
                </div>
                <div className="flex flex-wrap gap-1">
                  {proj.members.slice(0, 8).map((m) => (
                    <Button
                      key={m.dirName}
                      size="sm"
                      variant="outline"
                      onClick={() => navigateTo(m.memberProjectKey, "overview")}
                      className="h-5 gap-1 px-1.5 font-mono text-[10px] font-normal"
                    >
                      <span
                        className="max-w-[96px] truncate"
                        title={`${m.memberDisplayName} (${m.memberPath})`}
                      >
                        {m.dirName}
                      </span>
                      <span className="text-muted-foreground">
                        {roleShortLabel(m.effectiveRole)}
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : !isComposite && proj.worktrees.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {proj.worktrees.slice(0, 4).map((wt) => {
                  const wtLabel = formatWorktreeLabel(wt);
                  return (
                    <span
                      key={wt.worktreeKey}
                      title={`${wtLabel.combined}\n${wt.path}`}
                    >
                      <Pill
                        variant={wt.isMainWorktree ? "secondary" : "outline"}
                        size="sm"
                        className="max-w-[210px] truncate text-[10px]"
                      >
                        {wtLabel.hasAlias ? (
                          <>
                            <span className="font-medium">{wtLabel.primary}</span>
                            <span className="mx-1 opacity-55">·</span>
                            <span className="font-mono opacity-80">
                              {wtLabel.branch}
                            </span>
                          </>
                        ) : (
                          <span className="font-mono">{wtLabel.primary}</span>
                        )}
                      </Pill>
                    </span>
                  );
                })}
                {proj.worktrees.length > 4 ? (
                  <Pill variant="outline" size="sm" className="text-[10px]">
                    +{proj.worktrees.length - 4}
                  </Pill>
                ) : null}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>{proj.enabled ? "已在此项目开启" : "当前已暂停"}</span>
              <Switch
                checked={proj.enabled}
                disabled={togglingKey === proj.projectKey}
                aria-label={`在本项目启用 ${proj.displayName}`}
                onCheckedChange={(checked) =>
                  void handleToggleProject(proj.projectKey, checked)
                }
              />
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <TooltipProvider>
      <div
        className="flex h-full min-h-0 flex-col gap-1.5 text-xs"
        data-bb-plugin="evolve"
        data-evolve-sidebar=""
      >
        {/* Sidebar Header */}
        <div className="flex items-center justify-between gap-1.5 px-2 pt-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <EvolveMarkGlyph className="size-3.5 shrink-0 text-primary" />
            <span className="truncate font-semibold text-foreground">
              Evolve
            </span>
            <Badge
              variant="secondary"
              className="evolve-tabular px-1 py-0 text-[10px] font-normal"
            >
              v{data?.diagnostics.upstreamVersion ?? "0.10.0"}
            </Badge>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                disabled={syncing}
                onClick={handleSync}
                aria-label="扫描 BB 项目与 Worktrees"
              >
                <Icon
                  name={syncing ? "Loading" : "FolderSync"}
                  className={syncing ? "size-3.5 animate-spin" : "size-3.5"}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent>扫描 BB 项目与全部 Git Worktrees</TooltipContent>
          </Tooltip>
        </div>

        {/* Global Pending Inbox Shortcut */}
        {totalPending > 0 ? (
          <div className="px-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleJumpFirstPending}
              className="evolve-surface-warning h-7 w-full justify-between px-2 text-[11px] font-medium"
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <Icon name="Pin" className="evolve-text-warning size-3 shrink-0" />
                <span className="truncate">
                  待审收件箱 ({projectsWithPending.length} 项目)
                </span>
              </span>
              <span className="evolve-text-warning evolve-tabular shrink-0 font-semibold">
                {totalPending}
              </span>
            </Button>
          </div>
        ) : null}

        {/* Filter Input + Quick Pending Toggle */}
        <div className="space-y-1.5 px-2">
          <div className="relative">
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤项目 / Worktree 别名 · 分支..."
              className="h-7 pr-6 text-xs"
            />
            {filter ? (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setFilter("")}
                aria-label="清空过滤"
                className="absolute right-0.5 top-0.5 size-6 text-muted-foreground"
              >
                <Icon name="X" className="size-3" />
              </Button>
            ) : null}
          </div>
          {totalPending > 0 ? (
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant={!onlyPending ? "secondary" : "ghost"}
                onClick={() => setOnlyPending(false)}
                className="h-6 flex-1 px-1.5 text-[11px] font-normal"
              >
                全部 ({enabledProjects.length})
              </Button>
              <Button
                size="sm"
                variant={onlyPending ? "secondary" : "ghost"}
                onClick={() => setOnlyPending(true)}
                className="h-6 flex-1 px-1.5 text-[11px] font-normal"
              >
                仅看有待审 ({projectsWithPending.length})
              </Button>
            </div>
          ) : null}
        </div>

        {actionError ? (
          <Alert variant="destructive" className="mx-2 px-2 py-1.5">
            <AlertDescription className="break-all text-[11px]">
              {actionError}
            </AlertDescription>
          </Alert>
        ) : null}

        <Separator />

        <ScrollArea
          className="min-h-0 w-full flex-1"
          viewportProps={{
            className: "h-full max-h-[calc(100dvh-11rem)] overscroll-contain",
          }}
          data-evolve-scroll=""
        >
          <div className="space-y-1 py-0.5 pl-2 pr-3">
            {loading && topLevelProjects.length === 0 ? (
              <div className="space-y-2 p-1">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-4/5" />
              </div>
            ) : filtered.length === 0 ? (
              <EmptyStatePanel className="mx-1 py-4 text-xs">
                {onlyPending
                  ? "当前没有含待审候选的项目。"
                  : topLevelProjects.length > 0 &&
                      enabledProjects.length === 0 &&
                      !showDisabled
                    ? "所有项目当前均已关闭；点击下方“未开启”可快速恢复。"
                    : "未找到匹配项目。打开任意项目对话或点击上方扫描。"}
              </EmptyStatePanel>
            ) : compositeProjects.length > 0 ? (
              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="px-1.5 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    多仓工作区 ({compositeProjects.length})
                  </div>
                  {compositeProjects.map(renderProjectRow)}
                </div>
                {standaloneProjects.length > 0 ? (
                  <div className="space-y-1 border-t border-border/60 pt-1.5">
                    <div className="px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      代码仓与目录 ({standaloneProjects.length})
                    </div>
                    {standaloneProjects.map(renderProjectRow)}
                  </div>
                ) : null}
              </div>
            ) : (
              filtered.map(renderProjectRow)
            )}
          </div>
        </ScrollArea>

        <Separator />
        <div className="flex items-center justify-between gap-1 px-2 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">
          {disabledCount > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[11px]"
              onClick={() => setShowDisabled((v) => !v)}
            >
              {showDisabled ? "隐藏未开启" : `显示未开启 (${disabledCount})`}
            </Button>
          ) : (
            <span className="evolve-tabular">
              已开启 {enabledProjects.length} 项目
            </span>
          )}
          <span className="text-[10px] opacity-75">外置 0 侵入</span>
        </div>
      </div>
    </TooltipProvider>
  );
}
