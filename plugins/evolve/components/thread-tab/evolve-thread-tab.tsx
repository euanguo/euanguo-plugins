import { useState } from "react";
import {
  type ExperimentalThreadTabProps,
  experimental_useTabVisible as useTabVisible,
  Markdown,
  useBbNavigate,
  useComposer,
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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Progress } from "@bb-ui/progress";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveThreadContext } from "../../hooks/use-evolve-data.ts";
import type { MemoryItemDto } from "../../lib/schemas/evolve.ts";
import { EVOLVE_PANEL_PATH, formatEvolveSubPath } from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { EvolveMarkGlyph } from "../ui/evolve-icon.tsx";

export function EvolveThreadTab({
  threadId,
  environment,
}: ExperimentalThreadTabProps) {
  const visible = useTabVisible();
  const rpc = useRpc<EvolveRpcContract>();
  const navigate = useBbNavigate();
  const composer = useComposer();

  const ctx = useEvolveThreadContext({
    threadId,
    environmentId: environment?.id ?? null,
    enabled: visible,
  });

  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [recallQuery, setRecallQuery] = useState("");
  const [recallHits, setRecallHits] = useState<MemoryItemDto[]>([]);
  const [searching, setSearching] = useState(false);

  const [quickKind, setQuickKind] = useState("constraint");
  const [quickNote, setQuickNote] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const snap = ctx.data;
  const budgetPct = snap
    ? Math.min(100, Math.round((snap.injectedChars / 10_000) * 100))
    : 0;

  const handleOpenWorkbench = (
    section: "overview" | "memory" | "wiki" | "rules" | "sessions" | "codegraph" = "overview",
  ) => {
    navigate.toPluginPanel(EVOLVE_PANEL_PATH, {
      subPath: formatEvolveSubPath(snap?.projectKey ?? null, section),
    });
  };

  const handleCloseoutNow = async () => {
    setBusyAction("closeout");
    setStatusNote(null);
    try {
      const res = await rpc.call("triggerCloseout", {
        threadId,
        forceModel: true,
      });
      setStatusNote(
        `已完成 Closeout 提炼：新增 ${res.candidates.length} 个候选条目`,
      );
      ctx.refresh();
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearch = async () => {
    if (!snap?.projectKey || !recallQuery.trim()) return;
    setSearching(true);
    setStatusNote(null);
    try {
      const res = await rpc.call("searchMemory", {
        projectKey: snap.projectKey,
        query: recallQuery.trim(),
        limit: 8,
      });
      setRecallHits(res.results);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleQuickRecord = async () => {
    if (!snap?.projectKey || !quickNote.trim()) return;
    setBusyAction("record");
    setStatusNote(null);
    try {
      await rpc.call("addMemory", {
        projectKey: snap.projectKey,
        content: quickNote.trim(),
        type: quickKind,
        priority: quickKind === "constraint" || quickKind === "pitfall" ? 9 : 7,
        scene: "thread-tab",
        session: threadId,
      });
      setQuickNote("");
      setStatusNote("已写入项目外置 MemoryStore（下轮自动生效）");
      ctx.refresh();
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const insertIntoChat = (text: string) => {
    try {
      composer.insert(text, { at: "end", block: true });
      composer.focus();
      setStatusNote("已插入当前线程输入框");
    } catch {
      setStatusNote("未能访问当前输入框");
    }
  };

  return (
    <ScrollArea className="h-full" data-bb-plugin="evolve">
      <div className="space-y-3 p-3 text-xs">
        {/* Project & Worktree Identity Banner */}
        <Card>
          <CardHeader className="space-y-1 p-3 pb-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <EvolveMarkGlyph className="size-3.5 shrink-0 text-primary" />
                <CardTitle className="truncate text-sm">
                  {snap?.projectName ?? "识别当前项目中..."}
                </CardTitle>
              </div>
              <Badge className="evolve-badge-success border-0 px-1.5 py-0 text-[10px]">
                0 侵入
              </Badge>
            </div>
            {snap ? (
              <CardDescription className="space-y-1 text-[11px]">
                <div className="flex flex-wrap items-center gap-1">
                  <Pill variant="outline" size="sm">
                    {snap.topology === "composite-workspace"
                      ? `多仓 · ${snap.federatedMembers.length} 仓`
                      : snap.worktreeBranch ?? "HEAD"}
                  </Pill>
                  {snap.codegraphStatus ? (
                    <Pill variant="secondary" size="sm">
                      {`CG: ${snap.codegraphStatus}`}
                    </Pill>
                  ) : null}
                  {snap.pendingCandidates > 0 ? (
                    <Badge
                      variant="outline"
                      className="evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                    >
                      {snap.pendingCandidates} 待审
                    </Badge>
                  ) : null}
                </div>
                {snap.worktreePath ? (
                  <TruncateStart className="font-mono text-[10px] opacity-80">
                    {snap.worktreePath}
                  </TruncateStart>
                ) : null}
              </CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5 p-3 pt-0">
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleOpenWorkbench("overview")}
            >
              打开左栏工作台
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busyAction !== null}
              onClick={handleCloseoutNow}
            >
              <Icon name="Pin" className="mr-1 size-3" />
              {busyAction === "closeout" ? "提炼中..." : "立即提炼 Closeout"}
            </Button>
          </CardContent>
        </Card>

        {/* Status Note & Project Disabled Notice */}
        {snap && !snap.projectEnabled ? (
          <Alert>
            <Icon name="Info" className="size-3.5" />
            <AlertTitle className="text-xs">本项目当前未开启 Evolve</AlertTitle>
            <AlertDescription className="mt-1 space-y-2 text-[11px]">
              <p>已跳过上下文注入、工具暴露与 Closeout 自动捕获。</p>
              <Button
                size="sm"
                disabled={busyAction !== null}
                onClick={async () => {
                  if (!snap.projectKey) return;
                  setBusyAction("enable");
                  setStatusNote(null);
                  try {
                    await rpc.call("setProjectActivation", {
                      projectKey: snap.projectKey,
                      enabled: true,
                    });
                    ctx.refresh();
                  } catch (err) {
                    setStatusNote(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusyAction(null);
                  }
                }}
              >
                {busyAction === "enable" ? "开启中..." : "在本项目开启 Evolve"}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {statusNote ? (
          <Alert>
            <Icon name="Info" className="size-3.5" />
            <AlertDescription className="text-[11px]">{statusNote}</AlertDescription>
          </Alert>
        ) : null}

        {ctx.loading && !snap ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : snap ? (
          <>
            {/* Live Context Preview ("What Agent Sees") */}
            <Card>
              <CardHeader className="p-3 pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-xs font-semibold">
                    当前线程上下文注入透视
                  </CardTitle>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {snap.injectedChars} chars
                  </span>
                </div>
                <Progress value={budgetPct} className="h-1.5" />
              </CardHeader>
              <CardContent className="space-y-2 p-3 pt-0">
                <div className="flex flex-wrap gap-1">
                  <Pill variant="outline" size="sm">
                    {`${snap.activeOverlays.length} 规则 Overlay`}
                  </Pill>
                  <Pill variant="outline" size="sm">
                    {`${snap.topConstraints.length} 高优记忆`}
                  </Pill>
                  <Pill variant="outline" size="sm">
                    {`${snap.injectedSkills.length} Skills`}
                  </Pill>
                </div>

                {snap.topology === "composite-workspace" &&
                snap.federatedMembers.length > 0 ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {snap.federatedMembers.map((m) => (
                      <Pill
                        key={m.memberProjectKey}
                        variant={
                          m.effectiveRole === "primary" ? "secondary" : "outline"
                        }
                        size="sm"
                      >
                        {m.dirName} ·{" "}
                        {!m.enabled
                          ? "未启用"
                          : m.effectiveRole === "primary"
                            ? `主 (${m.injectedOverlayCount} 规则)`
                            : "参考"}
                      </Pill>
                    ))}
                  </div>
                ) : null}

                <Collapsible
                  open={instructionsOpen}
                  onOpenChange={setInstructionsOpen}
                >
                  <CollapsibleTrigger asChild>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 w-full justify-between px-2 text-[11px]"
                    >
                      <span>查看实际注入给模型的指令摘要</span>
                      <Icon
                        name={instructionsOpen ? "ChevronDown" : "ChevronRight"}
                        className="size-3"
                      />
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-1">
                    <div className="max-h-56 overflow-auto rounded border border-border bg-muted/40 p-2 text-[11px] leading-relaxed">
                      <Markdown content={snap.injectedInstructions} />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </CardContent>
            </Card>

            {/* Quick Recall & Insert into Composer */}
            <Card>
              <CardHeader className="p-3 pb-2">
                <CardTitle className="text-xs font-semibold">
                  随手检索 & 插入对话
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 p-3 pt-0">
                <div className="flex gap-1.5">
                  <Input
                    value={recallQuery}
                    onChange={(e) => setRecallQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSearch();
                    }}
                    placeholder="检索记忆 / 约束..."
                    className="h-7 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7"
                    disabled={searching || !snap.projectKey || !recallQuery.trim()}
                    onClick={handleSearch}
                  >
                    查
                  </Button>
                </div>

                {(recallHits.length > 0 ? recallHits : snap.topConstraints.slice(0, 4)).length === 0 ? (
                  <EmptyState
                    icon="Layers"
                    message="暂无该项目记忆。"
                  />
                ) : (
                  <div className="space-y-1.5">
                    {(recallHits.length > 0
                      ? recallHits
                      : snap.topConstraints.slice(0, 4)
                    ).map((hit) => (
                      <div
                        key={hit.id}
                        className="rounded border border-border/80 p-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <Badge variant="outline" className="px-1 py-0 text-[10px]">
                            {hit.type}
                          </Badge>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-5 px-1.5 text-[10px]"
                            onClick={() => insertIntoChat(hit.content)}
                          >
                            插入输入框
                          </Button>
                        </div>
                        <p className="mt-1 line-clamp-3 text-foreground/90">
                          {hit.content}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Quick Record */}
            <Card>
              <CardHeader className="p-3 pb-2">
                <CardTitle className="text-xs font-semibold">
                  随手记一条到外置库
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 p-3 pt-0">
                <Select value={quickKind} onValueChange={setQuickKind}>
                  <SelectTrigger className="h-7 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value="constraint">constraint (强约束)</SelectItem>
                    <SelectItem value="decision">decision (决策)</SelectItem>
                    <SelectItem value="pitfall">pitfall (避坑)</SelectItem>
                    <SelectItem value="fact">fact (事实)</SelectItem>
                  </SelectContent>
                </Select>
                <Textarea
                  rows={2}
                  value={quickNote}
                  onChange={(e) => setQuickNote(e.target.value)}
                  placeholder="写下本项目要记住的约束、结论或踩坑..."
                  className="text-xs"
                />
                <Button
                  size="sm"
                  className="w-full"
                  disabled={
                    busyAction !== null || !snap.projectKey || !quickNote.trim()
                  }
                  onClick={handleQuickRecord}
                >
                  记录到外置 MemoryStore
                </Button>
              </CardContent>
            </Card>

            {snap.recentCaptures.length > 0 ? (
              <>
                <Separator />
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    本线程 Closeout 捕获记录
                  </div>
                  {snap.recentCaptures.slice(0, 3).map((cap) => (
                    <div
                      key={cap.id}
                      className="flex items-center justify-between rounded border border-border/70 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate">{cap.summary}</span>
                      {cap.candidateCount > 0 ? (
                        <Badge variant="secondary" className="px-1 py-0 text-[10px]">
                          +{cap.candidateCount}
                        </Badge>
                      ) : null}
                    </div>
                  ))}
                </div>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </ScrollArea>
  );
}
