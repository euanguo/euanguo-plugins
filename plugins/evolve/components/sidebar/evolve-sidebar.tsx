import { useMemo, useState } from "react";
import { type PluginNavPanelProps, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@bb-ui/tooltip";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveDashboard } from "../../hooks/use-evolve-data.ts";
import {
  EVOLVE_PANEL_PATH,
  type EvolveSection,
  formatEvolveSubPath,
  parseEvolveSubPath,
} from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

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

  const projects = data?.projects ?? [];
  const activeProjectKey = route.projectKey ?? projects[0]?.projectKey ?? null;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.displayName.toLowerCase().includes(q) ||
        p.projectKey.toLowerCase().includes(q) ||
        (p.normalizedRemote ?? "").toLowerCase().includes(q) ||
        p.worktrees.some(
          (w) =>
            w.path.toLowerCase().includes(q) ||
            (w.branch ?? "").toLowerCase().includes(q),
        ),
    );
  }, [filter, projects]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      await rpc.call("syncBbProjects", {});
      refresh();
    } finally {
      setSyncing(false);
    }
  };

  const navigateTo = (projectKey: string, section: EvolveSection) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(projectKey, section),
    });
  };

  return (
    <TooltipProvider>
      <div
        className="flex h-full flex-col gap-2 px-2 py-2 text-xs"
        data-bb-plugin="evolve"
      >
        <div className="flex items-center justify-between gap-1.5 px-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <Icon name="Workflow" className="size-3.5 shrink-0 text-primary" />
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

        <Separator />

        <ScrollArea className="min-h-0 flex-1" data-evolve-scroll="">
          <div className="space-y-1.5 pr-1">
            {loading && projects.length === 0 ? (
              <div className="space-y-2 p-1">
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-7 w-4/5" />
              </div>
            ) : filtered.length === 0 ? (
              <EmptyStatePanel className="mx-1 py-4 text-xs">
                未找到匹配项目。打开任意项目对话或点击上方同步。
              </EmptyStatePanel>
            ) : (
              filtered.map((proj) => {
                const isSelected = proj.projectKey === activeProjectKey;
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
                        <button
                          type="button"
                          onClick={() => navigateTo(proj.projectKey, route.section)}
                          className="flex w-full items-center justify-between gap-1.5 rounded px-1.5 py-1 text-left"
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            <Icon
                              name={isSelected ? "ChevronDown" : "ChevronRight"}
                              className="size-3 shrink-0 text-muted-foreground"
                            />
                            <span className="truncate font-medium text-foreground">
                              {proj.displayName}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {proj.pendingCandidateCount > 0 ? (
                              <Badge
                                variant="outline"
                                className="evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                              >
                                {proj.pendingCandidateCount}
                              </Badge>
                            ) : null}
                            <Pill variant="outline" size="sm">
                              {`${proj.worktrees.length}wt`}
                            </Pill>
                          </div>
                        </button>
                      </CollapsibleTrigger>

                      <CollapsibleContent className="mt-1 space-y-0.5 pl-2">
                        {SECTION_ITEMS.map((sec) => {
                          const secActive = isSelected && route.section === sec.id;
                          return (
                            <button
                              key={sec.id}
                              type="button"
                              onClick={() => navigateTo(proj.projectKey, sec.id)}
                              className={
                                secActive
                                  ? "flex w-full items-center justify-between rounded bg-background px-2 py-1 text-left font-medium text-foreground shadow-2xs"
                                  : "flex w-full items-center justify-between rounded px-2 py-1 text-left text-muted-foreground hover:bg-background/60 hover:text-foreground"
                              }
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
                            </button>
                          );
                        })}

                        {proj.worktrees.length > 0 ? (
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
                      </CollapsibleContent>
                    </div>
                  </Collapsible>
                );
              })
            )}
          </div>
        </ScrollArea>

        <Separator />
        <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
          <span>业务仓 0 文件侵入</span>
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
            v{data?.diagnostics.upstreamVersion ?? "0.8.3"}
          </Badge>
        </div>
      </div>
    </TooltipProvider>
  );
}
