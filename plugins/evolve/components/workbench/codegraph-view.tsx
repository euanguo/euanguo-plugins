import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_SourceCode as SourceCode,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import { useEvolveTasks } from "../../hooks/use-evolve-tasks.tsx";
import type {
  CodeGraphOverviewDto,
  CodeNeighborDto,
  CodeSymbolHitDto,
} from "../../lib/schemas/evolve.ts";
import {
  codegraphStatusBadgeClass,
  codegraphStatusLabel,
  copyToClipboard,
  dedentCodeSnippet,
  formatWorktreeLabel,
} from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import {
  CodeCallGraphSvg,
  FileDependencyGraphSvg,
  SymbolKindDistributionBar,
} from "../charts/evolve-charts.tsx";

interface CodegraphViewProps {
  readonly detail: ProjectDetailData;
  readonly codegraphAvailable: boolean;
  readonly codegraphError: string | null;
  readonly initialQuery?: string | null;
  readonly onRefresh: () => void;
}

interface InspectedSymbolState {
  readonly symbol: CodeSymbolHitDto & { content: string };
  readonly neighbors: CodeNeighborDto[];
  readonly oppositeNeighbors: CodeNeighborDto[];
  readonly direction: "callers" | "callees";
  readonly depth: 1 | 2 | 3;
  readonly projectKey: string;
  readonly worktreeKey: string;
}

export function CodegraphView({
  detail,
  codegraphAvailable,
  codegraphError,
  initialQuery,
  onRefresh,
}: CodegraphViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { runTrackedTask } = useEvolveTasks();
  const { project, worktrees } = detail;
  const isComposite = project.topology === "composite-workspace";
  const activeMembers = project.members.filter(
    (m) => m.effectiveRole !== "muted" && m.enabled,
  );

  const [selectedWorktreeKey, setSelectedWorktreeKey] = useState<string>(
    worktrees[0]?.worktreeKey ?? "",
  );
  const [selectedMemberTarget, setSelectedMemberTarget] = useState<string>("all");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [hits, setHits] = useState<CodeSymbolHitDto[]>([]);
  const [groupByFile, setGroupByFile] = useState(false);
  const [fileFilter, setFileFilter] = useState<string | null>(null);
  const [hopDepth, setHopDepth] = useState<1 | 2 | 3>(1);
  const [overview, setOverview] = useState<CodeGraphOverviewDto | null>(null);
  const [trail, setTrail] = useState<InspectedSymbolState[]>([]);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const currentSymbol = trail.at(-1) ?? null;

  const filteredHits = useMemo(() => {
    if (!fileFilter) return hits;
    return hits.filter((h) => h.filePath === fileFilter);
  }, [fileFilter, hits]);

  const groupedHits = useMemo(() => {
    const groups = new Map<string, CodeSymbolHitDto[]>();
    for (const h of filteredHits) {
      const key = h.sourceRepo ? `[${h.sourceRepo}] ${h.filePath}` : h.filePath;
      const list = groups.get(key) ?? [];
      list.push(h);
      groups.set(key, list);
    }
    return Array.from(groups.entries());
  }, [filteredHits]);

  useEffect(() => {
    const exists = worktrees.some((w) => w.worktreeKey === selectedWorktreeKey);
    if (!exists && worktrees[0]) {
      setSelectedWorktreeKey(worktrees[0].worktreeKey);
    }
  }, [selectedWorktreeKey, worktrees]);

  useEffect(() => {
    const targetReady = isComposite
      ? activeMembers.some((m) => m.codegraphStatus === "ready")
      : worktrees.find((w) => w.worktreeKey === selectedWorktreeKey)
          ?.codegraphStatus === "ready";
    if (!targetReady || !codegraphAvailable) {
      setOverview(null);
      return;
    }
    const targetMember =
      isComposite && selectedMemberTarget !== "all"
        ? activeMembers.find(
            (m) => `${m.memberProjectKey}::${m.memberWorktreeKey}` === selectedMemberTarget,
          )
        : undefined;
    let cancelled = false;
    void rpc
      .call("getCodegraphOverview", {
        projectKey: targetMember?.memberProjectKey ?? project.projectKey,
        ...(targetMember
          ? { worktreeKey: targetMember.memberWorktreeKey }
          : !isComposite && selectedWorktreeKey
            ? { worktreeKey: selectedWorktreeKey }
            : {}),
        hubLimit: 10,
        fileLimit: 10,
      })
      .then((res) => {
        if (!cancelled) setOverview(res.indexed ? res : null);
      })
      .catch(() => {
        if (!cancelled) setOverview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeMembers,
    codegraphAvailable,
    isComposite,
    project.projectKey,
    rpc,
    selectedMemberTarget,
    selectedWorktreeKey,
    worktrees,
  ]);

  useEffect(() => {
    if (!isComposite || selectedMemberTarget === "all") return;
    const exists = activeMembers.some(
      (m) => `${m.memberProjectKey}::${m.memberWorktreeKey}` === selectedMemberTarget,
    );
    if (!exists) {
      setSelectedMemberTarget("all");
    }
  }, [activeMembers, isComposite, selectedMemberTarget]);

  const activeWorktree =
    worktrees.find((w) => w.worktreeKey === selectedWorktreeKey) ??
    worktrees[0] ??
    null;

  const selectedMember = isComposite
    ? activeMembers.find(
        (m) => `${m.memberProjectKey}::${m.memberWorktreeKey}` === selectedMemberTarget,
      ) ?? null
    : null;

  const hasCompositeTargets = isComposite && activeMembers.length > 0;
  const readyMembersCount = activeMembers.filter(
    (m) => m.codegraphStatus === "ready",
  ).length;

  const executeSearch = useCallback(
    async (searchText: string) => {
      const trimmed = searchText.trim();
      if (!trimmed) return;
      if (isComposite && !hasCompositeTargets) return;
      if (!isComposite && !activeWorktree) return;

      setBusyAction("search");
      setActionError(null);
      try {
        const res = isComposite
          ? selectedMember
            ? await rpc.call("searchCodegraph", {
                projectKey: selectedMember.memberProjectKey,
                worktreeKey: selectedMember.memberWorktreeKey,
                query: trimmed,
                limit: 25,
              })
            : await rpc.call("searchCodegraph", {
                projectKey: project.projectKey,
                query: trimmed,
                limit: 25,
              })
          : await rpc.call("searchCodegraph", {
              projectKey: project.projectKey,
              worktreeKey: activeWorktree?.worktreeKey,
              query: trimmed,
              limit: 25,
            });
        setHits(res.hits);
        setMobilePane("list");
        const first = res.hits[0];
        if (first) {
          const targetProjectKey =
            first.sourceProjectKey ??
            selectedMember?.memberProjectKey ??
            project.projectKey;
          const targetWorktreeKey =
            first.sourceWorktreeKey ??
            selectedMember?.memberWorktreeKey ??
            activeWorktree?.worktreeKey;
          if (targetWorktreeKey) {
            const inspected = await rpc.call("inspectCodeSymbol", {
              projectKey: targetProjectKey,
              worktreeKey: targetWorktreeKey,
              symbolId: first.id,
              direction: "callees",
              depth: hopDepth,
              includeOpposite: true,
            });
            setTrail([
              {
                symbol: inspected.symbol,
                neighbors: inspected.neighbors,
                oppositeNeighbors: inspected.oppositeNeighbors ?? [],
                direction: "callees",
                depth: hopDepth,
                projectKey: targetProjectKey,
                worktreeKey: targetWorktreeKey,
              },
            ]);
          }
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [
      activeWorktree,
      hasCompositeTargets,
      hopDepth,
      isComposite,
      project.projectKey,
      rpc,
      selectedMember,
    ],
  );

  const lastInitialQueryRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      initialQuery &&
      codegraphAvailable &&
      lastInitialQueryRef.current !== initialQuery
    ) {
      lastInitialQueryRef.current = initialQuery;
      setQuery(initialQuery);
      void executeSearch(initialQuery);
    }
  }, [codegraphAvailable, executeSearch, initialQuery]);

  const handleIndex = async (mode: "sync" | "rebuild") => {
    if (isComposite && !hasCompositeTargets) return;
    const wt = activeWorktree;
    if (!isComposite && !wt) return;
    setBusyAction(mode);
    setActionError(null);
    try {
      const res = await runTrackedTask({
        kind: "codegraph",
        title:
          mode === "rebuild"
            ? `全量重建 CodeGraph (${project.displayName})`
            : `增量同步 CodeGraph (${project.displayName})`,
        projectKey: project.projectKey,
        projectName: project.displayName,
        cancellable: false,
        initialLog: isComposite
          ? `target=${selectedMember ? selectedMember.dirName : "all-members"}`
          : `worktree=${wt ? formatWorktreeLabel(wt).combined : "unknown"}`,
        task: async () => {
          const out = isComposite
            ? selectedMember
              ? await rpc.call("indexCodegraph", {
                  projectKey: selectedMember.memberProjectKey,
                  worktreeKey: selectedMember.memberWorktreeKey,
                  mode,
                })
              : await rpc.call("indexCodegraph", {
                  projectKey: project.projectKey,
                  mode,
                })
            : await rpc.call("indexCodegraph", {
                projectKey: project.projectKey,
                worktreeKey: wt?.worktreeKey,
                mode,
              });
          return {
            result: out,
            summary: out.ok ? "CodeGraph 索引同步完成" : out.error ?? "建图存在警告",
          };
        },
      });
      if (!res.ok && res.error) setActionError(res.error);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleClean = async () => {
    if (isComposite && !hasCompositeTargets) return;
    const wt = activeWorktree;
    if (!isComposite && !wt) return;
    setBusyAction("clean");
    setActionError(null);
    try {
      if (isComposite) {
        const targets = selectedMember ? [selectedMember] : activeMembers;
        for (const m of targets) {
          await rpc.call("cleanCodegraph", {
            projectKey: m.memberProjectKey,
            worktreeKey: m.memberWorktreeKey,
          });
        }
      } else if (wt) {
        await rpc.call("cleanCodegraph", {
          projectKey: project.projectKey,
          worktreeKey: wt.worktreeKey,
        });
      }
      setHits([]);
      setTrail([]);
      setMobilePane("list");
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInspect = async (
    symbolId: string,
    direction: "callers" | "callees",
    overrideTarget?: { projectKey: string; worktreeKey: string },
    navMode: "push" | "replace" | "swap-dir" = "replace",
    depthOverride?: 1 | 2 | 3,
  ) => {
    const targetProjectKey =
      overrideTarget?.projectKey ??
      selectedMember?.memberProjectKey ??
      project.projectKey;
    const targetWorktreeKey =
      overrideTarget?.worktreeKey ??
      selectedMember?.memberWorktreeKey ??
      activeWorktree?.worktreeKey;
    if (!targetWorktreeKey) return;

    const effectiveDepth = depthOverride ?? hopDepth;
    setBusyAction(`inspect:${symbolId}`);
    setActionError(null);
    try {
      const res = await rpc.call("inspectCodeSymbol", {
        projectKey: targetProjectKey,
        worktreeKey: targetWorktreeKey,
        symbolId,
        direction,
        depth: effectiveDepth,
        includeOpposite: true,
      });
      const nextState: InspectedSymbolState = {
        symbol: res.symbol,
        neighbors: res.neighbors,
        oppositeNeighbors: res.oppositeNeighbors ?? [],
        direction,
        depth: effectiveDepth,
        projectKey: targetProjectKey,
        worktreeKey: targetWorktreeKey,
      };
      setTrail((prev) => {
        if (navMode === "push") {
          const existingIdx = prev.findIndex((s) => s.symbol.id === symbolId);
          if (existingIdx >= 0) {
            return [...prev.slice(0, existingIdx), nextState];
          }
          return [...prev.slice(-7), nextState];
        }
        if (navMode === "swap-dir" && prev.length > 0) {
          return [...prev.slice(0, -1), nextState];
        }
        return [nextState];
      });
      setMobilePane("detail");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-3">
      {!codegraphAvailable ? (
        <Alert variant="destructive">
          <Icon name="AlertTriangle" className="size-4" />
          <AlertTitle>宿主机 CodeGraph 原生二进制未就绪</AlertTitle>
          <AlertDescription className="text-xs">
            当前环境缺少 <code className="font-mono">@colbymchenry/codegraph</code> 原生库。可在顶栏安装运行时或执行{" "}
            <code className="font-mono">bb evolve setup</code>。
            {codegraphError ? ` 详情: ${codegraphError}` : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card className="min-w-0 overflow-hidden">
        <CardHeader
          className={
            mobilePane === "detail" && currentSymbol
              ? "hidden min-w-0 space-y-2.5 pb-2 lg:flex lg:flex-col"
              : "min-w-0 space-y-2.5 pb-2"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm font-semibold">
                {isComposite ? "多仓联邦 CodeGraph" : "外部沙盒 CodeGraph"}
              </CardTitle>
              {isComposite ? (
                <Badge
                  variant="outline"
                  className={
                    readyMembersCount > 0
                      ? "evolve-badge-success border-0"
                      : "evolve-badge-info border-0"
                  }
                >
                  {readyMembersCount}/{activeMembers.length} 成员仓就绪
                </Badge>
              ) : activeWorktree ? (
                <Badge
                  variant="outline"
                  className={codegraphStatusBadgeClass(
                    activeWorktree.codegraphStatus,
                  )}
                >
                  {codegraphStatusLabel(activeWorktree.codegraphStatus)}
                  {activeWorktree.codegraphNodeCount > 0
                    ? ` · ${activeWorktree.codegraphFileCount} 文件 / ${activeWorktree.codegraphNodeCount} 符号`
                    : ""}
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                className="h-7 text-xs"
                disabled={
                  (isComposite ? !hasCompositeTargets : !activeWorktree) ||
                  !codegraphAvailable ||
                  busyAction !== null
                }
                onClick={() => void handleIndex("sync")}
              >
                <Icon
                  name={busyAction === "sync" ? "Loading" : "FolderSync"}
                  className={
                    busyAction === "sync"
                      ? "mr-1 size-3 animate-spin"
                      : "mr-1 size-3"
                  }
                />
                {isComposite && !selectedMember ? "同步主仓索引" : "增量同步"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                className="h-7 text-xs"
                disabled={
                  (isComposite ? !hasCompositeTargets : !activeWorktree) ||
                  !codegraphAvailable ||
                  busyAction !== null
                }
                onClick={() => void handleIndex("rebuild")}
              >
                全量重建
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs text-muted-foreground"
                disabled={
                  (isComposite ? !hasCompositeTargets : !activeWorktree) ||
                  busyAction !== null
                }
                onClick={() => void handleClean()}
              >
                清理沙盒
              </Button>
            </div>
          </div>

          {/* Unified Target Picker + Symbol Search Row */}
          <div className="flex flex-wrap items-center gap-2">
            {isComposite ? (
              <Select
                value={selectedMemberTarget}
                onValueChange={setSelectedMemberTarget}
              >
                <SelectTrigger className="h-8 w-full text-xs sm:w-64">
                  <SelectValue placeholder="选择成员仓..." />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  <SelectItem value="all" className="text-xs">
                    全部成员仓联合 ({activeMembers.length} 仓)
                  </SelectItem>
                  {activeMembers.map((m) => (
                    <SelectItem
                      key={`${m.memberProjectKey}::${m.memberWorktreeKey}`}
                      value={`${m.memberProjectKey}::${m.memberWorktreeKey}`}
                      className="text-xs"
                    >
                      [{m.dirName}] {m.memberDisplayName} (
                      {codegraphStatusLabel(m.codegraphStatus)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Select
                value={activeWorktree?.worktreeKey ?? ""}
                onValueChange={setSelectedWorktreeKey}
              >
                <SelectTrigger className="h-8 w-full min-w-0 text-xs sm:w-72">
                  <SelectValue placeholder="选择 Worktree..." />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {worktrees.map((wt) => {
                    const wtLabel = formatWorktreeLabel(wt);
                    return (
                      <SelectItem
                        key={wt.worktreeKey}
                        value={wt.worktreeKey}
                        className="text-xs"
                      >
                        {wtLabel.combined}
                        {wtLabel.folderName ? ` (${wtLabel.folderName})` : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}

            <div className="flex w-full min-w-0 flex-1 gap-1.5 sm:min-w-[220px]">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void executeSearch(query);
                }}
                placeholder="输入函数、类或接口符号名并回车..."
                className="h-8 flex-1 text-xs"
              />
              <Button
                size="sm"
                variant="secondary"
                className="h-8 text-xs"
                disabled={
                  (isComposite ? !hasCompositeTargets : !activeWorktree) ||
                  !codegraphAvailable ||
                  !query.trim() ||
                  busyAction === "search"
                }
                onClick={() => void executeSearch(query)}
              >
                <Icon
                  name={busyAction === "search" ? "Loading" : "Search"}
                  className={
                    busyAction === "search"
                      ? "mr-1 size-3.5 animate-spin"
                      : "mr-1 size-3.5"
                  }
                />
                搜索
              </Button>
            </div>
          </div>

          {!isComposite && activeWorktree ? (
            <div className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="shrink-0">沙盒目标:</span>
              <span
                className="min-w-0 flex-1 truncate font-mono sm:max-w-md"
                title={activeWorktree.path}
              >
                {activeWorktree.path.replace(/^\/(?:Users|home)\/[^/]+/u, "~")}
              </span>
            </div>
          ) : selectedMember ? (
            <div className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="shrink-0">
                成员仓路径 ({selectedMember.effectiveRole}):
              </span>
              <span
                className="min-w-0 flex-1 truncate font-mono sm:max-w-md"
                title={selectedMember.memberPath}
              >
                {selectedMember.memberPath.replace(/^\/(?:Users|home)\/[^/]+/u, "~")}
              </span>
            </div>
          ) : null}
        </CardHeader>

        <CardContent
          className={
            mobilePane === "detail" && currentSymbol
              ? "space-y-3 p-3 lg:p-6 lg:pt-0"
              : "space-y-3"
          }
        >
          {actionError ? (
            <Alert variant="destructive">
              <AlertTitle className="text-xs">CodeGraph 操作失败</AlertTitle>
              <AlertDescription className="text-xs">{actionError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-12">
            {/* Click-to-Inspect Symbol Hit List */}
            <div
              className={
                mobilePane === "detail" && currentSymbol
                  ? "hidden min-w-0 lg:col-span-5 lg:block"
                  : "min-w-0 lg:col-span-5"
              }
            >
              <ScrollArea
                viewportProps={{
                  className:
                    "h-auto lg:max-h-[calc(100dvh-22rem)] lg:overscroll-contain",
                }}
              >
                <div className="space-y-1.5 lg:pr-3">
                  {hits.length === 0 ? (
                    overview?.indexed ? (
                      <div className="space-y-3">
                        <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-foreground">
                              架构概览与符号配比
                            </span>
                            <span className="evolve-tabular font-mono text-[10px] text-muted-foreground">
                              {overview.stats.files} 文件 · {overview.stats.symbols} 符号 · {overview.stats.edges} 边
                            </span>
                          </div>
                          {overview.kindCounts.length > 0 ? (
                            <SymbolKindDistributionBar
                              kindCounts={overview.kindCounts}
                            />
                          ) : null}
                        </div>

                        {overview.files.length > 0 || overview.hubs.length > 0 ? (
                          <FileDependencyGraphSvg
                            hubs={overview.hubs}
                            files={overview.files}
                            onSelectHub={(hub) => {
                              const matchedMember = hub.sourceRepo
                                ? activeMembers.find((m) => m.dirName === hub.sourceRepo)
                                : undefined;
                              const override = matchedMember
                                ? {
                                    projectKey: matchedMember.memberProjectKey,
                                    worktreeKey: matchedMember.memberWorktreeKey,
                                  }
                                : undefined;
                              void handleInspect(hub.id, "callers", override, "replace");
                            }}
                            onSelectFile={(fp) => {
                              const stem = fp.split("/").pop()?.replace(/\.[^.]+$/u, "") ?? fp;
                              setQuery(stem);
                              void executeSearch(stem);
                            }}
                          />
                        ) : null}

                        {overview.hubs.length > 0 ? (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              核心调用枢纽 (点击查看源码与调用链)
                            </div>
                            {overview.hubs.map((hub) => {
                              const matchedMember = hub.sourceRepo
                                ? activeMembers.find((m) => m.dirName === hub.sourceRepo)
                                : undefined;
                              const override = matchedMember
                                ? {
                                    projectKey: matchedMember.memberProjectKey,
                                    worktreeKey: matchedMember.memberWorktreeKey,
                                  }
                                : undefined;
                              return (
                                <Button
                                  key={`${hub.sourceRepo ?? "local"}:${hub.id}`}
                                  variant="outline"
                                  onClick={() =>
                                    void handleInspect(
                                      hub.id,
                                      "callers",
                                      override,
                                      "replace",
                                    )
                                  }
                                  className="h-auto w-full min-w-0 flex-col items-stretch gap-0.5 overflow-hidden p-2.5 text-left font-normal"
                                >
                                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                                    <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-foreground">
                                      {hub.name}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-1">
                                      {hub.sourceRepo ? (
                                        <Badge
                                          variant="secondary"
                                          className="px-1.5 py-0 text-[10px]"
                                        >
                                          {hub.sourceRepo}
                                        </Badge>
                                      ) : null}
                                      <Badge
                                        variant="outline"
                                        className="evolve-badge-info evolve-tabular border-0 px-1.5 py-0 text-[10px]"
                                      >
                                        {hub.callers} callers
                                      </Badge>
                                    </div>
                                  </div>
                                  <div className="truncate font-mono text-[10px] text-muted-foreground">
                                    {hub.filePath}:{hub.startLine} · {hub.kind}
                                  </div>
                                </Button>
                              );
                            })}
                          </div>
                        ) : null}

                        {overview.files.length > 0 ? (
                          <div className="space-y-1">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              符号密集文件 (Top Files)
                            </div>
                            {overview.files.slice(0, 6).map((f) => (
                              <div
                                key={`${f.sourceRepo ?? "local"}:${f.path}`}
                                className="flex items-center justify-between gap-2 rounded border border-border/70 px-2.5 py-1.5 text-[11px]"
                              >
                                <span className="min-w-0 flex-1 truncate font-mono text-foreground/90">
                                  {f.sourceRepo ? `[${f.sourceRepo}] ` : ""}
                                  {f.path}
                                </span>
                                <span className="evolve-tabular shrink-0 text-[10px] text-muted-foreground">
                                  {f.symbols} 符号
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <EmptyState
                        icon="Code"
                        message="构建索引后展示核心调用枢纽或搜索符号，点击任意结果直接查看源码与调用链。"
                      />
                    )
                  ) : (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                        <span className="text-muted-foreground">
                          命中 {filteredHits.length} 符号
                        </span>
                        <div className="flex items-center gap-1">
                          {fileFilter ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => setFileFilter(null)}
                            >
                              清除文件过滤
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant={groupByFile ? "secondary" : "outline"}
                            className="h-6 px-2 text-[10px]"
                            onClick={() => setGroupByFile((v) => !v)}
                          >
                            {groupByFile ? "已按文件分组" : "按文件分组"}
                          </Button>
                        </div>
                      </div>

                      {groupByFile ? (
                        <div className="space-y-2.5">
                          {groupedHits.map(([fileLabel, items]) => (
                            <div
                              key={fileLabel}
                              className="space-y-1 rounded-md border border-border/70 p-2"
                            >
                              <div className="truncate font-mono text-[10px] font-semibold text-muted-foreground">
                                {fileLabel} ({items.length})
                              </div>
                              {items.map((hit) => {
                                const active = currentSymbol?.symbol.id === hit.id;
                                const override =
                                  hit.sourceProjectKey && hit.sourceWorktreeKey
                                    ? {
                                        projectKey: hit.sourceProjectKey,
                                        worktreeKey: hit.sourceWorktreeKey,
                                      }
                                    : undefined;
                                return (
                                  <Button
                                    key={`${hit.sourceProjectKey ?? project.projectKey}:${hit.id}`}
                                    variant={active ? "secondary" : "ghost"}
                                    onClick={() =>
                                      void handleInspect(
                                        hit.id,
                                        currentSymbol?.direction ?? "callees",
                                        override,
                                        "replace",
                                      )
                                    }
                                    className="h-7 w-full justify-between px-2 text-xs font-normal"
                                  >
                                    <span className="truncate font-mono font-medium">
                                      {hit.name}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                                      {hit.kind} · L{hit.startLine}
                                    </span>
                                  </Button>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      ) : (
                        filteredHits.map((hit) => {
                          const active = currentSymbol?.symbol.id === hit.id;
                          const override =
                            hit.sourceProjectKey && hit.sourceWorktreeKey
                              ? {
                                  projectKey: hit.sourceProjectKey,
                                  worktreeKey: hit.sourceWorktreeKey,
                                }
                              : undefined;
                          return (
                            <Button
                              key={`${hit.sourceProjectKey ?? project.projectKey}:${hit.id}`}
                              variant={active ? "secondary" : "outline"}
                              onClick={() =>
                                void handleInspect(
                                  hit.id,
                                  currentSymbol?.direction ?? "callees",
                                  override,
                                  "replace",
                                )
                              }
                              className="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1 overflow-hidden p-2.5 text-left font-normal"
                            >
                              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                                <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-foreground">
                                  {hit.name}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  {hit.sourceRepo ? (
                                    <Badge
                                      variant="secondary"
                                      className="px-1.5 py-0 text-[10px]"
                                    >
                                      {hit.sourceRepo}
                                    </Badge>
                                  ) : null}
                                  <Pill variant="outline" size="sm">
                                    {hit.kind}
                                  </Pill>
                                  <Icon
                                    name="ChevronRight"
                                    className="size-3.5 text-muted-foreground lg:hidden"
                                  />
                                </div>
                              </div>
                              <div className="w-full min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                                {hit.filePath}:{hit.startLine}
                              </div>
                            </Button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              </ScrollArea>
            </div>

            {/* Source & Call-Graph Inspector with Trail Breadcrumbs */}
            <div
              className={
                mobilePane === "list"
                  ? "hidden min-w-0 space-y-3 lg:col-span-7 lg:block"
                  : "min-w-0 space-y-3 lg:col-span-7"
              }
            >
              {currentSymbol ? (
                <Card className="min-w-0 overflow-hidden border-0 shadow-none lg:border lg:shadow-xs">
                  <CardHeader className="space-y-2 p-0 pb-3 lg:p-6 lg:pb-2">
                    <div className="flex items-center lg:hidden">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        onClick={() => setMobilePane("list")}
                      >
                        <Icon name="ChevronLeft" className="mr-1 size-3.5" />
                        返回搜索结果 ({hits.length})
                      </Button>
                    </div>
                    {/* Call-Chain Breadcrumb Stack */}
                    {trail.length > 1 ? (
                      <div className="flex flex-wrap items-center gap-1 text-[11px]">
                        {trail.map((step, idx) => {
                          const isLast = idx === trail.length - 1;
                          return (
                            <span
                              key={step.symbol.id}
                              className="inline-flex max-w-full items-center gap-1"
                            >
                              {idx > 0 ? (
                                <Icon
                                  name="ChevronRight"
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                              ) : null}
                              <Button
                                size="sm"
                                variant={isLast ? "secondary" : "ghost"}
                                disabled={isLast}
                                className="h-6 max-w-full px-1.5 font-mono text-[10px]"
                                onClick={() => setTrail((prev) => prev.slice(0, idx + 1))}
                              >
                                <span className="truncate">{step.symbol.name}</span>
                              </Button>
                            </span>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <CardTitle className="break-words font-mono text-sm leading-snug [overflow-wrap:anywhere]">
                          {currentSymbol.symbol.name}
                        </CardTitle>
                        <CardDescription className="mt-0.5 break-all font-mono text-xs">
                          {currentSymbol.symbol.filePath}:
                          {currentSymbol.symbol.startLine}-
                          {currentSymbol.symbol.endLine}
                        </CardDescription>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          onClick={() =>
                            void copyToClipboard(
                              `${currentSymbol.symbol.filePath}:${currentSymbol.symbol.startLine}`,
                            ).then((ok) => {
                              if (ok) {
                                setCopiedPath(true);
                                setTimeout(() => setCopiedPath(false), 1500);
                              }
                            })
                          }
                        >
                          <Icon name="Copy" className="mr-1 size-3" />
                          {copiedPath ? "已复制" : "位置"}
                        </Button>
                        <div className="flex items-center rounded-md border border-border p-0.5">
                          {([1, 2, 3] as const).map((d) => (
                            <Button
                              key={d}
                              size="sm"
                              variant={hopDepth === d ? "secondary" : "ghost"}
                              className="h-6 px-1.5 text-[10px]"
                              onClick={() => {
                                setHopDepth(d);
                                void handleInspect(
                                  currentSymbol.symbol.id,
                                  currentSymbol.direction,
                                  {
                                    projectKey: currentSymbol.projectKey,
                                    worktreeKey: currentSymbol.worktreeKey,
                                  },
                                  "swap-dir",
                                  d,
                                );
                              }}
                            >
                              {d}H
                            </Button>
                          ))}
                        </div>
                        <div className="flex items-center rounded-md border border-border p-0.5">
                          <Button
                            size="sm"
                            variant={
                              currentSymbol.direction === "callers"
                                ? "secondary"
                                : "ghost"
                            }
                            className="h-6 px-2 text-[11px]"
                            onClick={() =>
                              void handleInspect(
                                currentSymbol.symbol.id,
                                "callers",
                                {
                                  projectKey: currentSymbol.projectKey,
                                  worktreeKey: currentSymbol.worktreeKey,
                                },
                                "swap-dir",
                              )
                            }
                          >
                            Callers
                          </Button>
                          <Button
                            size="sm"
                            variant={
                              currentSymbol.direction === "callees"
                                ? "secondary"
                                : "ghost"
                            }
                            className="h-6 px-2 text-[11px]"
                            onClick={() =>
                              void handleInspect(
                                currentSymbol.symbol.id,
                                "callees",
                                {
                                  projectKey: currentSymbol.projectKey,
                                  worktreeKey: currentSymbol.worktreeKey,
                                },
                                "swap-dir",
                              )
                            }
                          >
                            Callees
                          </Button>
                        </div>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-3 p-0 lg:p-6 lg:pt-0">
                    <CodeCallGraphSvg
                      centerSymbol={currentSymbol.symbol}
                      callers={
                        currentSymbol.direction === "callers"
                          ? currentSymbol.neighbors
                          : currentSymbol.oppositeNeighbors
                      }
                      callees={
                        currentSymbol.direction === "callees"
                          ? currentSymbol.neighbors
                          : currentSymbol.oppositeNeighbors
                      }
                      depth={currentSymbol.depth}
                      onSelectSymbol={(symId, prefDir) =>
                        void handleInspect(
                          symId,
                          prefDir,
                          {
                            projectKey: currentSymbol.projectKey,
                            worktreeKey: currentSymbol.worktreeKey,
                          },
                          "push",
                        )
                      }
                    />

                    <div className="max-h-72 overflow-auto rounded border border-border">
                      <SourceCode
                        content={dedentCodeSnippet(currentSymbol.symbol.content)}
                        path={currentSymbol.symbol.filePath}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>
                          {currentSymbol.direction === "callers"
                            ? "上游调用方 (Callers)"
                            : "下游被调用 (Callees)"}{" "}
                          ({currentSymbol.neighbors.length})
                        </span>
                      </div>
                      {currentSymbol.neighbors.length === 0 ? (
                        <div className="rounded border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                          未找到此方向的直接图谱邻居。
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {currentSymbol.neighbors.map((n) => (
                            <Button
                              key={`${n.id}-${n.edgeKind}`}
                              variant="outline"
                              onClick={() =>
                                void handleInspect(
                                  n.id,
                                  currentSymbol.direction,
                                  {
                                    projectKey: currentSymbol.projectKey,
                                    worktreeKey: currentSymbol.worktreeKey,
                                  },
                                  "push",
                                )
                              }
                              className="h-auto w-full min-w-0 flex-wrap justify-between gap-1.5 overflow-hidden px-2.5 py-1.5 text-left text-xs font-normal"
                            >
                              <span className="flex min-w-0 items-center gap-1.5 font-mono font-medium">
                                <Icon name="ArrowRight" className="size-3 shrink-0 text-muted-foreground" />
                                <span className="truncate">{n.name}</span>
                              </span>
                              <span className="max-w-full truncate font-mono text-[11px] text-muted-foreground">
                                {n.edgeKind} · {n.filePath}:{n.startLine}
                              </span>
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ) : (
                <EmptyState
                  icon="Code"
                  message="点击左侧符号即可预览源码，并在右侧直接切换 Callers / Callees 漫游调用链。"
                />
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
