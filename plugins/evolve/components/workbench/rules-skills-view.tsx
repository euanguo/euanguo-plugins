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
import { ScrollArea } from "@bb-ui/scroll-area";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import type { RuleOverlayDto } from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface RulesSkillsViewProps {
  readonly detail: ProjectDetailData;
  readonly onRefresh: () => void;
}

export function RulesSkillsView({ detail, onRefresh }: RulesSkillsViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project, overlays, skills } = detail;

  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [priority, setPriority] = useState(70);
  const [scopePathsText, setScopePathsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [lastCommit, setLastCommit] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RuleOverlayDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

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
    setSaving(true);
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
      setSaving(false);
    }
  };

  const handleToggle = async (item: RuleOverlayDto, enabled: boolean) => {
    setSaving(true);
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
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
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
      setSaving(false);
    }
  };

  const effectivePreview = useMemo(() => {
    const active = overlays.filter((o) => o.enabled);
    if (active.length === 0) {
      return "（当前未启用 Project Rule Overlays，仅注入默认零侵入边界说明与工作记忆。）";
    }
    return active
      .map(
        (ov) =>
          `- **[P${ov.priority}] ${ov.title}**${ov.scopePaths.length > 0 ? ` (scope: ${ov.scopePaths.join(", ")})` : ""}: ${ov.content}`,
      )
      .join("\n");
  }, [overlays]);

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
        <Card className="lg:col-span-7">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  Project Rule Overlays ({overlays.length})
                </CardTitle>
                <CardDescription className="text-xs">
                  项目规则无侵入叠加上下文；每次变更提交到外置私有 Git 仓{" "}
                  {lastCommit ? (
                    <code className="font-mono text-[11px]">
                      @{lastCommit.slice(0, 7)}
                    </code>
                  ) : null}
                </CardDescription>
              </div>
              <Button size="sm" onClick={openNew}>
                <Icon name="Plus" className="mr-1 size-3.5" />
                新增规则 Overlay
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {overlays.length === 0 ? (
              <EmptyState
                icon="SlidersHorizontal"
                message="暂无规则 Overlay；可新增一条规则，或从记忆候选一键升格。"
              />
            ) : (
              overlays.map((ov) => (
                <div
                  key={ov.id}
                  className="space-y-2 rounded-md border border-border p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Switch
                        checked={ov.enabled}
                        disabled={saving}
                        onCheckedChange={(checked) => void handleToggle(ov, checked)}
                      />
                      <Pill variant="secondary" size="sm">
                        P{ov.priority}
                      </Pill>
                      <span className="truncate text-sm font-medium">
                        {ov.title}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => openEdit(ov)}
                      >
                        编辑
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
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                    {ov.content}
                  </p>
                  {ov.scopePaths.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {ov.scopePaths.map((sp) => (
                        <Pill key={sp} variant="outline" size="sm">
                          {sp}
                        </Pill>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Live Effective Injection Preview */}
        <Card className="lg:col-span-5">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              Effective Injection Preview
            </CardTitle>
            <CardDescription className="text-xs">
              下回合经 <code className="font-mono">bb.agents.configure</code> 实时注入的规则正文
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[320px] rounded-md border border-border bg-muted/40 p-3">
              <div className="prose prose-sm max-w-none text-xs text-foreground dark:prose-invert">
                <Markdown content={effectivePreview} />
              </div>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>

      {/* Bundled Evolve Skills & Git Commit Pinning */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            内置 Evolve Skills & 外置私有 Git 版本钉扎 ({skills.length})
          </CardTitle>
          <CardDescription className="text-xs">
            直接内置上游 <code className="font-mono">self-evolving-workflow/skills</code> 与插件技能，并在外置 <code className="font-mono">evolveRoot</code> 私有 Git 仓维持 commit SHA 钉扎
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* Mobile Skill Cards */}
          <div className="space-y-2 md:hidden">
            {skills.map((sk) => (
              <div
                key={sk.name}
                className="space-y-1.5 rounded-md border border-border p-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-mono font-medium text-foreground">
                    {sk.name}
                  </span>
                  <div className="flex items-center gap-1">
                    <Badge
                      variant={
                        sk.source === "upstream-bundled" ? "secondary" : "outline"
                      }
                    >
                      {sk.source}
                    </Badge>
                    {sk.boundCommit ? (
                      <Pill variant="outline" size="sm">
                        {sk.boundCommit.slice(0, 7)}
                      </Pill>
                    ) : null}
                  </div>
                </div>
                <p className="line-clamp-2 text-[11px] text-muted-foreground">
                  {sk.description}
                </p>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Skill 名称</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead>外置 Git Pin Commit</TableHead>
                  <TableHead>说明</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {skills.map((sk) => (
                  <TableRow key={sk.name}>
                    <TableCell className="whitespace-nowrap font-mono text-xs font-medium">
                      {sk.name}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge
                        variant={
                          sk.source === "upstream-bundled" ? "secondary" : "outline"
                        }
                      >
                        {sk.source}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                      {sk.boundCommit ? sk.boundCommit.slice(0, 10) : "-"}
                    </TableCell>
                    <TableCell className="max-w-md truncate text-xs text-muted-foreground">
                      {sk.description}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "编辑 Project Rule Overlay" : "新增 Project Rule Overlay"}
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
                <Label>优先级 ({priority})</Label>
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
              disabled={saving || !title.trim() || !content.trim()}
              onClick={handleSave}
            >
              保存并提交 Overlay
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
          pending={saving}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
