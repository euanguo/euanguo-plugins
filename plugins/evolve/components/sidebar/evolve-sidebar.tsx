import { useMemo, useState } from "react";
import { type PluginNavPanelProps, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@bb-ui/tooltip";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveDashboard } from "../../hooks/use-evolve-data.ts";
import type {
  ProjectSummary,
  WorkspaceMemberRole,
} from "../../lib/schemas/evolve.ts";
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

const SECTION_ITEMS: readonly {
  readonly id: EvolveSection;
  readonly label: string;
  readonly icon: string;
}[] = [
  { id: "overview", label: "总览 Overview", icon: "GridView" },
  { id: "memory", label: "记忆 & 待审", icon: "Layers" },
  { id: "wiki", label: "外置 Wiki", icon: "FileText" },
  { id: "rules", label: "规则 & Skills", icon: "SlidersHorizontal" },
  { id: "sessions", label: "主题 Sessions", icon: "ListTodo" },
  { id: "codegraph", label: "CodeGraph", icon: "Code" },
];

export function EvolveSidebar({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useEvolveDashboard();
  const rpc = useRpc<EvolveRpcContract>();
  const navigate = useBbNavigate();
  const route = parseEvolveSubPath(subPath);
  const [filter, setFilter] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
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
  const enabledProjects = topLevelProjects.filter((p) => p.enabled);
  const disabledCount = topLevelProjects.length - enabledProjects.length;
  const visibleBase = showDisabled
    ? allProjects
    : allProjects.filter(
        (p) => p.enabled || p.projectKey === route.projectKey,
      );
  const activeProjectKey =
    route.projectKey ?? enabledProjects[0]?.projectKey ?? topLevelProjects[0]?.projectKey ?? null;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return visibleBase;
    return visibleBase.filter(
      (p) =>
        p.displayName.toLowerCase().includes(q) ||
        p.projectKey.toLowerCase().includes(q) ||
        (p.normalizedRemote ?? "").toLowerCase().includes(q) ||
        p.worktrees.some(
          (w) =>
            w.path.toLowerCase().includes(q) ||
            (w.branch ?? "").toLowerCase().includes(q),
        ) ||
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

  const navigateTo = (projectKey: string, section: EvolveSection) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(projectKey, section),
    });
  };

  const renderProjectCard = (proj: ProjectSummary) => {
    const isSelected = proj.projectKey === activeProjectKey;
    const isComposite = proj.topology === "composite-workspace";
    return (
      <Collapsible
        key={proj.projectKey}
        open={isSelected}
        onOpenChange={(open) => {
          if (open) navigateTo(proj.projectKey, route.section);
        }}
      >
        <div
          className={
            isSelected
              ? "rounded-md border border-border bg-accent/40 p-1"
              : "rounded-md p-1 hover:bg-accent/25"
          }
        >
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              onClick={() => navigateTo(proj.projectKey, route.section)}
              className="h-auto w-full justify-between gap-1.5 px-1.5 py-1 text-left font-normal"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon
                  name={isSelected ? "ChevronDown" : "ChevronRight"}
                  className="size-3 shrink-0 text-muted-foreground"
                />
                {isComposite ? (
                  <Icon
                    name="Layers"
                    className="size-3 shrink-0 text-primary"
                  />
                ) : null}
                <span
                  className={
                    proj.enabled
                      ? "truncate font-medium text-foreground"
                      : "truncate font-medium text-muted-foreground line-through"
                  }
                >
                  {proj.displayName}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!proj.enabled ? (
                  <Badge
                    variant="secondary"
                    className="px-1 py-0 text-[10px]"
                  >
                    关
                  </Badge>
                ) : proj.pendingCandidateCount > 0 ? (
                  <Badge
                    variant="outline"
                    className="evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                  >
                    {proj.pendingCandidateCount}
                  </Badge>
                ) : null}
                <Pill variant="outline" size="sm">
                  {isComposite
                    ? `${proj.members.length}仓`
                    : `${proj.worktrees.length}wt`}
                </Pill>
              </div>
            </Button>
          </CollapsibleTrigger>

          <CollapsibleContent className="mt-1 space-y-0.5 pl-2">
            {SECTION_ITEMS.map((sec) => {
              const secActive = isSelected && route.section === sec.id;
              return (
                <Button
                  key={sec.id}
                  variant={secActive ? "secondary" : "ghost"}
                  onClick={() => navigateTo(proj.projectKey, sec.id)}
                  className="h-auto w-full justify-between px-2 py-1 text-left text-xs font-normal"
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <Icon name={sec.icon} className="size-3 shrink-0" />
                    <span className="truncate">{sec.label}</span>
                  </span>
                  {sec.id === "memory" && proj.pendingCandidateCount > 0 ? (
                    <span className="evolve-text-warning text-[10px] font-semibold">
                      {proj.pendingCandidateCount}
                    </span>
                  ) : null}
                  {sec.id === "wiki" && proj.wikiCount > 0 ? (
                    <span className="text-[10px] text-muted-foreground">
                      {proj.wikiCount}
                    </span>
                  ) : null}
                </Button>
              );
            })}

            {isComposite && proj.members.length > 0 ? (
              <div className="mt-1.5 space-y-1 border-t border-border/60 pt-1.5 pl-1">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  挂载成员仓 ({proj.members.length})
                </div>
                {proj.members.slice(0, 6).map((m) => (
                  <div
                    key={m.dirName}
                    className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground"
                    title={`${m.memberDisplayName} (${m.memberPath})`}
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <Icon name="FolderGit" className="size-3 shrink-0" />
                      <span className="truncate font-mono text-[10px] text-foreground/90">
                        {m.dirName}
                      </span>
                    </div>
                    <Pill variant="outline" size="sm">
                      {roleShortLabel(m.effectiveRole)}
                    </Pill>
                  </div>
                ))}
              </div>
            ) : !isComposite && proj.worktrees.length > 0 ? (
              <div className="mt-1.5 space-y-1 border-t border-border/60 pt-1.5 pl-1">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  感知 Worktrees ({proj.worktrees.length})
                </div>
                {proj.worktrees.slice(0, 5).map((wt) => (
                  <div
                    key={wt.worktreeKey}
                    className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground"
                    title={wt.path}
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <Icon name="GitBranch" className="size-3 shrink-0" />
                      <span className="truncate font-mono text-[10px] text-foreground/90">
                        {wt.branch ?? "HEAD"}
                      </span>
                    </div>
                    <TruncateStart className="max-w-[90px] text-[10px] opacity-75">
                      {wt.path}
                    </TruncateStart>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="mt-1.5 flex items-center justify-between border-t border-border/60 px-1 pt-1.5 text-[11px] text-muted-foreground">
              <span>在本项目启用</span>
              <Switch
                checked={proj.enabled}
                disabled={togglingKey === proj.projectKey}
                aria-label={`在本项目启用 ${proj.displayName}`}
                onCheckedChange={(checked) =>
                  void handleToggleProject(proj.projectKey, checked)
                }
              />
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    );
  };

  return (
    <TooltipProvider>
      <div
        className="flex flex-col gap-2 px-2 py-2 text-xs"
        data-bb-plugin="evolve"
      >
        <div className="flex items-center justify-between gap-1.5 px-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <EvolveMarkGlyph className="size-3.5 shrink-0 text-primary" />
            <span className="truncate font-semibold text-foreground">
              Evolve 外置库
            </span>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                disabled={syncing}
                onClick={handleSync}
                aria-label="同步 BB 项目与 Worktrees"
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

        <div className="px-1">
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤项目 / 分支 / 路径..."
            className="h-7 text-xs"
          />
        </div>

        {actionError ? (
          <Alert variant="destructive" className="mx-1 px-2 py-1.5">
            <AlertDescription className="text-[11px] break-all">
              {actionError}
            </AlertDescription>
          </Alert>
        ) : null}

        <Separator />

        <ScrollArea
          className="min-h-0 flex-1"
          viewportProps={{
            className: "max-h-[calc(100dvh-13rem)] h-auto overscroll-contain",
          }}
          data-evolve-scroll=""
        >
          <div className="space-y-1.5 pr-1">
            {loading && topLevelProjects.length === 0 ? (
              <div className="space-y-2 p-1">
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-4/5" />
              </div>
            ) : filtered.length === 0 ? (
              <EmptyStatePanel className="mx-1 py-4 text-xs">
                {topLevelProjects.length > 0 && enabledProjects.length === 0 && !showDisabled
                  ? "所有项目当前均已关闭 Evolve；可点击下方“显示未开启”勾选开启。"
                  : "未找到匹配项目。打开任意项目对话或点击上方同步。"}
              </EmptyStatePanel>
            ) : compositeProjects.length > 0 ? (
              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="px-1.5 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    多仓工作区 ({compositeProjects.length})
                  </div>
                  {compositeProjects.map(renderProjectCard)}
                </div>
                {standaloneProjects.length > 0 ? (
                  <div className="space-y-1 border-t border-border/60 pt-1.5">
                    <div className="px-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      代码仓与目录 ({standaloneProjects.length})
                    </div>
                    {standaloneProjects.map(renderProjectCard)}
                  </div>
                ) : null}
              </div>
            ) : (
              filtered.map(renderProjectCard)
            )}
          </div>
        </ScrollArea>

        <Separator />
        <div className="flex items-center justify-between gap-1 px-1 text-[11px] text-muted-foreground">
          {disabledCount > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[11px]"
              onClick={() => setShowDisabled((v) => !v)}
            >
              {showDisabled ? "隐藏未开启" : `未开启 (${disabledCount})`}
            </Button>
          ) : (
            <span>已开启 {enabledProjects.length} 个项目</span>
          )}
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
            v{data?.diagnostics.upstreamVersion ?? "0.8.3"}
          </Badge>
        </div>
      </div>
    </TooltipProvider>
  );
}
