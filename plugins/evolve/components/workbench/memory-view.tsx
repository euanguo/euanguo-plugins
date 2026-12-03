import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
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
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Slider } from "@bb-ui/slider";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type { CandidateItemDto, MemoryItemDto } from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface MemoryViewProps {
  readonly detail: ProjectDetailData;
  readonly onRefresh: () => void;
}

export function MemoryView({ detail, onRefresh }: MemoryViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, memories, pendingCandidates } = detail;

  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [searchResults, setSearchResults] = useState<MemoryItemDto[] | null>(null);
  const [searchStrategy, setSearchStrategy] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [newContent, setNewContent] = useState("");
  const [newType, setNewType] = useState("constraint");
  const [newPriority, setNewPriority] = useState(8);

  const [editingCandidate, setEditingCandidate] = useState<CandidateItemDto | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [targetByCandidateId, setTargetByCandidateId] = useState<
    Record<string, string>
  >({});
  const [clearAllOpen, setClearAllOpen] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<MemoryItemDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const promotionTargets =
    project.topology === "composite-workspace"
      ? [
          {
            projectKey: project.projectKey,
            label: `当前工作区 (${project.displayName})`,
          },
          ...project.members
            .filter((m) => m.effectiveRole !== "muted" && m.enabled)
            .map((m) => ({
              projectKey: m.memberProjectKey,
              label: `回流至 [${m.dirName}] (${m.memberDisplayName})`,
            })),
        ]
      : [];

  const resolveDefaultTargetKey = (cand: CandidateItemDto): string => {
    const manual = targetByCandidateId[cand.id];
    if (manual && promotionTargets.some((t) => t.projectKey === manual)) {
      return manual;
    }
    if (
      cand.suggestedTargetProjectKey &&
      promotionTargets.some(
        (t) => t.projectKey === cand.suggestedTargetProjectKey,
      )
    ) {
      return cand.suggestedTargetProjectKey;
    }
    return project.projectKey;
  };

  const runSearch = async (text: string, type = kindFilter) => {
    setBusyId("search");
    setActionError(null);
    try {
      const res = await rpc.call("searchMemory", {
        projectKey: project.projectKey,
        query: text,
        limit: 50,
        ...(type !== "all" ? { type } : {}),
      });
      setSearchResults(res.results);
      setSearchStrategy(res.strategy);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveCandidate = async (
    candidateId: string,
    action: "approve_memory" | "promote_overlay" | "promote_wiki" | "reject",
    overrideTitle?: string,
    overrideContent?: string,
    targetProjectKey?: string,
  ) => {
    setBusyId(candidateId);
    setActionError(null);
    try {
      await rpc.call("resolveCandidate", {
        projectKey: project.projectKey,
        candidateId,
        action,
        ...(overrideTitle ? { overrideTitle } : {}),
        ...(overrideContent ? { overrideContent } : {}),
        ...(targetProjectKey && targetProjectKey !== project.projectKey
          ? { targetProjectKey }
          : {}),
      });
      setEditingCandidate(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateMemory = async () => {
    if (!newContent.trim()) return;
    setBusyId("create");
    setActionError(null);
    try {
      await rpc.call("addMemory", {
        projectKey: project.projectKey,
        content: newContent.trim(),
        type: newType,
        priority: newPriority,
        scene: "workbench-manual",
      });
      setNewContent("");
      setAddOpen(false);
      setSearchResults(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteMemory = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setActionError(null);
    try {
      await rpc.call("updateMemoryStatus", {
        projectKey: project.projectKey,
        id: deleteTarget.id,
        status: "deleted",
      });
      setDeleteTarget(null);
      setSearchResults((prev) =>
        prev ? prev.filter((item) => item.id !== deleteTarget.id) : null,
      );
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleClearAllPending = async () => {
    setBusyId("clear-pending");
    setActionError(null);
    try {
      await rpc.call("clearPendingCandidates", {
        projectKey: project.projectKey,
      });
      setClearAllOpen(false);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const shownMemories =
    searchResults ??
    (kindFilter === "all"
      ? memories
      : memories.filter((m) => m.type === kindFilter));

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {/* Pending Candidates Queue */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                Pending Candidates 待审队列 ({pendingCandidates.length})
              </CardTitle>
              <CardDescription className="text-xs">
                审阅确定性捕获与上游 Closeout 抽取候选项，决定写入工作记忆、升格为规则 Overlay 或沉淀至 Wiki
              </CardDescription>
            </div>
            {pendingCandidates.length >= 2 ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busyId === "clear-pending"}
                onClick={() => setClearAllOpen(true)}
              >
                全部忽略 ({pendingCandidates.length})
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="space-y-2.5">
          {pendingCandidates.length === 0 ? (
            <EmptyState
              icon="Check"
              message="待审队列已清空。"
            />
          ) : (
            pendingCandidates.map((cand) => (
              <div
                key={cand.id}
                className="space-y-2 rounded-md border border-border p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{cand.kind}</Badge>
                      <Pill variant="secondary" size="sm">
                        {cand.source}
                      </Pill>
                    </div>
                    <div className="font-medium text-sm text-foreground break-words">
                      {cand.title}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="shrink-0"
                    onClick={() => {
                      setEditingCandidate(cand);
                      setEditTitle(cand.title);
                      setEditContent(cand.content);
                    }}
                  >
                    编辑后审批
                  </Button>
                </div>
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                  {cand.content}
                </p>
                {cand.evidence ? (
                  <p className="font-mono text-[11px] text-muted-foreground/80">
                    依据: {cand.evidence}
                  </p>
                ) : null}
                {promotionTargets.length > 1 ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                    <span className="text-muted-foreground">沉淀目标:</span>
                    <Select
                      value={resolveDefaultTargetKey(cand)}
                      onValueChange={(val) =>
                        setTargetByCandidateId((prev) => ({
                          ...prev,
                          [cand.id]: val,
                        }))
                      }
                    >
                      <SelectTrigger className="h-7 w-64 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-bb-plugin="evolve">
                        {promotionTargets.map((t) => (
                          <SelectItem key={t.projectKey} value={t.projectKey} className="text-xs">
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    size="sm"
                    disabled={busyId === cand.id}
                    onClick={() =>
                      handleResolveCandidate(
                        cand.id,
                        "approve_memory",
                        undefined,
                        undefined,
                        resolveDefaultTargetKey(cand),
                      )
                    }
                  >
                    批准入记忆
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busyId === cand.id}
                    onClick={() =>
                      handleResolveCandidate(
                        cand.id,
                        "promote_overlay",
                        undefined,
                        undefined,
                        resolveDefaultTargetKey(cand),
                      )
                    }
                  >
                    升格 Rule Overlay
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyId === cand.id}
                    onClick={() =>
                      handleResolveCandidate(
                        cand.id,
                        "promote_wiki",
                        undefined,
                        undefined,
                        resolveDefaultTargetKey(cand),
                      )
                    }
                  >
                    沉淀到 Wiki
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyId === cand.id}
                    onClick={() => handleResolveCandidate(cand.id, "reject")}
                  >
                    忽略
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Working Memory Explorer */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                工作记忆浏览器 (上游 MemoryStore + jieba FTS)
              </CardTitle>
              <CardDescription className="text-xs">
                存储于外置 <code className="font-mono">.evolve/memory.db</code>
                {searchStrategy ? ` · 检索策略: ${searchStrategy}` : ""}
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setAddOpen(true)}>
              <Icon name="Plus" className="mr-1 size-3.5" />
              新增记忆
            </Button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runSearch(query);
              }}
              placeholder="输入关键词调用上游 MemoryStore.search（支持中文分词）..."
              className="max-w-md flex-1"
            />
            <Select
              value={kindFilter}
              onValueChange={(value) => {
                setKindFilter(value);
                if (searchResults !== null) {
                  void runSearch(query, value);
                }
              }}
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                <SelectItem value="all">全部类型</SelectItem>
                <SelectItem value="constraint">constraint</SelectItem>
                <SelectItem value="decision">decision</SelectItem>
                <SelectItem value="pitfall">pitfall</SelectItem>
                <SelectItem value="preference">preference</SelectItem>
                <SelectItem value="fact">fact</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="secondary"
              disabled={busyId === "search"}
              onClick={() => runSearch(query)}
            >
              <Icon name="Search" className="mr-1 size-3.5" />
              检索
            </Button>
            {searchResults !== null ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setSearchResults(null);
                  setSearchStrategy(null);
                }}
              >
                清除检索
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="space-y-2">
          {shownMemories.length === 0 ? (
            <EmptyState icon="Layers" message="暂无匹配的工作记忆记录。" />
          ) : (
            shownMemories.map((mem) => (
              <div
                key={mem.id}
                className="flex items-start justify-between gap-3 rounded-md border border-border/80 p-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{mem.type}</Badge>
                    <Pill variant="secondary" size="sm">
                      P{mem.priority}
                    </Pill>
                    {typeof mem.score === "number" ? (
                      <span className="evolve-text-info font-mono text-[11px]">
                        score {mem.score.toFixed(3)}
                      </span>
                    ) : null}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {mem.id}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-foreground">
                    {mem.content}
                  </p>
                  <div className="text-[11px] text-muted-foreground">
                    场景: {mem.scene} · 更新于 {mem.updatedAt}
                  </div>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => setDeleteTarget(mem)}
                  aria-label="删除记忆"
                >
                  <Icon name="Trash2" className="size-3.5" />
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Add Memory Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>写入外置工作记忆</DialogTitle>
            <DialogDescription>
              直接通过上游 <code className="font-mono">MemoryStore.put</code> 写入外置库，不修改业务项目文件。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>记忆分类</Label>
                <Select value={newType} onValueChange={setNewType}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value="constraint">constraint (强约束)</SelectItem>
                    <SelectItem value="decision">decision (架构决策)</SelectItem>
                    <SelectItem value="pitfall">pitfall (踩坑避险)</SelectItem>
                    <SelectItem value="preference">preference (工程偏好)</SelectItem>
                    <SelectItem value="fact">fact (项目事实)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>优先级 ({newPriority})</Label>
                <Slider
                  min={1}
                  max={10}
                  step={1}
                  value={[newPriority]}
                  onValueChange={(val) => setNewPriority(val[0] ?? 7)}
                  className="pt-2"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>记忆内容</Label>
              <Textarea
                rows={4}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="例如：本仓鉴权统一走 middleware/session-guard，禁止在路由内手动解析 Cookie..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button
              disabled={busyId === "create" || !newContent.trim()}
              onClick={handleCreateMemory}
            >
              保存到外置记忆库
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit & Resolve Candidate Dialog */}
      <Dialog
        open={editingCandidate !== null}
        onOpenChange={(open) => {
          if (!open) setEditingCandidate(null);
        }}
      >
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>编辑并审批候选知识</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>标题</Label>
              <Input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>内容</Label>
              <Textarea
                rows={5}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
              />
            </div>
            {editingCandidate && promotionTargets.length > 1 ? (
              <div className="space-y-1.5">
                <Label>写入目标仓库 / 工作区</Label>
                <Select
                  value={resolveDefaultTargetKey(editingCandidate)}
                  onValueChange={(val) =>
                    setTargetByCandidateId((prev) => ({
                      ...prev,
                      [editingCandidate.id]: val,
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    {promotionTargets.map((t) => (
                      <SelectItem key={t.projectKey} value={t.projectKey}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
          <DialogFooter className="flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => setEditingCandidate(null)}
            >
              取消
            </Button>
            {editingCandidate ? (
              <>
                <Button
                  variant="secondary"
                  disabled={busyId === editingCandidate.id}
                  onClick={() =>
                    handleResolveCandidate(
                      editingCandidate.id,
                      "promote_overlay",
                      editTitle,
                      editContent,
                      resolveDefaultTargetKey(editingCandidate),
                    )
                  }
                >
                  升格 Overlay
                </Button>
                <Button
                  variant="outline"
                  disabled={busyId === editingCandidate.id}
                  onClick={() =>
                    handleResolveCandidate(
                      editingCandidate.id,
                      "promote_wiki",
                      editTitle,
                      editContent,
                      resolveDefaultTargetKey(editingCandidate),
                    )
                  }
                >
                  沉淀 Wiki
                </Button>
                <Button
                  disabled={busyId === editingCandidate.id}
                  onClick={() =>
                    handleResolveCandidate(
                      editingCandidate.id,
                      "approve_memory",
                      editTitle,
                      editContent,
                      resolveDefaultTargetKey(editingCandidate),
                    )
                  }
                >
                  批准入记忆
                </Button>
              </>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title="确认删除该条工作记忆？"
          description={deleteTarget?.content ?? ""}
          confirmLabel="确认删除"
          pending={busyId === deleteTarget?.id}
          onConfirm={handleDeleteMemory}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>

      <ConfirmDeleteDialog
        open={clearAllOpen}
        onOpenChange={setClearAllOpen}
      >
        <ConfirmDeleteDialogContent
          title={`确认全部忽略 ${pendingCandidates.length} 条待审候选？`}
          description="全部忽略后，这些候选项将移出待审队列且后续不会因同一对话再次重复捕获。"
          confirmLabel="确认全部忽略"
          pending={busyId === "clear-pending"}
          onConfirm={handleClearAllPending}
          onCancel={() => setClearAllOpen(false)}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
