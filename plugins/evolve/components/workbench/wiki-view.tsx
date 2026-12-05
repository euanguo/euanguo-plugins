import { useCallback, useEffect, useMemo, useState } from "react";
import {
  experimental_Diff as DiffView,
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
import type {
  WikiChangeItemDto,
  WikiPageDetailDto,
} from "../../lib/schemas/evolve.ts";
import { copyToClipboard, formatRelativeTime } from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface WikiViewProps {
  readonly detail: ProjectDetailData;
  readonly initialPageId?: string | null;
  readonly onRefresh: () => void;
}

export function WikiView({
  detail,
  initialPageId,
  onRefresh,
}: WikiViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, wikiPages } = detail;

  const [selectedId, setSelectedId] = useState<string | null>(
    initialPageId ?? wikiPages[0]?.id ?? null,
  );
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(
    initialPageId ? "detail" : "list",
  );
  const [pageDetail, setPageDetail] = useState<WikiPageDetailDto | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [filter, setFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("all");

  // Governed inline editor + SHA-verified proposal diff state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editMode, setEditMode] = useState<"reference" | "constraint">("reference");
  const [editBody, setEditBody] = useState("");
  const [stagedChange, setStagedChange] = useState<WikiChangeItemDto | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [lintSummary, setLintSummary] = useState<{
    pages: number;
    edges: number;
    lintFindingsCount: number;
    lintReportText: string;
  } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newKind, setNewKind] = useState<"reference" | "constraint">("reference");
  const [newContent, setNewContent] = useState("");
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (initialPageId) {
      setSelectedId(initialPageId);
      setMobilePane("detail");
    }
  }, [initialPageId]);

  const handleSelectPage = (pageId: string) => {
    setSelectedId(pageId);
    setMobilePane("detail");
  };

  useEffect(() => {
    if (!selectedId && wikiPages[0]) {
      setSelectedId(wikiPages[0].id);
    }
  }, [selectedId, wikiPages]);

  const loadPage = useCallback(
    (pageId: string | null) => {
      if (!pageId) {
        setPageDetail(null);
        return;
      }
      setLoadingPage(true);
      void rpc
        .call("getWikiPage", { projectKey: project.projectKey, id: pageId })
        .then((res) => {
          setPageDetail(res.page);
          setStagedChange(res.page?.pendingChanges[0] ?? null);
        })
        .catch((err) => {
          setFeedback({
            tone: "error",
            text: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => setLoadingPage(false));
    },
    [project.projectKey, rpc],
  );

  useEffect(() => {
    setEditing(false);
    setStagedChange(null);
    loadPage(selectedId);
  }, [loadPage, selectedId]);

  const pageTypes = useMemo(() => {
    const counts: Record<string, number> = { all: wikiPages.length };
    for (const p of wikiPages) {
      counts[p.type] = (counts[p.type] ?? 0) + 1;
    }
    return counts;
  }, [wikiPages]);

  const filteredPages = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return wikiPages.filter((p) => {
      if (typeFilter !== "all" && p.type !== typeFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q) ||
        p.snippet.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [filter, typeFilter, wikiPages]);

  const isEditableEntry = Boolean(
    pageDetail &&
      (pageDetail.id.startsWith("entries/") ||
        pageDetail.path.includes("entries/")),
  );

  const openInlineEditor = () => {
    if (!pageDetail) return;
    setEditTitle(pageDetail.title);
    setEditMode(pageDetail.type === "constraint" ? "constraint" : "reference");
    setEditBody(pageDetail.body);
    setStagedChange(null);
    setEditing(true);
  };

  const handleProposeEdit = async () => {
    if (!pageDetail || !editBody.trim()) return;
    setBusyAction("propose");
    setFeedback(null);
    try {
      const res = await rpc.call("proposeWikiChange", {
        projectKey: project.projectKey,
        operation: "update",
        entry: pageDetail.id,
        title: editTitle.trim() || pageDetail.title,
        mode: editMode,
        body: editBody,
        evidence: ["manual:bb-workbench"],
      });
      setStagedChange(res.change);
      setFeedback({
        tone: "ok",
        text: `已生成变更草案 ${res.change.id.slice(0, 10)}，核对下方 Diff 后即可应用发布`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyProposal = async (change: WikiChangeItemDto) => {
    setBusyAction("apply");
    setFeedback(null);
    try {
      await rpc.call("applyWikiChange", {
        projectKey: project.projectKey,
        changeId: change.id,
        expectedBaselineSha256: change.beforeSha256,
      });
      setStagedChange(null);
      setEditing(false);
      setFeedback({
        tone: "ok",
        text: `已校验基线 SHA-256 并发布更新：${change.entry}`,
      });
      onRefresh();
      loadPage(selectedId);
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRebuildLint = async () => {
    setBusyAction("rebuild");
    setFeedback(null);
    try {
      const res = await rpc.call("rebuildWikiIndex", {
        projectKey: project.projectKey,
      });
      setLintSummary(res);
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreate = async () => {
    if (!newTitle.trim() || !newContent.trim()) return;
    setBusyAction("create");
    setFeedback(null);
    try {
      const res = await rpc.call("upsertWikiPage", {
        projectKey: project.projectKey,
        title: newTitle.trim(),
        content: newContent.trim(),
        kind: newKind,
      });
      const created = res.pages.find(
        (p) => p.title.toLowerCase() === newTitle.trim().toLowerCase(),
      );
      setNewTitle("");
      setNewContent("");
      setCreateOpen(false);
      setFeedback({ tone: "ok", text: "已创建 Wiki 条目并提交外置私有 Git" });
      onRefresh();
      if (created) {
        setSelectedId(created.id);
        setMobilePane("detail");
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-3">
      {feedback ? (
        <Alert variant={feedback.tone === "error" ? "destructive" : "default"}>
          <Icon
            name={feedback.tone === "error" ? "AlertCircle" : "Check"}
            className="size-4"
          />
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>{feedback.text}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-5 shrink-0"
              onClick={() => setFeedback(null)}
              aria-label="关闭提示"
            >
              <Icon name="X" className="size-3" />
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Compact Toolbar (hidden on <lg when reading a Wiki page so正文 fills首屏) */}
      <div
        className={
          mobilePane === "detail"
            ? "hidden flex-col gap-2 lg:flex lg:flex-row lg:items-center lg:justify-between"
            : "flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between"
        }
      >
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative w-full min-w-0 sm:max-w-xs lg:max-w-sm">
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤标题 / 标签 / 内容..."
              className="h-8 w-full pr-7 text-xs"
            />
            {filter ? (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setFilter("")}
                aria-label="清空过滤"
                className="absolute right-1 top-1 size-6 text-muted-foreground"
              >
                <Icon name="X" className="size-3" />
              </Button>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto">
            {["all", "constraint", "reference"].map((t) => {
              const count = pageTypes[t] ?? 0;
              return (
                <Button
                  key={t}
                  size="sm"
                  variant={typeFilter === t ? "secondary" : "ghost"}
                  onClick={() => setTypeFilter(t)}
                  className="h-7 shrink-0 px-2 text-xs font-normal"
                >
                  {t === "all"
                    ? "全部"
                    : t === "constraint"
                      ? "强约束"
                      : "参考条目"}
                  <span className="evolve-tabular ml-1 text-[10px] text-muted-foreground">
                    {count}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            disabled={busyAction !== null}
            onClick={() => void handleRebuildLint()}
          >
            <Icon
              name={busyAction === "rebuild" ? "Loading" : "FolderSync"}
              className={
                busyAction === "rebuild"
                  ? "mr-1 size-3.5 animate-spin"
                  : "mr-1 size-3.5"
              }
            />
            重建索引 & Lint
          </Button>
          <Button
            size="sm"
            className="h-8 text-xs"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="Plus" className="mr-1 size-3.5" />
            新建条目
          </Button>
        </div>
      </div>

      {/* Dismissible Lint Report */}
      {lintSummary ? (
        <Alert>
          <Icon name="Info" className="size-4" />
          <AlertTitle className="flex items-center justify-between text-xs">
            <span>
              索引已重建：{lintSummary.pages} 页 · {lintSummary.edges} 条互链 ·{" "}
              {lintSummary.lintFindingsCount} 项 Lint 发现
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="size-5"
              onClick={() => setLintSummary(null)}
              aria-label="关闭报告"
            >
              <Icon name="X" className="size-3" />
            </Button>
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

      {/* Master-Detail Content-Driven Workspace (mobile switches cleanly between list and reader with zero nested scroll traps) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Card
          className={
            mobilePane === "detail"
              ? "hidden min-w-0 overflow-hidden lg:col-span-4 lg:block"
              : "min-w-0 overflow-hidden lg:col-span-4"
          }
        >
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              条目目录 ({filteredPages.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-2 pt-0">
            <ScrollArea
              viewportProps={{
                className:
                  "h-auto lg:max-h-[calc(100dvh-18rem)] lg:overscroll-contain",
              }}
            >
              <div className="space-y-1 lg:pr-3">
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
                        onClick={() => handleSelectPage(p.id)}
                        className="h-auto w-full min-w-0 flex-col items-stretch justify-start gap-1 overflow-hidden p-2.5 text-left font-normal lg:p-2"
                      >
                        <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {p.title}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <Badge
                              variant="outline"
                              className={
                                p.type === "constraint"
                                  ? "evolve-badge-danger shrink-0 border-0 px-1.5 py-0 text-[10px]"
                                  : "shrink-0 px-1.5 py-0 text-[10px]"
                              }
                            >
                              {p.type}
                            </Badge>
                            <Icon
                              name="ChevronRight"
                              className="size-3.5 text-muted-foreground lg:hidden"
                            />
                          </div>
                        </div>
                        <div className="flex w-full min-w-0 items-center justify-between gap-2 text-[10px] text-muted-foreground">
                          <span className="truncate font-mono">{p.id}</span>
                          <span className="shrink-0">
                            {formatRelativeTime(p.updatedAt)}
                          </span>
                        </div>
                      </Button>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        <Card
          className={
            mobilePane === "list"
              ? "hidden min-w-0 overflow-hidden lg:col-span-8 lg:block"
              : "min-w-0 overflow-hidden lg:col-span-8"
          }
        >
          <CardHeader className="space-y-2 pb-2">
            <div className="flex items-center lg:hidden">
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={() => setMobilePane("list")}
              >
                <Icon name="ChevronLeft" className="mr-1 size-3.5" />
                返回目录 ({filteredPages.length})
              </Button>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <CardTitle className="break-words text-base leading-snug [overflow-wrap:anywhere]">
                  {pageDetail?.title ?? "选择左侧条目查看正文"}
                </CardTitle>
                {pageDetail ? (
                  <CardDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span className="break-all font-mono">{pageDetail.path}</span>
                    <span>·</span>
                    <span>更新于 {formatRelativeTime(pageDetail.updatedAt)}</span>
                  </CardDescription>
                ) : null}
              </div>

              {pageDetail ? (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() =>
                      void copyToClipboard(pageDetail.body).then((ok) => {
                        if (ok) {
                          setFeedback({ tone: "ok", text: "已复制页面 Markdown" });
                        }
                      })
                    }
                  >
                    <Icon name="Copy" className="mr-1 size-3" />
                    复制
                  </Button>
                  {isEditableEntry ? (
                    editing ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => {
                          setEditing(false);
                          setStagedChange(null);
                        }}
                      >
                        退出编辑
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 text-xs"
                        onClick={openInlineEditor}
                      >
                        <Icon name="Edit" className="mr-1 size-3" />
                        编辑 / 发起 Diff 提案
                      </Button>
                    )
                  ) : null}
                </div>
              ) : null}
            </div>

            {pageDetail && pageDetail.tags.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {pageDetail.tags.map((tag) => (
                  <Pill key={tag} variant="secondary" size="sm">
                    {tag}
                  </Pill>
                ))}
              </div>
            ) : null}
          </CardHeader>

          <CardContent className="space-y-4">
            {/* Staged SHA-Verified Proposal Diff Review Banner */}
            {stagedChange ? (
              <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge
                      variant="outline"
                      className="evolve-badge-warning border-0"
                    >
                      待审草案 · {stagedChange.operation.toUpperCase()}
                    </Badge>
                    <code className="font-mono text-[11px] text-muted-foreground">
                      SHA: {stagedChange.beforeSha256?.slice(0, 10) ?? "new"} →{" "}
                      {stagedChange.afterSha256.slice(0, 10)}
                    </code>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setStagedChange(null)}
                    >
                      收起预览
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      disabled={busyAction === "apply"}
                      onClick={() => void handleApplyProposal(stagedChange)}
                    >
                      <Icon name="Check" className="mr-1 size-3" />
                      {busyAction === "apply"
                        ? "校验并应用中..."
                        : "核对无误 · 应用发布"}
                    </Button>
                  </div>
                </div>
                <div className="max-h-72 overflow-auto rounded border border-border bg-background">
                  <DiffView
                    patch={stagedChange.patch}
                    path={`wiki/${stagedChange.entry}.md`}
                    view="unified"
                  />
                </div>
              </div>
            ) : null}

            {editing && pageDetail ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-xs">条目标题</Label>
                    <Input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">条目性质</Label>
                    <Select
                      value={editMode}
                      onValueChange={(v) =>
                        setEditMode(v as "reference" | "constraint")
                      }
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-bb-plugin="evolve">
                        <SelectItem value="reference">reference (参考)</SelectItem>
                        <SelectItem value="constraint">constraint (强约束)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Markdown 正文</Label>
                  <Textarea
                    rows={14}
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    className="font-mono text-xs leading-relaxed"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditing(false);
                      setStagedChange(null);
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    disabled={busyAction === "propose" || !editBody.trim()}
                    onClick={() => void handleProposeEdit()}
                  >
                    {busyAction === "propose"
                      ? "生成草案中..."
                      : "生成 Diff 草案预览"}
                  </Button>
                </div>
              </div>
            ) : loadingPage && !pageDetail ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                加载页面内容中...
              </div>
            ) : pageDetail ? (
              <div className="min-w-0 space-y-4">
                <ScrollArea
                  viewportProps={{
                    className:
                      "h-auto lg:max-h-[calc(100dvh-21rem)] lg:overscroll-contain",
                  }}
                >
                  <div className="evolve-prose-safe prose prose-sm max-w-none dark:prose-invert lg:pr-3">
                    <Markdown content={pageDetail.body} />
                  </div>
                </ScrollArea>

                {/* Outlinks, Backlinks & Provenance Navigation */}
                {pageDetail.links.length > 0 ||
                pageDetail.backlinks.length > 0 ||
                pageDetail.sources.length > 0 ? (
                  <div className="space-y-2 border-t border-border pt-3 text-xs">
                    {pageDetail.links.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-muted-foreground">引用条目:</span>
                        {pageDetail.links.map((lnk) => (
                          <Button
                            key={lnk}
                            size="sm"
                            variant="outline"
                            className="h-6 max-w-full px-2 font-mono text-[11px] font-normal"
                            onClick={() => handleSelectPage(lnk)}
                          >
                            <span className="truncate">{lnk}</span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    {pageDetail.backlinks.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-muted-foreground">被引用自:</span>
                        {pageDetail.backlinks.map((bl) => (
                          <Button
                            key={bl}
                            size="sm"
                            variant="secondary"
                            className="h-6 max-w-full px-2 font-mono text-[11px] font-normal"
                            onClick={() => handleSelectPage(bl)}
                          >
                            <span className="truncate">{bl}</span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    {pageDetail.sources.length > 0 ? (
                      <div className="break-all text-[11px] text-muted-foreground">
                        溯源：{pageDetail.sources.join(" · ")}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <EmptyState
                icon="FileText"
                message="选择任意条目即可预览正文、编辑提案或查看反向引用。"
              />
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>新建外置 Wiki 条目</DialogTitle>
            <DialogDescription>
              写入外置 Markdown 百科并提交至外置私有 Git 仓，绝不触碰业务仓。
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
                  onValueChange={(v) =>
                    setNewKind(v as "reference" | "constraint")
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value="reference">reference (参考)</SelectItem>
                    <SelectItem value="constraint">constraint (强约束)</SelectItem>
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
                placeholder="支持标准 Markdown 与 [[entry]] 互链..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={
                busyAction === "create" || !newTitle.trim() || !newContent.trim()
              }
              onClick={() => void handleCreate()}
            >
              {busyAction === "create" ? "保存中..." : "创建并重建索引"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
