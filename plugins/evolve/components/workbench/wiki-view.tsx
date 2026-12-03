import { useEffect, useState } from "react";
import {
  experimental_SourceCode as SourceCode,
  Markdown,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type { WikiPageDetailDto } from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface WikiViewProps {
  readonly detail: ProjectDetailData;
  readonly onRefresh: () => void;
}

export function WikiView({ detail, onRefresh }: WikiViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, wikiPages } = detail;

  const [selectedId, setSelectedId] = useState<string | null>(
    wikiPages[0]?.id ?? null,
  );
  const [pageDetail, setPageDetail] = useState<WikiPageDetailDto | null>(null);
  const [filter, setFilter] = useState("");
  const [lintSummary, setLintSummary] = useState<{
    pages: number;
    edges: number;
    lintFindingsCount: number;
    lintReportText: string;
  } | null>(null);
  const [rebuilding, setRebuilding] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newKind, setNewKind] = useState<"reference" | "constraint">("reference");
  const [newContent, setNewContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId && wikiPages[0]) {
      setSelectedId(wikiPages[0].id);
    }
  }, [selectedId, wikiPages]);

  useEffect(() => {
    if (!selectedId) {
      setPageDetail(null);
      return;
    }
    let cancelled = false;
    void rpc
      .call("getWikiPage", { projectKey: project.projectKey, id: selectedId })
      .then((res) => {
        if (!cancelled) setPageDetail(res.page);
      })
      .catch((err) => {
        if (!cancelled) {
          setActionError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.projectKey, rpc, selectedId]);

  const handleRebuildLint = async () => {
    setRebuilding(true);
    setActionError(null);
    try {
      const res = await rpc.call("rebuildWikiIndex", {
        projectKey: project.projectKey,
      });
      setLintSummary(res);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRebuilding(false);
    }
  };

  const handleCreate = async () => {
    if (!newTitle.trim() || !newContent.trim()) return;
    setSaving(true);
    setActionError(null);
    try {
      await rpc.call("upsertWikiPage", {
        projectKey: project.projectKey,
        title: newTitle.trim(),
        content: newContent.trim(),
        kind: newKind,
      });
      setNewTitle("");
      setNewContent("");
      setCreateOpen(false);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const filteredPages = wikiPages.filter((p) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      p.title.toLowerCase().includes(q) ||
      p.path.toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 items-center gap-2">
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤 Wiki 条目 / 标签 / 路径..."
            className="max-w-sm"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={rebuilding}
            onClick={handleRebuildLint}
          >
            <Icon
              name={rebuilding ? "Loading" : "FolderSync"}
              className={rebuilding ? "mr-1 size-3.5 animate-spin" : "mr-1 size-3.5"}
            />
            重建索引 & Lint
          </Button>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Icon name="Plus" className="mr-1 size-3.5" />
            新建 Wiki 条目
          </Button>
        </div>
      </div>

      {lintSummary ? (
        <Alert>
          <Icon name="Info" className="size-4" />
          <AlertTitle>
            索引已重建：{lintSummary.pages} 页 · {lintSummary.edges} 条图边 ·{" "}
            {lintSummary.lintFindingsCount} 项 Lint 发现
          </AlertTitle>
          <AlertDescription>
            <div className="mt-1 max-h-40 overflow-auto rounded border border-border">
              <SourceCode
                content={lintSummary.lintReportText}
                path="lint-report.txt"
              />
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              条目目录 ({filteredPages.length})
            </CardTitle>
            <CardDescription className="text-xs">
              外置 Markdown 仓库，直接复用上游 <code className="font-mono">Wiki</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="p-2">
            <ScrollArea className="h-[460px]">
              <div className="space-y-1 pr-2">
                {filteredPages.length === 0 ? (
                  <EmptyState
                    icon="FileText"
                    message="未找到匹配的 Wiki 页面。"
                  />
                ) : (
                  filteredPages.map((p) => {
                    const active = p.id === selectedId;
                    return (
                      <Button
                        key={p.id}
                        variant={active ? "secondary" : "ghost"}
                        onClick={() => setSelectedId(p.id)}
                        className="h-auto w-full flex-col items-stretch justify-start gap-0.5 p-2 text-left font-normal"
                      >
                        <div className="flex w-full items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {p.title}
                          </span>
                          <Badge variant="outline" className="text-[10px]">
                            {p.type}
                          </Badge>
                        </div>
                        <div className="w-full truncate font-mono text-[10px] text-muted-foreground">
                          {p.path}
                        </div>
                      </Button>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        <Card className="lg:col-span-8">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  {pageDetail?.title ?? "选择左侧 Wiki 页面查看详情"}
                </CardTitle>
                {pageDetail ? (
                  <CardDescription className="font-mono text-xs">
                    {pageDetail.path} · 更新于 {pageDetail.updatedAt}
                  </CardDescription>
                ) : null}
              </div>
              {pageDetail && pageDetail.tags.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {pageDetail.tags.map((tag) => (
                    <Pill key={tag} variant="secondary" size="sm">
                      {tag}
                    </Pill>
                  ))}
                </div>
              ) : null}
            </div>
          </CardHeader>
          <CardContent>
            {pageDetail ? (
              <ScrollArea className="h-[460px] pr-2">
                <div className="prose prose-sm max-w-none dark:prose-invert">
                  <Markdown content={pageDetail.body} />
                </div>
                {pageDetail.sources.length > 0 ? (
                  <div className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
                    来源：{pageDetail.sources.join(" · ")}
                  </div>
                ) : null}
              </ScrollArea>
            ) : (
              <EmptyState icon="FileText" message="选择任意页面以预览正文与反向关联。" />
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>写入外置 Wiki 条目</DialogTitle>
            <DialogDescription>
              通过上游 <code className="font-mono">KnowledgeStore.add(..., apply: true)</code> 写入并提交至外置私有 Git 仓。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>条目标题</Label>
                <Input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="例如：多 Worktree 鉴权端口共享约定"
                />
              </div>
              <div className="space-y-1.5">
                <Label>条目性质</Label>
                <Select
                  value={newKind}
                  onValueChange={(v) => setNewKind(v as "reference" | "constraint")}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value="reference">reference (参考)</SelectItem>
                    <SelectItem value="constraint">constraint (约束)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Markdown 正文</Label>
              <Textarea
                rows={7}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="支持标准 Markdown 与 Wiki 互链..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={saving || !newTitle.trim() || !newContent.trim()}
              onClick={handleCreate}
            >
              创建并重建索引
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
