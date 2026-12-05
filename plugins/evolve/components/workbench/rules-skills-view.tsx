import { useMemo, useState } from "react";
import { Markdown, useRpc } from "@get-bb/plugin-sdk/app";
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
import { Progress } from "@bb-ui/progress";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type { RuleOverlayDto } from "../../lib/schemas/evolve.ts";
import {
  copyToClipboard,
  splitBilingualDescription,
} from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ExpandableText } from "../ui/expandable-text.tsx";

interface RulesSkillsViewProps {
  readonly detail: ProjectDetailData;
  readonly onRefresh: () => void;
}

export function RulesSkillsView({ detail, onRefresh }: RulesSkillsViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, overlays, skills, effectivePreview } = detail;

  const [overlayFilter, setOverlayFilter] = useState("");
  const [skillFilter, setSkillFilter] = useState("");
  const [skillSourceFilter, setSkillSourceFilter] = useState<string>("all");

  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [priority, setPriority] = useState(70);
  const [scopePathsText, setScopePathsText] = useState("");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [lastCommit, setLastCommit] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RuleOverlayDto | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const budgetPct = Math.min(
    100,
    Math.round(
      (effectivePreview.injectedChars / Math.max(1, effectivePreview.budgetChars)) *
        100,
    ),
  );

  const filteredOverlays = useMemo(() => {
    const q = overlayFilter.trim().toLowerCase();
    if (!q) return overlays;
    return overlays.filter(
      (ov) =>
        ov.title.toLowerCase().includes(q) ||
        ov.content.toLowerCase().includes(q) ||
        ov.scopePaths.some((p) => p.toLowerCase().includes(q)),
    );
  }, [overlayFilter, overlays]);

  const filteredSkills = useMemo(() => {
    const q = skillFilter.trim().toLowerCase();
    return skills.filter((sk) => {
      if (skillSourceFilter !== "all" && sk.source !== skillSourceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q)
      );
    });
  }, [skillFilter, skillSourceFilter, skills]);

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    }
  };

  const openNew = () => {
    setEditingId(undefined);
    setTitle("");
    setContent("");
    setPriority(70);
    setScopePathsText("");
    setEditOpen(true);
  };

  const openEdit = (item: RuleOverlayDto) => {
    setEditingId(item.id);
    setTitle(item.title);
    setContent(item.content);
    setPriority(item.priority);
    setScopePathsText(item.scopePaths.join(", "));
    setEditOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim() || !content.trim()) return;
    setBusyId("save");
    setActionError(null);
    try {
      const scopePaths = scopePathsText
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const res = await rpc.call("upsertOverlay", {
        projectKey: project.projectKey,
        ...(editingId ? { id: editingId } : {}),
        title: title.trim(),
        content: content.trim(),
        priority,
        scopePaths,
      });
      setLastCommit(res.commit);
      setEditOpen(false);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (item: RuleOverlayDto, enabled: boolean) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      const res = await rpc.call("upsertOverlay", {
        projectKey: project.projectKey,
        id: item.id,
        title: item.title,
        content: item.content,
        priority: item.priority,
        scopePaths: item.scopePaths,
        enabled,
      });
      setLastCommit(res.commit);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickPriority = async (item: RuleOverlayDto, nextPriority: number) => {
    const clamped = Math.min(100, Math.max(0, nextPriority));
    if (clamped === item.priority) return;
    setBusyId(item.id);
    setActionError(null);
    try {
      const res = await rpc.call("upsertOverlay", {
        projectKey: project.projectKey,
        id: item.id,
        title: item.title,
        content: item.content,
        priority: clamped,
        scopePaths: item.scopePaths,
        enabled: item.enabled,
      });
      setLastCommit(res.commit);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setActionError(null);
    try {
      await rpc.call("deleteOverlay", {
        projectKey: project.projectKey,
        id: deleteTarget.id,
      });
      setDeleteTarget(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Rule Overlays Manager */}
        <Card className="min-w-0 overflow-hidden lg:col-span-7">
          <CardHeader className="space-y-2 pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm font-semibold">
                  规则 Overlay ({project.activeOverlayCount}/{overlays.length})
                </CardTitle>
                {lastCommit ? (
                  <Pill variant="outline" size="sm" className="font-mono">
                    @{lastCommit.slice(0, 7)}
                  </Pill>
                ) : null}
              </div>
              <Button size="sm" className="h-7 text-xs" onClick={openNew}>
                <Icon name="Plus" className="mr-1 size-3.5" />
                新增规则
              </Button>
            </div>
            {overlays.length > 3 ? (
              <Input
                value={overlayFilter}
                onChange={(e) => setOverlayFilter(e.target.value)}
                placeholder="过滤规则标题、内容或路径作用域..."
                className="h-7 text-xs"
              />
            ) : null}
          </CardHeader>

          <CardContent className="space-y-2">
            {filteredOverlays.length === 0 ? (
              <EmptyState
                icon="SlidersHorizontal"
                message={
                  overlays.length > 0
                    ? "未找到匹配的规则 Overlay。"
                    : "暂无规则 Overlay；可新增一条强约束，或从待审候选中一键升格。"
                }
              />
            ) : (
              filteredOverlays.map((ov) => {
                const rowBusy = busyId === ov.id;
                return (
                  <div
                    key={ov.id}
                    className={
                      ov.enabled
                        ? "space-y-1.5 rounded-md border border-border p-3 text-xs"
                        : "space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-3 text-xs opacity-75"
                    }
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <Switch
                          checked={ov.enabled}
                          disabled={rowBusy}
                          aria-label={`启停规则 ${ov.title}`}
                          onCheckedChange={(checked) =>
                            void handleToggle(ov, checked)
                          }
                        />
                        <div className="flex shrink-0 items-center gap-0.5 rounded border border-border px-1 py-0.5">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-6 sm:size-4"
                            disabled={rowBusy || ov.priority <= 0}
                            aria-label="降低优先级"
                            onClick={() =>
                              void handleQuickPriority(ov, ov.priority - 10)
                            }
                          >
                            <Icon name="ChevronDown" className="size-3" />
                          </Button>
                          <span className="evolve-tabular px-1 font-mono text-[10px] font-medium">
                            P{ov.priority}
                          </span>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-6 sm:size-4"
                            disabled={rowBusy || ov.priority >= 100}
                            aria-label="提高优先级"
                            onClick={() =>
                              void handleQuickPriority(ov, ov.priority + 10)
                            }
                          >
                            <Icon name="ChevronUp" className="size-3" />
                          </Button>
                        </div>
                        <span className="min-w-0 break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                          {ov.title}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground"
                          onClick={() => openEdit(ov)}
                          aria-label="编辑规则"
                        >
                          <Icon name="Edit" className="size-3.5" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          onClick={() => setDeleteTarget(ov)}
                          aria-label="删除规则"
                        >
                          <Icon name="Trash2" className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                    <p className="whitespace-pre-wrap break-words pl-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                      {ov.content}
                    </p>
                    {ov.scopePaths.length > 0 ? (
                      <div className="flex flex-wrap gap-1 pl-1">
                        {ov.scopePaths.map((sp) => (
                          <Pill key={sp} variant="outline" size="sm">
                            {sp}
                          </Pill>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Authoritative Effective Context Preview (Rendered from real backend runtime-context.ts) */}
        <Card className="min-w-0 overflow-hidden lg:col-span-5">
          <CardHeader className="space-y-2 pb-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold">
                真实注入上下文预览
              </CardTitle>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() =>
                  void handleCopy("preview", effectivePreview.instructions)
                }
              >
                <Icon name="Copy" className="mr-1 size-3" />
                {copiedKey === "preview" ? "已复制" : "复制"}
              </Button>
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span>
                  {effectivePreview.activeOverlayCount} 规则 ·{" "}
                  {effectivePreview.wikiConstraintCount} Wiki 约束 ·{" "}
                  {effectivePreview.memoryCount} 记忆 ·{" "}
                  {effectivePreview.openSessionCount} 会话
                </span>
                <span className="evolve-tabular font-mono">
                  {effectivePreview.injectedChars} / {effectivePreview.budgetChars}
                </span>
              </div>
              <Progress value={budgetPct} className="h-1.5" />
            </div>
          </CardHeader>
          <CardContent>
            <ScrollArea
              className="rounded-md border border-border bg-muted/30"
              viewportProps={{
                className:
                  "max-h-72 h-auto p-3 lg:max-h-[420px] lg:overscroll-contain",
              }}
            >
              <div className="evolve-prose-safe prose prose-sm max-w-none text-xs text-foreground dark:prose-invert">
                <Markdown content={effectivePreview.instructions} />
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>

      {/* Bundled Evolve Skills Directory (Structured Bilingual Cards + Copy Command) */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="space-y-2 pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="text-sm font-semibold">
                内置 Evolve Skills ({filteredSkills.length}/{skills.length})
              </CardTitle>
              <CardDescription className="text-xs">
                随上游 v0.10.0 同步并钉扎于外置私有 Git 仓，点击即可复制斜杠触发指令
              </CardDescription>
            </div>
            <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
              <Input
                value={skillFilter}
                onChange={(e) => setSkillFilter(e.target.value)}
                placeholder="筛选技能名或用途..."
                className="h-8 w-full text-xs sm:h-7 sm:w-44"
              />
              {[
                { id: "all", label: "全部" },
                { id: "upstream-bundled", label: "上游工作流" },
                { id: "plugin-native", label: "插件原生" },
              ].map((src) => (
                <Button
                  key={src.id}
                  size="sm"
                  variant={skillSourceFilter === src.id ? "secondary" : "ghost"}
                  onClick={() => setSkillSourceFilter(src.id)}
                  className="h-7 px-2 text-xs font-normal"
                >
                  {src.label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {filteredSkills.length === 0 ? (
            <EmptyState icon="Workflow" message="未找到匹配的 Skill。" />
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredSkills.map((sk) => {
                const parsed = splitBilingualDescription(sk.description);
                const triggerCmd = `/${sk.name}`;
                return (
                  <div
                    key={sk.name}
                    className="flex min-w-0 flex-col justify-between gap-2 overflow-hidden rounded-md border border-border/90 p-3 text-xs transition-colors hover:border-foreground/30"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-1.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="break-all font-mono text-xs font-semibold text-foreground">
                              {sk.name}
                            </span>
                            {parsed.tag ? (
                              <Badge
                                variant="secondary"
                                className="shrink-0 px-1.5 py-0 text-[10px]"
                              >
                                {parsed.tag}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 max-w-full shrink-0 px-1.5 font-mono text-[10px]"
                          onClick={() => void handleCopy(sk.name, triggerCmd)}
                        >
                          <Icon name="Copy" className="mr-1 size-3 shrink-0" />
                          <span className="truncate">
                            {copiedKey === sk.name ? "已复制" : triggerCmd}
                          </span>
                        </Button>
                      </div>
                      <p className="break-words text-xs leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">
                        {parsed.zhSummary}
                      </p>
                      {parsed.enDetail ? (
                        <ExpandableText
                          text={parsed.enDetail}
                          lines={2}
                          className="text-[11px] text-muted-foreground"
                        />
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/50 pt-1.5 text-[10px] text-muted-foreground">
                      <div className="flex items-center gap-1">
                        {sk.disableModelInvocation ? (
                          <Pill variant="outline" size="sm">
                            需手动调用
                          </Pill>
                        ) : (
                          <Pill variant="secondary" size="sm">
                            自动/手动
                          </Pill>
                        )}
                      </div>
                      {sk.boundCommit ? (
                        <span className="font-mono">
                          pin {sk.boundCommit.slice(0, 7)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit / Create Overlay Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "编辑 Rule Overlay" : "新增 Rule Overlay"}
            </DialogTitle>
            <DialogDescription>
              保存后同步写入外置 <code className="font-mono">overlays/RULES_OVERLAY.md</code> 并提交外置 Git。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>规则标题</Label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：禁止在业务仓生成 .env 明文快照"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>优先级 (P{priority})</Label>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={[priority]}
                  onValueChange={(v) => setPriority(v[0] ?? 70)}
                  className="pt-2"
                />
              </div>
              <div className="space-y-1.5">
                <Label>工作树路径作用域 (可选，逗号分隔)</Label>
                <Input
                  value={scopePathsText}
                  onChange={(e) => setScopePathsText(e.target.value)}
                  placeholder="例如：feat/auth, packages/web"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>注入规则内容</Label>
              <Textarea
                rows={4}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="具体写明要求 Agent 遵循的边界、命名约定或禁止事项..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              取消
            </Button>
            <Button
              disabled={busyId === "save" || !title.trim() || !content.trim()}
              onClick={() => void handleSave()}
            >
              {busyId === "save" ? "保存中..." : "保存并提交"}
            </Button>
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
          title="确认删除此 Rule Overlay？"
          description={deleteTarget?.title ?? ""}
          confirmLabel="确认删除"
          pending={busyId === deleteTarget?.id}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
