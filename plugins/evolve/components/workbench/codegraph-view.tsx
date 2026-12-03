import { useEffect, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { TruncateStart } from "@bb-ui/truncate-start";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type {
  CodeNeighborDto,
  CodeSymbolHitDto,
} from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface CodegraphViewProps {
  readonly detail: ProjectDetailData;
  readonly codegraphAvailable: boolean;
  readonly codegraphError: string | null;
  readonly onRefresh: () => void;
}

export function CodegraphView({
  detail,
  codegraphAvailable,
  codegraphError,
  onRefresh,
}: CodegraphViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, worktrees } = detail;

  const [selectedWorktreeKey, setSelectedWorktreeKey] = useState<string>(
    worktrees[0]?.worktreeKey ?? "",
  );
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CodeSymbolHitDto[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<{
    symbol: CodeSymbolHitDto & { content: string };
    neighbors: CodeNeighborDto[];
    direction: "callers" | "callees";
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const exists = worktrees.some((w) => w.worktreeKey === selectedWorktreeKey);
    if (!exists && worktrees[0]) {
      setSelectedWorktreeKey(worktrees[0].worktreeKey);
    }
  }, [selectedWorktreeKey, worktrees]);

  const activeWorktree =
    worktrees.find((w) => w.worktreeKey === selectedWorktreeKey) ??
    worktrees[0] ??
    null;

  const handleIndex = async (mode: "sync" | "rebuild") => {
    if (!activeWorktree) return;
    setBusyAction(mode);
    setActionError(null);
    try {
      const res = await rpc.call("indexCodegraph", {
        projectKey: project.projectKey,
        worktreeKey: activeWorktree.worktreeKey,
        mode,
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
    if (!activeWorktree) return;
    setBusyAction("clean");
    setActionError(null);
    try {
      await rpc.call("cleanCodegraph", {
        projectKey: project.projectKey,
        worktreeKey: activeWorktree.worktreeKey,
      });
      setHits([]);
      setSelectedSymbol(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearch = async () => {
    if (!activeWorktree || !query.trim()) return;
    setBusyAction("search");
    setActionError(null);
    try {
      const res = await rpc.call("searchCodegraph", {
        projectKey: project.projectKey,
        worktreeKey: activeWorktree.worktreeKey,
        query: query.trim(),
        limit: 20,
      });
      setHits(res.hits);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInspect = async (
    symbolId: string,
    direction: "callers" | "callees",
  ) => {
    if (!activeWorktree) return;
    setBusyAction(`inspect:${symbolId}`);
    setActionError(null);
    try {
      const res = await rpc.call("inspectCodeSymbol", {
        projectKey: project.projectKey,
        worktreeKey: activeWorktree.worktreeKey,
        symbolId,
        direction,
      });
      setSelectedSymbol({
        symbol: res.symbol,
        neighbors: res.neighbors,
        direction,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      {!codegraphAvailable ? (
        <Alert variant="destructive">
          <Icon name="AlertTriangle" className="size-4" />
          <AlertTitle>宿主机 CodeGraph 原生二进制未就绪</AlertTitle>
          <AlertDescription className="text-xs">
            当前环境缺少 <code className="font-mono">@colbymchenry/codegraph</code> 原生库（常见于{" "}
            <code className="font-mono">--omit=optional</code> Git 安装）。请前往 BB 设置 → Evolve 点击“安装原生运行时”或执行{" "}
            <code className="font-mono">bb evolve setup</code>。{codegraphError ? `详情: ${codegraphError}` : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                Worktree 外部沙盒 CodeGraph 控制台
              </CardTitle>
              <CardDescription className="text-xs">
                索引与 <code className="font-mono">.codegraph/</code> 数据库隔离运行在 BB Host 沙盒目录中，绝不修改业务工作树与{" "}
                <code className="font-mono">.git/info/exclude</code>
              </CardDescription>
            </div>
            {activeWorktree ? (
              <Badge
                variant="outline"
                className={
                  activeWorktree.codegraphStatus === "ready"
                    ? "evolve-badge-success border-0"
                    : "evolve-badge-info border-0"
                }
              >
                {activeWorktree.codegraphStatus} · {activeWorktree.codegraphFileCount} 文件 /{" "}
                {activeWorktree.codegraphNodeCount} 符号
              </Badge>
            ) : null}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Select
              value={activeWorktree?.worktreeKey ?? ""}
              onValueChange={setSelectedWorktreeKey}
            >
              <SelectTrigger className="w-full sm:w-72">
                <SelectValue placeholder="选择 Worktree..." />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                {worktrees.map((wt) => (
                  <SelectItem key={wt.worktreeKey} value={wt.worktreeKey}>
                    {wt.branch ?? "HEAD"} · {wt.path}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              size="sm"
              disabled={!activeWorktree || !codegraphAvailable || busyAction !== null}
              onClick={() => handleIndex("sync")}
            >
              增量同步索引
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!activeWorktree || !codegraphAvailable || busyAction !== null}
              onClick={() => handleIndex("rebuild")}
            >
              全量重建
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!activeWorktree || busyAction !== null}
              onClick={handleClean}
            >
              清理外部沙盒
            </Button>
          </div>

          {activeWorktree ? (
            <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
              <span>当前工作树:</span>
              <TruncateStart className="max-w-md font-mono">
                {activeWorktree.path}
              </TruncateStart>
            </div>
          ) : null}
        </CardHeader>

        <CardContent className="space-y-3">
          {actionError ? (
            <Alert variant="destructive">
              <AlertTitle>CodeGraph 操作失败</AlertTitle>
              <AlertDescription className="text-xs">{actionError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSearch();
              }}
              placeholder="搜索函数、类、接口或模块符号..."
              className="max-w-md flex-1"
            />
            <Button
              variant="secondary"
              disabled={!activeWorktree || !codegraphAvailable || !query.trim()}
              onClick={handleSearch}
            >
              <Icon name="Search" className="mr-1 size-3.5" />
              搜索符号
            </Button>
          </div>

          <div className="grid gap-4 lg:grid-cols-12">
            <div className="space-y-2 lg:col-span-5">
              {hits.length === 0 ? (
                <EmptyState
                  icon="Code"
                  message="构建索引后输入符号名称检索调用图。"
                />
              ) : (
                hits.map((hit) => (
                  <div
                    key={hit.id}
                    className="space-y-1.5 rounded-md border border-border p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono font-semibold text-foreground">
                        {hit.name}
                      </span>
                      <Pill variant="outline" size="sm">
                        {hit.kind}
                      </Pill>
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {hit.filePath}:{hit.startLine}
                    </div>
                    <div className="flex gap-1.5 pt-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleInspect(hit.id, "callers")}
                      >
                        Callers
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleInspect(hit.id, "callees")}
                      >
                        Callees
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-3 lg:col-span-7">
              {selectedSymbol ? (
                <Card>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="font-mono text-sm">
                        {selectedSymbol.symbol.name}
                      </CardTitle>
                      <Badge variant="secondary">
                        {selectedSymbol.direction} ({selectedSymbol.neighbors.length})
                      </Badge>
                    </div>
                    <CardDescription className="font-mono text-xs">
                      {selectedSymbol.symbol.filePath}:{selectedSymbol.symbol.startLine}-
                      {selectedSymbol.symbol.endLine}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="max-h-64 overflow-auto rounded border border-border">
                      <SourceCode
                        content={selectedSymbol.symbol.content}
                        path={selectedSymbol.symbol.filePath}
                      />
                    </div>
                    {selectedSymbol.neighbors.length > 0 ? (
                      <div className="space-y-1">
                        <div className="text-xs font-medium text-muted-foreground">
                          关联图谱节点:
                        </div>
                        {selectedSymbol.neighbors.map((n) => (
                          <Button
                            key={`${n.id}-${n.edgeKind}`}
                            variant="outline"
                            onClick={() =>
                              handleInspect(n.id, selectedSymbol.direction)
                            }
                            className="h-auto w-full flex-wrap justify-between gap-1.5 px-2.5 py-1.5 text-left text-xs font-normal"
                          >
                            <span className="font-mono font-medium">
                              {n.name}
                            </span>
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {n.edgeKind} · {n.filePath}:{n.startLine}
                            </span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              ) : (
                <EmptyState
                  icon="Code"
                  message="选择左侧符号的 Callers 或 Callees 查看源码与调用边。"
                />
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
