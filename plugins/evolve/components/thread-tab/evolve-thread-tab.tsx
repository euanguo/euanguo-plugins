import { useEffect, useState } from "react";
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
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveThreadContext } from "../../hooks/use-evolve-data.ts";
import type {
  CodeSymbolHitDto,
  MemoryItemDto,
  WikiPageSummaryDto,
} from "../../lib/schemas/evolve.ts";
import {
  cleanDuplicateMemoryPrefix,
  codegraphStatusLabel,
  copyToClipboard,
  formatRelativeTime,
  formatWorktreeLabel,
  getKindMeta,
  getTierMeta,
  parseCandidateWikiRelations,
} from "../../lib/ui/format.ts";
import { EVOLVE_PANEL_PATH, formatEvolveSubPath } from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { EvolveMarkGlyph } from "../ui/evolve-icon.tsx";
import { ExpandableText } from "../ui/expandable-text.tsx";

type ThreadCompanionTab = "recall" | "triage" | "context";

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

  const [activeTab, setActiveTab] = useState<ThreadCompanionTab>("recall");
  const [recallQuery, setRecallQuery] = useState("");
  const [unifiedHits, setUnifiedHits] = useState<{
    memories: MemoryItemDto[];
    wiki: WikiPageSummaryDto[];
    code: CodeSymbolHitDto[];
  } | null>(null);
  const [searching, setSearching] = useState(false);

  const [quickTarget, setQuickTarget] = useState<"memory" | "overlay">("memory");
  const [quickKind, setQuickKind] = useState("constraint");
  const [quickTopic, setQuickTopic] = useState("");
  const [quickTitle, setQuickTitle] = useState("");
  const [quickNote, setQuickNote] = useState("");
  const [expandedFuzzyMembers, setExpandedFuzzyMembers] = useState<
    Record<string, MemoryItemDto[]>
  >({});
  const [showAllHighlights, setShowAllHighlights] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const snap = ctx.data;
  const budgetChars = snap?.budgetChars ?? 10_000;
  const budgetPct = snap
    ? Math.min(100, Math.round((snap.injectedChars / Math.max(1, budgetChars)) * 100))
    : 0;

  // Debounced unified recall (Memory + Wiki + CodeGraph)
  useEffect(() => {
    const projectKey = snap?.projectKey;
    if (!projectKey) return;
    const trimmed = recallQuery.trim();
    if (!trimmed) {
      setUnifiedHits(null);
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      setSearching(true);
      void rpc
        .call("quickRecallUnified", {
          projectKey,
          worktreeKey: snap.worktreeKey,
          query: trimmed,
          limit: 6,
        })
        .then((res) => setUnifiedHits(res))
        .catch((err) => {
          setStatusNote({
            tone: "error",
            text: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => setSearching(false));
    }, 260);
    return () => clearTimeout(timer);
  }, [recallQuery, rpc, snap?.projectKey, snap?.worktreeKey]);

  const handleOpenWorkbench = (
    section:
      | "overview"
      | "memory"
      | "wiki"
      | "rules"
      | "health"
      | "sessions"
      | "codegraph" = "overview",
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
      const settled = res.autoSettledCount ?? 0;
      setStatusNote({
        tone: "ok",
        text:
          settled > 0
            ? `Closeout 完成：新增 ${res.candidates.length} 条待审，自动沉淀 ${settled} 条记忆`
            : `Closeout 完成：新增 ${res.candidates.length} 条待审候选`,
      });
      if (res.candidates.length > 0) {
        setActiveTab("triage");
      }
      ctx.refresh();
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickRecord = async () => {
    if (!snap?.projectKey || !quickNote.trim()) return;
    setBusyAction("record");
    setStatusNote(null);
    try {
      if (quickTarget === "overlay") {
        await rpc.call("upsertOverlay", {
          projectKey: snap.projectKey,
          title:
            quickTitle.trim() || quickNote.trim().slice(0, 48),
          content: quickNote.trim(),
          enabled: true,
          priority: 80,
        });
        setStatusNote({
          tone: "ok",
          text: "已写入项目 Rule Overlay（下轮立即强注入）",
        });
      } else {
        await rpc.call("addMemory", {
          projectKey: snap.projectKey,
          content: quickNote.trim(),
          type: quickKind,
          priority:
            quickKind === "constraint" || quickKind === "pitfall" ? 9 : 7,
          scene: "thread-tab",
          session: threadId,
          ...(quickTopic.trim() ? { topic: quickTopic.trim() } : {}),
        });
        setStatusNote({
          tone: "ok",
          text: "已写入外置工作记忆（下轮生效）",
        });
      }
      setQuickTopic("");
      setQuickTitle("");
      setQuickNote("");
      ctx.refresh();
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleInlineCandidate = async (
    candidateId: string,
    action: "approve_memory" | "promote_overlay" | "reject",
  ) => {
    if (!snap?.projectKey) return;
    setBusyAction(candidateId);
    setStatusNote(null);
    try {
      await rpc.call("resolveCandidate", {
        projectKey: snap.projectKey,
        candidateId,
        action,
      });
      ctx.refresh();
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDrillFuzzy = async (fuzzyId: string) => {
    if (!snap?.projectKey) return;
    if (expandedFuzzyMembers[fuzzyId]) {
      setExpandedFuzzyMembers((prev) => {
        const next = { ...prev };
        delete next[fuzzyId];
        return next;
      });
      return;
    }
    setBusyAction(`drill:${fuzzyId}`);
    try {
      const res = await rpc.call("searchMemory", {
        projectKey: snap.projectKey,
        query: "",
        withinFuzzyId: fuzzyId,
        limit: 12,
      });
      setExpandedFuzzyMembers((prev) => ({
        ...prev,
        [fuzzyId]: res.results,
      }));
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleMemoryFeedback = async (
    memoryId: string,
    outcome: "helpful" | "ineffective",
  ) => {
    if (!snap?.projectKey) return;
    setBusyAction(`fb:${memoryId}`);
    try {
      const res = await rpc.call("recordMemoryFeedback", {
        projectKey: snap.projectKey,
        id: memoryId,
        outcome,
      });
      setStatusNote({
        tone: "ok",
        text: res.promotion
          ? `反馈已记录，触发层级晋升：${res.promotion.fromTier} → ${res.promotion.toTier}`
          : outcome === "helpful"
            ? "已记录正向使用反馈 (+热度)"
            : "已记录负向反馈 (-降权)",
      });
      ctx.refresh();
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const insertIntoChat = (text: string) => {
    try {
      composer.insert(text, { at: "end", block: true });
      composer.focus();
      setStatusNote({ tone: "ok", text: "已插入当前对话输入框" });
    } catch {
      void copyToClipboard(text).then((ok) => {
        setStatusNote({
          tone: ok ? "ok" : "error",
          text: ok ? "无法直接插入，已复制到剪贴板" : "未能访问当前输入框",
        });
      });
    }
  };

  const pendingList = snap?.pendingCandidateItems ?? [];

  return (
    <div
      className="flex h-full min-h-0 flex-col text-xs"
      data-bb-plugin="evolve"
    >
      {/* Sticky Compact Identity Header */}
      <div className="shrink-0 space-y-2 border-b border-border bg-card/50 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <EvolveMarkGlyph className="size-3.5 shrink-0 text-primary" />
            <span className="truncate text-sm font-semibold text-foreground">
              {snap?.projectName ?? "识别项目中..."}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="size-7 sm:size-6"
              aria-label="刷新上下文快照"
              disabled={ctx.refreshing}
              onClick={ctx.refresh}
            >
              <Icon
                name={ctx.refreshing ? "Loading" : "RotateCcw"}
                className={ctx.refreshing ? "size-3 animate-spin" : "size-3"}
              />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="h-7 px-2 text-[11px] sm:h-6"
              disabled={busyAction !== null || !snap?.projectEnabled}
              onClick={() => void handleCloseoutNow()}
            >
              <Icon
                name={busyAction === "closeout" ? "Loading" : "Pin"}
                className={
                  busyAction === "closeout"
                    ? "mr-1 size-3 animate-spin"
                    : "mr-1 size-3"
                }
              />
              {busyAction === "closeout" ? "提炼中" : "提炼"}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 sm:size-6"
              aria-label="打开完整 Evolve 工作台"
              onClick={() => handleOpenWorkbench("overview")}
            >
              <Icon name="ExternalLink" className="size-3.5" />
            </Button>
          </div>
        </div>

        {snap ? (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-1">
                <Pill variant="outline" size="sm">
                  {snap.topology === "composite-workspace"
                    ? `多仓 · ${snap.federatedMembers.length}仓`
                    : formatWorktreeLabel({
                        alias: snap.worktreeAlias,
                        branch: snap.worktreeBranch,
                        path: snap.worktreePath,
                      }).combined}
                </Pill>
                {snap.codegraphStatus ? (
                  <Pill variant="secondary" size="sm">
                    CG: {codegraphStatusLabel(snap.codegraphStatus)}
                  </Pill>
                ) : null}
              </div>
              <span className="evolve-tabular font-mono">
                {snap.injectedChars}/{budgetChars}
              </span>
            </div>
            <Progress value={budgetPct} className="h-1" />
          </div>
        ) : null}

        {statusNote ? (
          <div
            className={
              statusNote.tone === "error"
                ? "flex items-center justify-between gap-1.5 rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive"
                : "evolve-surface-info flex items-center justify-between gap-1.5 rounded border px-2 py-1 text-[11px] text-foreground"
            }
          >
            <span className="truncate">{statusNote.text}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-4 shrink-0"
              onClick={() => setStatusNote(null)}
              aria-label="关闭状态提示"
            >
              <Icon name="X" className="size-3" />
            </Button>
          </div>
        ) : null}
      </div>

      {/* Main Companion Body */}
      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ className: "h-full overscroll-contain" }}
      >
        <div className="space-y-3 py-3 pl-3 pr-3.5">
          {ctx.loading && !snap ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : snap && !snap.projectEnabled ? (
            <Alert>
              <Icon name="Info" className="size-3.5" />
              <AlertTitle className="text-xs">本项目当前未开启 Evolve</AlertTitle>
              <AlertDescription className="mt-1 space-y-2 text-[11px]">
                <p>已暂停上下文注入、工具暴露与 Closeout 自动捕获。</p>
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={busyAction !== null}
                  onClick={async () => {
                    if (!snap.projectKey) return;
                    setBusyAction("enable");
                    try {
                      await rpc.call("setProjectActivation", {
                        projectKey: snap.projectKey,
                        enabled: true,
                      });
                      ctx.refresh();
                    } catch (err) {
                      setStatusNote({
                        tone: "error",
                        text: err instanceof Error ? err.message : String(err),
                      });
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                >
                  {busyAction === "enable" ? "开启中..." : "在本项目开启 Evolve"}
                </Button>
              </AlertDescription>
            </Alert>
          ) : snap ? (
            <Tabs
              value={activeTab}
              onValueChange={(v) => setActiveTab(v as ThreadCompanionTab)}
              className="space-y-2.5"
            >
              <TabsList className="grid h-auto w-full grid-cols-3 items-stretch">
                <TabsTrigger value="recall" className="py-1 text-[11px] leading-4">
                  检索 & 快记
                </TabsTrigger>
                <TabsTrigger value="triage" className="gap-1 py-1 text-[11px] leading-4">
                  <span>待审</span>
                  {snap.pendingCandidates > 0 ? (
                    <Badge
                      variant="outline"
                      className="evolve-badge-warning evolve-tabular border-0 px-1 py-0 text-[10px]"
                    >
                      {snap.pendingCandidates}
                    </Badge>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger value="context" className="py-1 text-[11px] leading-4">
                  注入透视
                </TabsTrigger>
              </TabsList>

              {/* Tab 1: Unified Recall (Memory + Wiki + CodeGraph) + Fast Capture */}
              <TabsContent value="recall" className="mt-0 space-y-3">
                <div className="space-y-2">
                  <div className="relative">
                    <Input
                      value={recallQuery}
                      onChange={(e) => setRecallQuery(e.target.value)}
                      placeholder="跨源查记忆 / Wiki / 代码符号..."
                      className="h-8 pr-7 text-xs"
                    />
                    {searching ? (
                      <Icon
                        name="Loading"
                        className="absolute right-2 top-2 size-3.5 animate-spin text-muted-foreground"
                      />
                    ) : recallQuery ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="absolute right-1 top-1 size-6 text-muted-foreground"
                        onClick={() => setRecallQuery("")}
                        aria-label="清空搜索"
                      >
                        <Icon name="X" className="size-3" />
                      </Button>
                    ) : null}
                  </div>

                  {unifiedHits ? (
                    <div className="space-y-2">
                      {unifiedHits.wiki.length === 0 &&
                      unifiedHits.memories.length === 0 &&
                      unifiedHits.code.length === 0 ? (
                        <EmptyState
                          icon="Search"
                          message="未命中相关记忆、Wiki 或符号。"
                        />
                      ) : (
                        <>
                          {unifiedHits.wiki.map((w) => (
                            <div
                              key={`w:${w.id}`}
                              className="space-y-1 rounded-md border border-border/80 p-2"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <Badge
                                  variant="outline"
                                  className="evolve-badge-info border-0 px-1 py-0 text-[10px]"
                                >
                                  Wiki · {w.type}
                                </Badge>
                                <div className="flex items-center gap-0.5">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-5 px-1.5 text-[10px]"
                                    onClick={() => handleOpenWorkbench("wiki")}
                                  >
                                    工作台
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-5 px-1.5 text-[10px]"
                                    onClick={() =>
                                      insertIntoChat(
                                        `[Wiki: ${w.title}] ${w.snippet}`,
                                      )
                                    }
                                  >
                                    插入
                                  </Button>
                                </div>
                              </div>
                              <div className="font-medium text-foreground">
                                {w.title}
                              </div>
                              <ExpandableText
                                text={w.snippet}
                                lines={2}
                                className="text-[11px] text-muted-foreground"
                              />
                            </div>
                          ))}

                          {unifiedHits.memories.map((m) => {
                            const tMeta = getTierMeta(m);
                            const drilled = expandedFuzzyMembers[m.id];
                            return (
                              <div
                                key={`m:${m.id}`}
                                className="space-y-1 rounded-md border border-border/80 p-2"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <Badge
                                      variant="outline"
                                      className={`px-1 py-0 text-[10px] ${getKindMeta(m.type).badgeClass}`}
                                    >
                                      {getKindMeta(m.type).shortLabel}
                                    </Badge>
                                    <Badge
                                      variant="outline"
                                      className={`px-1 py-0 text-[10px] ${tMeta.badgeClass}`}
                                    >
                                      {tMeta.shortLabel}
                                      {m.recordKind === "fuzzy"
                                        ? `·${m.fuzzyMemberCount ?? 0}`
                                        : ""}
                                    </Badge>
                                    {m.topic ? (
                                      <span className="font-mono text-[10px] text-muted-foreground">
                                        #{m.topic}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-0.5">
                                    {m.recordKind === "fuzzy" ? (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-5 px-1.5 text-[10px]"
                                        disabled={busyAction === `drill:${m.id}`}
                                        onClick={() => void handleDrillFuzzy(m.id)}
                                      >
                                        {drilled ? "收起" : "钻取"}
                                      </Button>
                                    ) : null}
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-5 px-1 text-[10px]"
                                      disabled={busyAction !== null}
                                      onClick={() =>
                                        void handleMemoryFeedback(m.id, "helpful")
                                      }
                                    >
                                      有用
                                    </Button>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      className="size-5 text-muted-foreground"
                                      aria-label="复制全文"
                                      onClick={() => {
                                        void copyToClipboard(
                                          cleanDuplicateMemoryPrefix(m.content),
                                        ).then((ok) =>
                                          setStatusNote({
                                            tone: ok ? "ok" : "error",
                                            text: ok
                                              ? "已复制完整记忆文本"
                                              : "复制失败",
                                          }),
                                        );
                                      }}
                                    >
                                      <Icon name="Copy" className="size-3" />
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-5 px-1.5 text-[10px]"
                                      onClick={() =>
                                        insertIntoChat(
                                          cleanDuplicateMemoryPrefix(m.content),
                                        )
                                      }
                                    >
                                      插入
                                    </Button>
                                  </div>
                                </div>
                                <ExpandableText
                                  text={cleanDuplicateMemoryPrefix(m.content)}
                                  lines={3}
                                  className="text-[11px] leading-relaxed text-foreground/90"
                                />
                                {drilled?.length ? (
                                  <div className="space-y-1 border-t border-border/60 pt-1">
                                    {drilled.map((child) => (
                                      <div
                                        key={child.id}
                                        className="flex items-start justify-between gap-1 text-[10px] text-muted-foreground"
                                      >
                                        <span className="line-clamp-2 flex-1">
                                          · {cleanDuplicateMemoryPrefix(child.content)}
                                        </span>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          className="h-4 shrink-0 px-1 text-[10px]"
                                          onClick={() =>
                                            insertIntoChat(
                                              cleanDuplicateMemoryPrefix(
                                                child.content,
                                              ),
                                            )
                                          }
                                        >
                                          插入
                                        </Button>
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}

                          {unifiedHits.code.map((c) => (
                            <div
                              key={`c:${c.id}`}
                              className="flex items-center justify-between gap-1.5 rounded-md border border-border/80 p-2"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-mono text-[11px] font-medium text-foreground">
                                  {c.name}
                                </div>
                                <div className="truncate font-mono text-[10px] text-muted-foreground">
                                  {c.filePath}:{c.startLine}
                                </div>
                              </div>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-5 shrink-0 px-1.5 text-[10px]"
                                onClick={() =>
                                  insertIntoChat(
                                    `${c.name} (${c.filePath}:${c.startLine})`,
                                  )
                                }
                              >
                                插入
                              </Button>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  ) : snap.topConstraints.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-muted-foreground">
                        <span>当前高优记忆（点正文展开全文）</span>
                        <span className="evolve-tabular">
                          {snap.topConstraints.length} 条
                        </span>
                      </div>
                      {(showAllHighlights
                        ? snap.topConstraints
                        : snap.topConstraints.slice(0, 4)
                      ).map((hit) => {
                        const hitTierMeta = getTierMeta(hit);
                        return (
                          <div
                            key={hit.id}
                            className="rounded-md border border-border/80 p-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge
                                  variant="outline"
                                  className={`px-1 py-0 text-[10px] ${getKindMeta(hit.type).badgeClass}`}
                                >
                                  {getKindMeta(hit.type).shortLabel}
                                </Badge>
                                <Badge
                                  variant="outline"
                                  className={`px-1 py-0 text-[10px] ${hitTierMeta.badgeClass}`}
                                >
                                  {hitTierMeta.shortLabel}
                                  {hit.recordKind === "fuzzy"
                                    ? `·${hit.fuzzyMemberCount ?? 0}`
                                    : ""}
                                </Badge>
                                {hit.topic ? (
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    #{hit.topic}
                                  </span>
                                ) : null}
                                <span className="evolve-tabular font-mono text-[10px] text-muted-foreground">
                                  P{hit.priority}
                                </span>
                              </div>
                            <div className="flex items-center gap-0.5">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-5 text-muted-foreground"
                                aria-label="复制全文"
                                onClick={() => {
                                  void copyToClipboard(
                                    cleanDuplicateMemoryPrefix(hit.content),
                                  ).then((ok) =>
                                    setStatusNote({
                                      tone: ok ? "ok" : "error",
                                      text: ok ? "已复制完整记忆文本" : "复制失败",
                                    }),
                                  );
                                }}
                              >
                                <Icon name="Copy" className="size-3" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-5 px-1.5 text-[10px]"
                                onClick={() =>
                                  insertIntoChat(
                                    cleanDuplicateMemoryPrefix(hit.content),
                                  )
                                }
                              >
                                插入输入框
                              </Button>
                            </div>
                          </div>
                          <ExpandableText
                            text={cleanDuplicateMemoryPrefix(hit.content)}
                            lines={2}
                            className="mt-1 text-[11px] leading-relaxed text-foreground/90"
                          />
                        </div>
                        );
                      })}
                      {snap.topConstraints.length > 4 ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 w-full text-[11px] text-muted-foreground"
                          onClick={() => setShowAllHighlights((v) => !v)}
                        >
                          {showAllHighlights
                            ? "收起高优记忆"
                            : `查看其余 ${snap.topConstraints.length - 4} 条高优记忆`}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Inline Fast Capture (Memory OR Rule Overlay, Cmd+Enter to Save) */}
                <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-medium text-foreground">随手记一条</span>
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant={quickTarget === "memory" ? "secondary" : "ghost"}
                        className="h-5 px-1.5 text-[10px]"
                        onClick={() => setQuickTarget("memory")}
                      >
                        存记忆
                      </Button>
                      <Button
                        size="sm"
                        variant={quickTarget === "overlay" ? "secondary" : "ghost"}
                        className="h-5 px-1.5 text-[10px]"
                        onClick={() => setQuickTarget("overlay")}
                      >
                        存规则
                      </Button>
                    </div>
                  </div>

                  {quickTarget === "memory" ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      <Select value={quickKind} onValueChange={setQuickKind}>
                        <SelectTrigger className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="evolve">
                          <SelectItem value="constraint">强约束 (constraint)</SelectItem>
                          <SelectItem value="decision">架构决策 (decision)</SelectItem>
                          <SelectItem value="pitfall">踩坑避险 (pitfall)</SelectItem>
                          <SelectItem value="fact">项目事实 (fact)</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        value={quickTopic}
                        onChange={(e) => setQuickTopic(e.target.value)}
                        placeholder="主题 Topic（可选）"
                        className="h-7 text-xs"
                      />
                    </div>
                  ) : (
                    <Input
                      value={quickTitle}
                      onChange={(e) => setQuickTitle(e.target.value)}
                      placeholder="规则标题（可选）..."
                      className="h-7 text-xs"
                    />
                  )}

                  <Textarea
                    rows={2}
                    value={quickNote}
                    onChange={(e) => setQuickNote(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        void handleQuickRecord();
                      }
                    }}
                    placeholder="写下要长期记住的约定或避坑（⌘+Enter 保存）..."
                    className="text-xs"
                  />
                  <Button
                    size="sm"
                    className="h-7 w-full text-xs"
                    disabled={
                      busyAction !== null ||
                      !snap.projectKey ||
                      !quickNote.trim()
                    }
                    onClick={() => void handleQuickRecord()}
                  >
                    {busyAction === "record"
                      ? "保存中..."
                      : quickTarget === "overlay"
                        ? "保存为 Rule Overlay"
                        : "保存到外置记忆"}
                  </Button>
                </div>
              </TabsContent>

              {/* Tab 2: In-Place Pending Candidate Triage (Zero Context Switch!) */}
              <TabsContent value="triage" className="mt-0 space-y-2">
                {pendingList.length === 0 ? (
                  <EmptyState
                    icon="Check"
                    message="当前项目暂无待审候选；点击顶部「提炼」可立即分析本线程对话。"
                  />
                ) : (
                  <>
                    {pendingList.map((cand) => {
                      const kindMeta = getKindMeta(cand.kind);
                      const wikiRelations = parseCandidateWikiRelations(cand.evidence);
                      return (
                        <div
                          key={cand.id}
                          className="space-y-1.5 rounded-md border border-border p-2.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge
                                variant="outline"
                                className={`px-1 py-0 text-[10px] ${kindMeta.badgeClass}`}
                              >
                                {kindMeta.shortLabel}
                              </Badge>
                              {wikiRelations.map((rel) => (
                                <Badge
                                  key={`${rel.relation}:${rel.entryId}`}
                                  variant="outline"
                                  className={
                                    rel.relation === "conflict"
                                      ? "evolve-badge-danger border-0 px-1 py-0 text-[10px]"
                                      : "evolve-badge-warning border-0 px-1 py-0 text-[10px]"
                                  }
                                >
                                  {rel.relation === "conflict" ? "Wiki冲突" : "Wiki重叠"}
                                </Badge>
                              ))}
                            </div>
                            <span className="text-[10px] text-muted-foreground">
                              {formatRelativeTime(cand.createdAt)}
                            </span>
                          </div>
                          <div className="font-medium text-foreground">
                            {cand.title}
                          </div>
                          <ExpandableText
                            text={cand.content}
                            lines={3}
                            className="text-[11px] leading-relaxed text-muted-foreground"
                          />
                          {cand.kind === "deterministic_check" ? (
                            <div className="text-[10px] text-muted-foreground">
                              提示：此类门禁建议落地为代码/Lint/测试，而不只写入提示词。
                            </div>
                          ) : null}
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            <Button
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              disabled={busyAction === cand.id}
                              onClick={() =>
                                void handleInlineCandidate(
                                  cand.id,
                                  "approve_memory",
                                )
                              }
                            >
                              入记忆
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-6 px-2 text-[11px]"
                              disabled={busyAction === cand.id}
                              onClick={() =>
                                void handleInlineCandidate(
                                  cand.id,
                                  "promote_overlay",
                                )
                              }
                            >
                              升规则
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-[11px] text-muted-foreground"
                              disabled={busyAction === cand.id}
                              onClick={() =>
                                void handleInlineCandidate(cand.id, "reject")
                              }
                            >
                              忽略
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                    {snap.pendingCandidates > pendingList.length ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 w-full text-xs"
                        onClick={() => handleOpenWorkbench("memory")}
                      >
                        在工作台批量处理全部 {snap.pendingCandidates} 条
                      </Button>
                    ) : null}
                  </>
                )}
              </TabsContent>

              {/* Tab 3: Live Context Transparency ("What Agent Sees") */}
              <TabsContent value="context" className="mt-0 space-y-3">
                <div className="flex flex-wrap gap-1">
                  <Pill variant="outline" size="sm">
                    {`${snap.activeOverlays.length} 规则`}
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
                  <div className="flex flex-wrap gap-1">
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
                            ? `主(${m.injectedOverlayCount})`
                            : "参考"}
                      </Pill>
                    ))}
                  </div>
                ) : null}

                {snap.worktreePath ? (
                  <TruncateStart className="font-mono text-[10px] text-muted-foreground">
                    {snap.worktreePath}
                  </TruncateStart>
                ) : null}

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      本回合注入给模型的指令
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-5 px-1.5 text-[10px]"
                      onClick={() =>
                        void copyToClipboard(snap.injectedInstructions).then(
                          (ok) => {
                            if (ok) {
                              setStatusNote({
                                tone: "ok",
                                text: "已复制注入指令快照",
                              });
                            }
                          },
                        )
                      }
                    >
                      复制
                    </Button>
                  </div>
                  <div className="evolve-prose-safe max-h-64 overflow-auto rounded-md border border-border bg-muted/35 p-2 text-[11px] leading-relaxed">
                    <Markdown content={snap.injectedInstructions} />
                  </div>
                </div>

                {snap.recentCaptures.length > 0 ? (
                  <div className="space-y-1 border-t border-border pt-2">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      本线程 Closeout 捕获记录
                    </div>
                    {snap.recentCaptures.slice(0, 4).map((cap) => (
                      <div
                        key={cap.id}
                        className="flex items-center justify-between gap-2 rounded border border-border/70 px-2 py-1 text-[11px]"
                      >
                        <span className="truncate">{cap.summary}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {formatRelativeTime(cap.createdAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </TabsContent>
            </Tabs>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
