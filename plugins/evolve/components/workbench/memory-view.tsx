import { useEffect, useMemo, useRef, useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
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
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import { resolveEffectiveMemoryTier } from "../../lib/domain/memory-helpers.ts";
import type {
  CandidateItemDto,
  ContextGatePreviewDto,
  MemoryItemDto,
  MemoryTier,
} from "../../lib/schemas/evolve.ts";
import {
  cleanDuplicateMemoryPrefix,
  copyToClipboard,
  formatRelativeTime,
  getKindMeta,
  getTierMeta,
  parseCandidateWikiRelations,
} from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ExpandableText } from "../ui/expandable-text.tsx";
import type { GovernanceLaunchContext } from "./governance-launch-dialog.tsx";
import { MemoryConsolidateDialog } from "./memory-consolidate-dialog.tsx";
import { MemoryDetailSheet } from "./memory-detail-sheet.tsx";

interface MemoryViewProps {
  readonly detail: ProjectDetailData;
  readonly initialHighlightId?: string | null;
  readonly initialContextGate?: boolean;
  readonly consolidateSignal?: number;
  readonly onNavigateWiki?: (pageId: string) => void;
  readonly onOpenGovernance?: (ctx: GovernanceLaunchContext) => void;
  readonly onRefresh: () => void;
}

const MEMORY_KINDS = [
  "all",
  "constraint",
  "decision",
  "pitfall",
  "preference",
  "fact",
] as const;

type TierFilterValue = "top" | "hot" | "warm" | "fuzzy" | "deep" | "all";

const TIER_TABS: ReadonlyArray<{
  readonly value: TierFilterValue;
  readonly label: string;
}> = [
  { value: "top", label: "顶层活跃" },
  { value: "hot", label: "核心 Hot" },
  { value: "fuzzy", label: "聚簇 Fuzzy" },
  { value: "warm", label: "温层 Warm" },
  { value: "deep", label: "深层 Deep" },
  { value: "all", label: "全部" },
];

export function MemoryView({
  detail,
  initialHighlightId,
  initialContextGate,
  consolidateSignal,
  onNavigateWiki,
  onOpenGovernance,
  onRefresh,
}: MemoryViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const navigate = useBbNavigate();
  const { project, memories, topics, episodicByTier, pendingCandidates, resolvedCandidates } =
    detail;

  // Triage selection & inline editing
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [targetByCandidateId, setTargetByCandidateId] = useState<
    Record<string, string>
  >({});
  const [resolvedHistoryOpen, setResolvedHistoryOpen] = useState(false);
  const [showAllResolved, setShowAllResolved] = useState(false);
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const highlightedMemoryRef = useRef<HTMLDivElement | null>(null);

  // Memory search & quick add
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<TierFilterValue>("top");
  const [topicFilter, setTopicFilter] = useState<string>("all");
  const [expandFuzzy, setExpandFuzzy] = useState(true);
  const [searchMode, setSearchMode] = useState<"merged" | "context-gate">(
    initialContextGate ? "context-gate" : "merged",
  );
  const [contextGateResult, setContextGateResult] =
    useState<ContextGatePreviewDto | null>(null);
  const [withinFuzzyFilter, setWithinFuzzyFilter] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [searchResults, setSearchResults] = useState<MemoryItemDto[] | null>(null);
  const [searchStrategy, setSearchStrategy] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const searchSeqRef = useRef(0);

  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [newContent, setNewContent] = useState("");
  const [newType, setNewType] = useState("constraint");
  const [newPriority, setNewPriority] = useState(8);
  const [newTopic, setNewTopic] = useState("");
  const [newTags, setNewTags] = useState("");

  // Memory editing, detail drawer & consolidation modal
  const [detailMemoryId, setDetailMemoryId] = useState<string | null>(null);
  const [consolidateOpen, setConsolidateOpen] = useState(false);
  const [editingMemory, setEditingMemory] = useState<MemoryItemDto | null>(null);
  const [editMemContent, setEditMemContent] = useState("");
  const [editMemType, setEditMemType] = useState("fact");
  const [editMemPriority, setEditMemPriority] = useState(7);
  const [editMemTier, setEditMemTier] = useState<MemoryTier>("hot");
  const [editMemTopic, setEditMemTopic] = useState("");
  const [editMemTags, setEditMemTags] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<MemoryItemDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  // Keep multi-selection pruned when candidates resolve
  useEffect(() => {
    const valid = new Set(pendingCandidates.map((c) => c.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [pendingCandidates]);

  // Auto-scroll highlighted memory into view when jumping from ⌘K search or HealthView
  useEffect(() => {
    if (!initialHighlightId) return;
    const match = memories.find((m) => m.id === initialHighlightId);
    if (match && resolveEffectiveMemoryTier(match) === "deep") {
      setTierFilter("all");
    }
    const raf = requestAnimationFrame(() => {
      highlightedMemoryRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [initialHighlightId, memories]);

  // Switch into Context Gate preview when requested from Cmd+K
  useEffect(() => {
    if (initialContextGate) {
      setSearchMode("context-gate");
    }
  }, [initialContextGate]);

  // Open Consolidate modal when triggered from Cmd+K
  useEffect(() => {
    if (consolidateSignal && consolidateSignal > 0) {
      setConsolidateOpen(true);
    }
  }, [consolidateSignal]);

  // Debounced live search / Context Gate simulation when typing or drilling into a fuzzy cluster
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed && !withinFuzzyFilter) {
      setSearchResults(null);
      setSearchStrategy(null);
      setContextGateResult(null);
      setSearching(false);
      return;
    }
    const timer = setTimeout(() => {
      const seq = ++searchSeqRef.current;
      setSearching(true);

      if (searchMode === "context-gate" && trimmed) {
        void rpc
          .call("simulateContextGate", {
            projectKey: project.projectKey,
            query: trimmed,
            ...(tierFilter !== "all" ? { tier: tierFilter } : {}),
            ...(topicFilter !== "all" ? { topic: topicFilter } : {}),
            expandFuzzy: !withinFuzzyFilter && expandFuzzy,
          })
          .then((res) => {
            if (seq !== searchSeqRef.current) return;
            setContextGateResult(res);
            setSearchResults(null);
            setSearchStrategy("Context Gate 模拟");
          })
          .catch((err) => {
            if (seq !== searchSeqRef.current) return;
            setFeedback({
              tone: "error",
              text: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            if (seq === searchSeqRef.current) setSearching(false);
          });
        return;
      }

      setContextGateResult(null);
      void rpc
        .call("searchMemory", {
          projectKey: project.projectKey,
          query: trimmed,
          limit: 60,
          ...(kindFilter !== "all" ? { type: kindFilter } : {}),
          ...(topicFilter !== "all" ? { topic: topicFilter } : {}),
          ...(withinFuzzyFilter
            ? { withinFuzzyId: withinFuzzyFilter.id, tier: "all" as const }
            : { tier: tierFilter }),
          expandFuzzy: !withinFuzzyFilter && expandFuzzy,
        })
        .then((res) => {
          if (seq !== searchSeqRef.current) return;
          setSearchResults(res.results);
          setSearchStrategy(res.strategy);
        })
        .catch((err) => {
          if (seq !== searchSeqRef.current) return;
          setFeedback({
            tone: "error",
            text: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          if (seq === searchSeqRef.current) setSearching(false);
        });
    }, 240);
    return () => clearTimeout(timer);
  }, [
    expandFuzzy,
    kindFilter,
    project.projectKey,
    query,
    rpc,
    searchMode,
    tierFilter,
    topicFilter,
    withinFuzzyFilter,
  ]);

  const promotionTargets = useMemo(
    () =>
      project.topology === "composite-workspace"
        ? [
            {
              projectKey: project.projectKey,
              label: `工作区 (${project.displayName})`,
            },
            ...project.members
              .filter((m) => m.effectiveRole !== "muted" && m.enabled)
              .map((m) => ({
                projectKey: m.memberProjectKey,
                label: `回流 [${m.dirName}]`,
              })),
          ]
        : [],
    [project.displayName, project.members, project.projectKey, project.topology],
  );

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

  const countByTier = useMemo(() => {
    if (episodicByTier) {
      return {
        top: episodicByTier.hot + episodicByTier.fuzzy + episodicByTier.warm,
        hot: episodicByTier.hot,
        warm: episodicByTier.warm,
        fuzzy: episodicByTier.fuzzy,
        deep: episodicByTier.deep,
        all: episodicByTier.total,
      };
    }
    let hot = 0;
    let warm = 0;
    let fuzzy = 0;
    let deep = 0;
    for (const m of memories) {
      const t = resolveEffectiveMemoryTier(m);
      if (t === "hot") hot += 1;
      else if (t === "warm") warm += 1;
      else if (t === "fuzzy") fuzzy += 1;
      else deep += 1;
    }
    return {
      top: hot + fuzzy + warm,
      hot,
      warm,
      fuzzy,
      deep,
      all: memories.length,
    };
  }, [episodicByTier, memories]);

  const countByKind = useMemo(() => {
    const counts: Record<string, number> = { all: memories.length };
    for (const m of memories) {
      counts[m.type] = (counts[m.type] ?? 0) + 1;
    }
    return counts;
  }, [memories]);

  const shownMemories = useMemo(() => {
    if (searchResults !== null) return searchResults;
    return memories.filter((m) => {
      if (kindFilter !== "all" && m.type !== kindFilter) return false;
      const tier = resolveEffectiveMemoryTier(m);
      if (tierFilter === "top" && tier === "deep") return false;
      if (tierFilter !== "top" && tierFilter !== "all" && tier !== tierFilter) {
        return false;
      }
      if (
        topicFilter !== "all" &&
        (m.topic ?? "").trim().toLowerCase() !== topicFilter.toLowerCase()
      ) {
        return false;
      }
      return true;
    });
  }, [kindFilter, memories, searchResults, tierFilter, topicFilter]);

  const totalPendingCount = Math.max(
    project.pendingCandidateCount,
    pendingCandidates.length,
  );

  const allPendingSelected =
    pendingCandidates.length > 0 &&
    selectedIds.length === pendingCandidates.length;

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? pendingCandidates.map((c) => c.id) : []);
  };

  const toggleSelectOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id),
    );
  };

  const startInlineEdit = (cand: CandidateItemDto) => {
    setInlineEditId(cand.id);
    setEditTitle(cand.title);
    setEditContent(cand.content);
  };

  const handleResolveCandidate = async (
    candidateId: string,
    action: "approve_memory" | "promote_overlay" | "promote_wiki" | "reject",
    overrideTitle?: string,
    overrideContent?: string,
    targetProjectKey?: string,
  ) => {
    setBusyId(candidateId);
    setFeedback(null);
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
      if (inlineEditId === candidateId) setInlineEditId(null);
      setSelectedIds((prev) => prev.filter((id) => id !== candidateId));
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleBatchResolve = async (
    action: "approve_memory" | "promote_overlay" | "reject",
  ) => {
    if (selectedIds.length === 0) return;
    setBusyId(`batch:${action}`);
    setFeedback(null);
    try {
      const res = await rpc.call("batchResolveCandidates", {
        projectKey: project.projectKey,
        candidateIds: selectedIds,
        action,
      });
      setSelectedIds([]);
      setFeedback({
        tone: "ok",
        text: `已批量处理 ${res.resolvedCount} 条候选${res.failedIds.length > 0 ? `（${res.failedIds.length} 条跳过）` : ""}`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDedupePending = async (
    mode: "dedupe" | "expire_stale" = "dedupe",
  ) => {
    setBusyId(mode === "expire_stale" ? "expire-pending" : "dedupe-pending");
    setFeedback(null);
    try {
      const res = await rpc.call("cleanupPendingBacklog", {
        projectKey: project.projectKey,
        mode,
      });
      setSelectedIds([]);
      setFeedback({
        tone: "ok",
        text:
          res.rejectedCount > 0
            ? `${mode === "expire_stale" ? "过期收口" : "智能去重"}完成：清理 ${res.rejectedCount} 条（重复 ${res.duplicateCount} / 噪声 ${res.idleNoiseCount} / 过期 ${res.staleExpiredCount}，保留 ${res.keptCount} 条）`
            : "当前待审队列无重复、噪声或超期候选。",
      });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleClearAllPending = async () => {
    setBusyId("clear-pending");
    setFeedback(null);
    try {
      const res = await rpc.call("clearPendingCandidates", {
        projectKey: project.projectKey,
      });
      setClearAllOpen(false);
      setSelectedIds([]);
      setFeedback({ tone: "ok", text: `已忽略 ${res.clearedCount} 条待审候选` });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateMemory = async () => {
    if (!newContent.trim()) return;
    setBusyId("create");
    setFeedback(null);
    try {
      const tags = newTags
        .split(/[,，]/u)
        .map((t) => t.trim())
        .filter(Boolean);
      await rpc.call("addMemory", {
        projectKey: project.projectKey,
        content: newContent.trim(),
        type: newType,
        priority: newPriority,
        scene: "workbench-manual",
        ...(newTopic.trim() ? { topic: newTopic.trim() } : {}),
        ...(tags.length > 0 ? { tags } : {}),
      });
      setNewContent("");
      setNewTopic("");
      setNewTags("");
      setQuickAddOpen(false);
      setSearchResults(null);
      setFeedback({ tone: "ok", text: "已写入外置工作记忆，下一回合自动注入" });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const openEditMemory = (mem: MemoryItemDto) => {
    setEditingMemory(mem);
    setEditMemContent(mem.content);
    setEditMemType(mem.type);
    setEditMemPriority(mem.priority);
    setEditMemTier(resolveEffectiveMemoryTier(mem));
    setEditMemTopic(mem.topic ?? "");
    setEditMemTags((mem.tags ?? []).join(", "));
  };

  const handleSaveMemoryEdit = async () => {
    if (!editingMemory || !editMemContent.trim()) return;
    setBusyId(editingMemory.id);
    setFeedback(null);
    try {
      const tags = editMemTags
        .split(/[,，]/u)
        .map((t) => t.trim())
        .filter(Boolean);
      await rpc.call("updateMemory", {
        projectKey: project.projectKey,
        id: editingMemory.id,
        content: editMemContent.trim(),
        type: editMemType,
        priority: editMemPriority,
        topic: editMemTopic.trim(),
        tags,
        ...(editingMemory.recordKind !== "fuzzy" ? { tier: editMemTier } : {}),
      });
      setEditingMemory(null);
      setFeedback({ tone: "ok", text: "已更新工作记忆" });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePromoteMemory = async (
    mem: MemoryItemDto,
    target: "overlay" | "wiki",
  ) => {
    setBusyId(mem.id);
    setFeedback(null);
    try {
      const res = await rpc.call("promoteMemory", {
        projectKey: project.projectKey,
        id: mem.id,
        target,
      });
      setFeedback({ tone: "ok", text: res.detail });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleArchiveMemory = async (mem: MemoryItemDto) => {
    setBusyId(mem.id);
    setFeedback(null);
    try {
      await rpc.call("updateMemoryStatus", {
        projectKey: project.projectKey,
        id: mem.id,
        status: "archived",
      });
      setSearchResults((prev) =>
        prev ? prev.filter((item) => item.id !== mem.id) : null,
      );
      setFeedback({ tone: "ok", text: "已归档该条记忆（不再注入对话上下文）" });
      onRefresh();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteMemory = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setFeedback(null);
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
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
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

      {/* Section 1: Pending Candidate Triage Queue (with Multi-Select Batch & Inline Edit) */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {pendingCandidates.length > 0 ? (
                <Checkbox
                  checked={allPendingSelected}
                  onCheckedChange={(v) => toggleSelectAll(Boolean(v))}
                  aria-label="全选待审候选"
                />
              ) : null}
              <CardTitle className="text-sm font-semibold">
                待审候选队列
                <span className="evolve-tabular ml-1.5 text-xs font-normal text-muted-foreground">
                  ({totalPendingCount}
                  {totalPendingCount > pendingCandidates.length
                    ? ` · 当前显示最新 ${pendingCandidates.length} 条`
                    : ""}
                  )
                </span>
              </CardTitle>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selectedIds.length > 0 ? (
                <>
                  <Button
                    size="sm"
                    className="h-7 text-xs"
                    disabled={busyId !== null}
                    onClick={() => void handleBatchResolve("approve_memory")}
                  >
                    批量入记忆 ({selectedIds.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 text-xs"
                    disabled={busyId !== null}
                    onClick={() => void handleBatchResolve("promote_overlay")}
                  >
                    批量升格规则
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={busyId !== null}
                    onClick={() => void handleBatchResolve("reject")}
                  >
                    批量忽略
                  </Button>
                </>
              ) : pendingCandidates.length >= 1 ? (
                <>
                  {pendingCandidates.length >= 2 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={busyId !== null}
                      onClick={() => void handleDedupePending("dedupe")}
                    >
                      {busyId === "dedupe-pending" ? "去重中..." : "智能去重"}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={busyId !== null}
                    onClick={() => void handleDedupePending("expire_stale")}
                  >
                    {busyId === "expire-pending" ? "清理中..." : "清理过期"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-muted-foreground"
                    disabled={busyId !== null}
                    onClick={() => setClearAllOpen(true)}
                  >
                    全部忽略
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-2">
          {pendingCandidates.length === 0 ? (
            <EmptyState icon="Check" message="待审队列已清空。" />
          ) : (
            pendingCandidates.map((cand) => {
              const kindMeta = getKindMeta(cand.kind);
              const isSelected = selectedIds.includes(cand.id);
              const isEditing = inlineEditId === cand.id;
              return (
                <div
                  key={cand.id}
                  className={
                    isSelected
                      ? "space-y-2 rounded-md border border-primary/50 bg-accent/25 p-3 transition-colors"
                      : "space-y-2 rounded-md border border-border p-3 transition-colors"
                  }
                >
                  {isEditing ? (
                    <div className="space-y-2.5">
                      <Input
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        placeholder="候选标题..."
                        className="h-8 text-xs font-medium"
                      />
                      <Textarea
                        rows={3}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            void handleResolveCandidate(
                              cand.id,
                              "approve_memory",
                              editTitle,
                              editContent,
                              resolveDefaultTargetKey(cand),
                            );
                          }
                        }}
                        className="text-xs"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {promotionTargets.length > 1 ? (
                          <Select
                            value={resolveDefaultTargetKey(cand)}
                            onValueChange={(val) =>
                              setTargetByCandidateId((prev) => ({
                                ...prev,
                                [cand.id]: val,
                              }))
                            }
                          >
                            <SelectTrigger className="h-7 w-48 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent data-bb-plugin="evolve">
                              {promotionTargets.map((t) => (
                                <SelectItem
                                  key={t.projectKey}
                                  value={t.projectKey}
                                  className="text-xs"
                                >
                                  {t.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            ⌘+Enter 快速批准入记忆
                          </span>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => setInlineEditId(null)}
                          >
                            取消
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
                                cand.id,
                                "promote_wiki",
                                editTitle,
                                editContent,
                                resolveDefaultTargetKey(cand),
                              )
                            }
                          >
                            沉淀 Wiki
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
                                cand.id,
                                "promote_overlay",
                                editTitle,
                                editContent,
                                resolveDefaultTargetKey(cand),
                              )
                            }
                          >
                            升格规则
                          </Button>
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
                                cand.id,
                                "approve_memory",
                                editTitle,
                                editContent,
                                resolveDefaultTargetKey(cand),
                              )
                            }
                          >
                            批准入记忆
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-2.5">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={(v) =>
                              toggleSelectOne(cand.id, Boolean(v))
                            }
                            aria-label={`选择候选 ${cand.title}`}
                            className="mt-0.5 shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={`px-1.5 py-0 text-[10px] ${kindMeta.badgeClass}`}
                              >
                                {kindMeta.shortLabel}
                              </Badge>
                              {parseCandidateWikiRelations(cand.evidence).map((rel) => (
                                <Badge
                                  key={`${rel.relation}:${rel.entryId}`}
                                  variant="outline"
                                  className={
                                    rel.relation === "conflict"
                                      ? "evolve-badge-danger border-0 px-1.5 py-0 text-[10px]"
                                      : "evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                                  }
                                >
                                  {rel.relation === "conflict"
                                    ? "Wiki 冲突"
                                    : rel.relation === "overlap"
                                      ? "Wiki 重叠"
                                      : "已有 Wiki"}
                                  : {rel.entryId}
                                </Badge>
                              ))}
                              <span className="break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                                {cand.title}
                              </span>
                              <span className="text-[10px] text-muted-foreground">
                                {formatRelativeTime(cand.createdAt)}
                              </span>
                            </div>
                            <ExpandableText
                              text={cand.content}
                              lines={4}
                              className="text-xs leading-relaxed text-muted-foreground"
                            />
                            {cand.kind === "deterministic_check" ? (
                              <div className="text-[11px] text-muted-foreground">
                                上游路由建议：此类确定性门禁应优先落地为代码 / Lint / 测试 / Hook，而非仅写入提示词规则。
                              </div>
                            ) : cand.kind === "workflow_issue" ? (
                              <div className="text-[11px] text-muted-foreground">
                                上游路由建议：此类流程缺口适合交由 <code className="font-mono">/workflow-evolve</code> 迭代对应 Skill。
                              </div>
                            ) : null}
                            {cand.evidence ? (
                              <div className="line-clamp-2 break-all font-mono text-[10px] text-muted-foreground/80">
                                依据: {cand.evidence}
                              </div>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center justify-end gap-1 sm:justify-start">
                          {cand.threadId ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-1.5 text-[11px] text-muted-foreground"
                              onClick={() => {
                                if (cand.threadId) {
                                  navigate.toThread(cand.threadId, { split: true });
                                }
                              }}
                            >
                              <Icon name="ExternalLink" className="mr-1 size-3" />
                              原线程
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            onClick={() => startInlineEdit(cand)}
                          >
                            <Icon name="Edit" className="mr-1 size-3" />
                            编辑
                          </Button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pl-0 pt-0.5 sm:pl-6">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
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
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
                                cand.id,
                                "promote_overlay",
                                undefined,
                                undefined,
                                resolveDefaultTargetKey(cand),
                              )
                            }
                          >
                            升格规则
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(
                                cand.id,
                                "promote_wiki",
                                undefined,
                                undefined,
                                resolveDefaultTargetKey(cand),
                              )
                            }
                          >
                            沉淀 Wiki
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs text-muted-foreground"
                            disabled={busyId === cand.id}
                            onClick={() =>
                              void handleResolveCandidate(cand.id, "reject")
                            }
                          >
                            忽略
                          </Button>
                        </div>

                        {promotionTargets.length > 1 ? (
                          <Select
                            value={resolveDefaultTargetKey(cand)}
                            onValueChange={(val) =>
                              setTargetByCandidateId((prev) => ({
                                ...prev,
                                [cand.id]: val,
                              }))
                            }
                          >
                            <SelectTrigger className="h-7 w-full text-[11px] sm:w-44">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent data-bb-plugin="evolve">
                              {promotionTargets.map((t) => (
                                <SelectItem
                                  key={t.projectKey}
                                  value={t.projectKey}
                                  className="text-xs"
                                >
                                  {t.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}

          {/* Collapsible Resolved History Audit */}
          {resolvedCandidates.length > 0 ? (
            <Collapsible
              open={resolvedHistoryOpen}
              onOpenChange={setResolvedHistoryOpen}
              className="pt-1"
            >
              <CollapsibleTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-full justify-between px-2 text-xs text-muted-foreground"
                >
                  <span>已处理历史 ({resolvedCandidates.length})</span>
                  <Icon
                    name={resolvedHistoryOpen ? "ChevronDown" : "ChevronRight"}
                    className="size-3.5"
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-1.5 space-y-1">
                {(showAllResolved
                  ? resolvedCandidates
                  : resolvedCandidates.slice(0, 12)
                ).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground"
                  >
                    <span className="truncate" title={item.content}>
                      {item.title}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                        {item.status === "approved_memory"
                          ? "已入记忆"
                          : item.status === "promoted_overlay"
                            ? "已升格规则"
                            : item.status === "promoted_wiki"
                              ? "已入 Wiki"
                              : "已忽略"}
                      </Badge>
                      <span className="text-[10px]">
                        {formatRelativeTime(item.resolvedAt ?? item.createdAt)}
                      </span>
                    </div>
                  </div>
                ))}
                {resolvedCandidates.length > 12 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 w-full text-[11px] text-muted-foreground"
                    onClick={() => setShowAllResolved((v) => !v)}
                  >
                    {showAllResolved
                      ? "收起部分历史"
                      : `展开全部 ${resolvedCandidates.length} 条已处理历史`}
                  </Button>
                ) : null}
              </CollapsibleContent>
            </Collapsible>
          ) : null}
        </CardContent>
      </Card>

      {/* Section 2: Working Memory Explorer (Live Debounced Search + Inline Quick Add + Edit/Promote/Archive) */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="space-y-2.5 pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-semibold">
                工作记忆 ({shownMemories.length})
              </CardTitle>
              {searchStrategy ? (
                <Pill variant="outline" size="sm">
                  {searchStrategy}
                </Pill>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {onOpenGovernance ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() =>
                    onOpenGovernance({
                      scopes: ["pending", "consolidate"],
                      title: `记忆治理与分诊 · ${project.displayName}`,
                    })
                  }
                >
                  <Icon name="Play" className="mr-1 size-3.5" />
                  AI 协同治理
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => setConsolidateOpen(true)}
              >
                <Icon name="Layers" className="mr-1 size-3.5" />
                整理与聚类
              </Button>
              <Button
                size="sm"
                variant={quickAddOpen ? "secondary" : "default"}
                className="h-7 text-xs"
                onClick={() => setQuickAddOpen((v) => !v)}
              >
                <Icon
                  name={quickAddOpen ? "X" : "Plus"}
                  className="mr-1 size-3.5"
                />
                {quickAddOpen ? "收起录入" : "快速记一条"}
              </Button>
            </div>
          </div>

          {/* Tier Filter Strip */}
          <div className="flex flex-wrap items-center gap-1">
            {TIER_TABS.map((tab) => {
              const active = !withinFuzzyFilter && tierFilter === tab.value;
              const cnt = countByTier[tab.value];
              return (
                <Button
                  key={tab.value}
                  size="sm"
                  variant={active ? "default" : "outline"}
                  onClick={() => {
                    setWithinFuzzyFilter(null);
                    setTierFilter(tab.value);
                  }}
                  className="h-7 px-2 text-xs font-normal"
                >
                  {tab.label}
                  <span className="evolve-tabular ml-1 text-[10px] opacity-80">
                    {cnt}
                  </span>
                </Button>
              );
            })}
          </div>

          {/* Dynamic Topic Cluster Chips */}
          {topics.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-0.5 text-[11px] text-muted-foreground">
                主题:
              </span>
              <Button
                size="sm"
                variant={topicFilter === "all" ? "default" : "outline"}
                className="h-6 px-2 text-[11px]"
                onClick={() => setTopicFilter("all")}
              >
                全部主题
              </Button>
              {topics.map((t) => {
                const active =
                  topicFilter.toLowerCase() === t.topic.toLowerCase();
                return (
                  <Button
                    key={t.topic}
                    size="sm"
                    variant={active ? "default" : "outline"}
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      setTopicFilter((prev) =>
                        prev.toLowerCase() === t.topic.toLowerCase()
                          ? "all"
                          : t.topic,
                      )
                    }
                  >
                    #{t.topic}
                    <span className="evolve-tabular ml-1 text-[10px] opacity-80">
                      {t.total}
                    </span>
                  </Button>
                );
              })}
            </div>
          ) : null}

          {withinFuzzyFilter ? (
            <div className="evolve-surface-info flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
              <span>
                正在钻取聚簇成员：
                <strong className="ml-1">{withinFuzzyFilter.label}</strong>
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => setWithinFuzzyFilter(null)}
              >
                <Icon name="X" className="mr-1 size-3" />
                退出钻取
              </Button>
            </div>
          ) : null}

          {/* Inline Quick Add Bar (Zero-Modal Fast Capture) */}
          {quickAddOpen ? (
            <div className="space-y-2 rounded-md border border-border bg-muted/25 p-3">
              <Textarea
                rows={2}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    void handleCreateMemory();
                  }
                }}
                placeholder="输入本项目长期约束、架构结论或踩坑经验（⌘+Enter 直接保存）..."
                className="text-xs"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={newType} onValueChange={setNewType}>
                    <SelectTrigger className="h-7 w-36 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="evolve">
                      <SelectItem value="constraint">强约束 (constraint)</SelectItem>
                      <SelectItem value="decision">架构决策 (decision)</SelectItem>
                      <SelectItem value="pitfall">踩坑避险 (pitfall)</SelectItem>
                      <SelectItem value="preference">工程偏好 (preference)</SelectItem>
                      <SelectItem value="fact">项目事实 (fact)</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="evolve-tabular">P{newPriority}</span>
                    <div className="w-24">
                      <Slider
                        min={1}
                        max={10}
                        step={1}
                        value={[newPriority]}
                        onValueChange={(v) => setNewPriority(v[0] ?? 8)}
                      />
                    </div>
                  </div>
                  <Input
                    value={newTopic}
                    onChange={(e) => setNewTopic(e.target.value)}
                    placeholder="Topic 主题（留空自动归类）"
                    className="h-7 w-40 text-xs"
                  />
                  <Input
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    placeholder="标签（逗号分隔）"
                    className="h-7 w-40 text-xs"
                  />
                </div>
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={busyId === "create" || !newContent.trim()}
                  onClick={() => void handleCreateMemory()}
                >
                  {busyId === "create" ? "保存中..." : "保存到外置库"}
                </Button>
              </div>
            </div>
          ) : null}

          {/* Live Search + Kind Filter Chips */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative flex-1 sm:max-w-md">
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="实时检索工作记忆（支持中文分词）..."
                className="h-8 pr-7 text-xs"
              />
              {searching ? (
                <Icon
                  name="Loading"
                  className="absolute right-2 top-2 size-4 animate-spin text-muted-foreground"
                />
              ) : query ? (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setQuery("")}
                  aria-label="清空检索"
                  className="absolute right-1 top-1 size-6 text-muted-foreground"
                >
                  <Icon name="X" className="size-3" />
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {MEMORY_KINDS.map((k) => {
                const active = kindFilter === k;
                const count = countByKind[k] ?? 0;
                const label = k === "all" ? "全部" : getKindMeta(k).shortLabel;
                return (
                  <Button
                    key={k}
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    onClick={() => setKindFilter(k)}
                    className="h-7 px-2 text-xs font-normal"
                  >
                    {label}
                    {count > 0 ? (
                      <span className="evolve-tabular ml-1 text-[10px] text-muted-foreground">
                        {count}
                      </span>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Explicit Fuzzy Expansion Switch & Context Gate Simulation Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <Switch
                  id="evolve-mem-expand-fuzzy"
                  checked={expandFuzzy}
                  onCheckedChange={setExpandFuzzy}
                />
                <Label
                  htmlFor="evolve-mem-expand-fuzzy"
                  className="cursor-pointer text-[11px] font-normal text-muted-foreground"
                >
                  展开 Fuzzy 成员
                </Label>
              </div>
              <span className="text-muted-foreground/60">|</span>
              <span className="text-muted-foreground">检索模式:</span>
              <div className="flex items-center rounded-md border border-border p-0.5">
                <Button
                  size="sm"
                  variant={searchMode === "merged" ? "secondary" : "ghost"}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setSearchMode("merged")}
                >
                  合并排序
                </Button>
                <Button
                  size="sm"
                  variant={searchMode === "context-gate" ? "secondary" : "ghost"}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setSearchMode("context-gate")}
                >
                  Context Gate 模拟
                </Button>
              </div>
            </div>
            {searchMode === "context-gate" ? (
              <span className="text-muted-foreground">
                输入关键词模拟单回合 Constraints + Wiki 参考 + Episodic 分层注入结果
              </span>
            ) : null}
          </div>
        </CardHeader>

        <CardContent className="space-y-2">
          {searchMode === "context-gate" ? (
            !query.trim() ? (
              <EmptyState
                icon="Search"
                message="在上方检索框输入问题或概念，模拟 Agent Context Gate 三级上下文注入分组视图。"
              />
            ) : searching && !contextGateResult ? (
              <div className="py-6 text-center text-xs text-muted-foreground">
                正在模拟 Context Gate 分层检索...
              </div>
            ) : contextGateResult ? (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/20 px-3 py-2">
                  <span className="font-medium">
                    模拟注入命中 ({contextGateResult.totalHits} 条) · 查询：
                    <code className="ml-1 font-mono">{contextGateResult.query}</code>
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    约束 {contextGateResult.constraints.length} · Wiki{" "}
                    {contextGateResult.references.length} · 情景{" "}
                    {contextGateResult.episodic.length}
                  </span>
                </div>

                {/* Group 1: Constraints */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-foreground">
                    1. 置顶强约束 Constraints ({contextGateResult.constraints.length})
                  </div>
                  {contextGateResult.constraints.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground">
                      暂无匹配强约束。
                    </div>
                  ) : (
                    contextGateResult.constraints.map((m) => (
                      <div
                        key={`cg-c:${m.id}`}
                        className="flex items-start justify-between gap-2 rounded border border-border/80 p-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="outline" className="evolve-badge-danger border-0 px-1 py-0 text-[10px]">
                              P{m.priority}
                            </Badge>
                            {m.topic ? <Pill variant="outline" size="sm">#{m.topic}</Pill> : null}
                          </div>
                          <div className="text-foreground/90">
                            {cleanDuplicateMemoryPrefix(m.content)}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 shrink-0 px-2 text-[10px]"
                          onClick={() => setDetailMemoryId(m.id)}
                        >
                          详情
                        </Button>
                      </div>
                    ))
                  )}
                </div>

                {/* Group 2: Wiki References */}
                <div className="space-y-1.5 border-t border-border/60 pt-2">
                  <div className="text-[11px] font-semibold text-foreground">
                    2. 外置 Wiki 参考与规范 ({contextGateResult.references.length})
                  </div>
                  {contextGateResult.references.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground">
                      未命中相关 Wiki 条目。
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {contextGateResult.references.map((w) => (
                        <div
                          key={`cg-w:${w.id}`}
                          className="flex items-start justify-between gap-2 rounded border border-border/80 p-2"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-foreground">
                                {w.title}
                              </span>
                              <Pill variant="outline" size="sm">
                                {w.type}
                              </Pill>
                            </div>
                            <div className="line-clamp-2 text-[11px] text-muted-foreground">
                              {w.snippet}
                            </div>
                          </div>
                          {onNavigateWiki ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 shrink-0 px-2 text-[10px]"
                              onClick={() => onNavigateWiki(w.id)}
                            >
                              查看 Wiki
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Group 3: Episodic Hits */}
                <div className="space-y-1.5 border-t border-border/60 pt-2">
                  <div className="text-[11px] font-semibold text-foreground">
                    3. 情景工作记忆命中 Episodic ({contextGateResult.episodic.length})
                  </div>
                  {contextGateResult.episodic.length === 0 ? (
                    <div className="text-[11px] text-muted-foreground">
                      未命中额外情景工作记忆。
                    </div>
                  ) : (
                    contextGateResult.episodic.map((m) => (
                      <div
                        key={`cg-e:${m.id}`}
                        className="flex items-start justify-between gap-2 rounded border border-border/80 p-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant="outline" className={`px-1 py-0 text-[10px] ${getTierMeta(m).badgeClass}`}>
                              {getTierMeta(m).shortLabel}
                            </Badge>
                            {typeof m.score === "number" ? (
                              <span className="evolve-text-info evolve-tabular font-mono text-[10px]">
                                匹配 {m.score.toFixed(2)}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-foreground/90">
                            {cleanDuplicateMemoryPrefix(m.content)}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 shrink-0 px-2 text-[10px]"
                          onClick={() => setDetailMemoryId(m.id)}
                        >
                          详情
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : null
          ) : shownMemories.length === 0 ? (
            <EmptyState
              icon="Layers"
              message={
                query.trim()
                  ? `未找到匹配「${query.trim()}」的工作记忆。`
                  : "暂无工作记忆记录。"
              }
            />
          ) : (
            shownMemories.map((mem) => {
              const kindMeta = getKindMeta(mem.type);
              const tierMeta = getTierMeta(mem);
              const isHighlighted = initialHighlightId === mem.id;
              return (
                <div
                  key={mem.id}
                  ref={isHighlighted ? highlightedMemoryRef : undefined}
                  className={
                    isHighlighted
                      ? "evolve-surface-info group flex items-start justify-between gap-3 rounded-md border p-3 text-xs"
                      : "group flex items-start justify-between gap-3 rounded-md border border-border/80 p-3 text-xs transition-colors hover:border-border"
                  }
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={`px-1.5 py-0 text-[10px] ${kindMeta.badgeClass}`}
                      >
                        {kindMeta.shortLabel}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={`px-1.5 py-0 text-[10px] ${tierMeta.badgeClass}`}
                        title={tierMeta.hint}
                      >
                        {tierMeta.shortLabel}
                        {mem.recordKind === "fuzzy"
                          ? ` · ${mem.fuzzyMemberCount ?? 0}成员`
                          : ""}
                      </Badge>
                      <Pill variant="secondary" size="sm">
                        P{mem.priority}
                      </Pill>
                      {mem.topic ? (
                        <Pill variant="outline" size="sm">
                          #{mem.topic}
                        </Pill>
                      ) : null}
                      {mem.tags?.slice(0, 3).map((tg) => (
                        <span
                          key={tg}
                          className="rounded bg-muted/50 px-1.5 py-0 text-[10px] text-muted-foreground"
                        >
                          {tg}
                        </span>
                      ))}
                      {typeof mem.score === "number" ? (
                        <span className="evolve-text-info evolve-tabular font-mono text-[10px]">
                          匹配 {mem.score.toFixed(2)}
                        </span>
                      ) : null}
                      <span
                        className="text-[11px] text-muted-foreground"
                        title={mem.updatedAt}
                      >
                        {formatRelativeTime(mem.updatedAt)}
                      </span>
                    </div>
                    <ExpandableText
                      text={cleanDuplicateMemoryPrefix(mem.content)}
                      lines={4}
                      defaultExpanded={isHighlighted}
                      className="text-sm leading-relaxed text-foreground"
                    />
                    {mem.expandedMembers?.length ? (
                      <div className="space-y-1 rounded border border-border/60 bg-muted/20 p-2">
                        <div className="text-[10px] font-medium text-muted-foreground">
                          命中的底层折叠记忆 ({mem.expandedMembers.length})
                        </div>
                        {mem.expandedMembers.map((child) => (
                          <div
                            key={child.id}
                            className="flex items-center justify-between gap-2 text-[11px] text-foreground/90"
                          >
                            <span className="line-clamp-1 flex-1">
                              {cleanDuplicateMemoryPrefix(child.content)}
                            </span>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-5 px-1.5 text-[10px]"
                              onClick={() => setDetailMemoryId(child.id)}
                            >
                              详情
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {mem.recordKind === "fuzzy" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px] text-muted-foreground"
                        onClick={() =>
                          setWithinFuzzyFilter({
                            id: mem.id,
                            label: mem.topic ?? mem.id.slice(0, 12),
                          })
                        }
                      >
                        钻取
                      </Button>
                    ) : null}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7 text-muted-foreground"
                      onClick={() => setDetailMemoryId(mem.id)}
                      aria-label="详情与血缘"
                    >
                      <Icon name="Info" className="size-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7 text-muted-foreground"
                      onClick={() => openEditMemory(mem)}
                      aria-label="编辑记忆"
                    >
                      <Icon name="Edit" className="size-3.5" />
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-7 text-muted-foreground"
                          disabled={busyId === mem.id}
                          aria-label="更多操作"
                        >
                          <Icon name="MoreHorizontal" className="size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        mobileTitle="记忆操作"
                        data-bb-plugin="evolve"
                      >
                        <DropdownMenuItem
                          onSelect={() => void handlePromoteMemory(mem, "overlay")}
                        >
                          <Icon name="SlidersHorizontal" className="mr-2 size-3.5" />
                          升格为 Rule Overlay
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void handlePromoteMemory(mem, "wiki")}
                        >
                          <Icon name="FileText" className="mr-2 size-3.5" />
                          沉淀为 Wiki 条目
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            void copyToClipboard(mem.content).then((ok) => {
                              if (ok) {
                                setFeedback({ tone: "ok", text: "已复制记忆内容" });
                              }
                            });
                          }}
                        >
                          <Icon name="Copy" className="mr-2 size-3.5" />
                          复制正文
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void handleArchiveMemory(mem)}
                        >
                          <Icon name="Archive" className="mr-2 size-3.5" />
                          归档（暂停注入）
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => {
                            setTimeout(() => setDeleteTarget(mem), 0);
                          }}
                        >
                          <Icon name="Trash2" className="mr-2 size-3.5" />
                          永久删除
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Edit Existing Memory Dialog */}
      <Dialog
        open={editingMemory !== null}
        onOpenChange={(open) => {
          if (!open) setEditingMemory(null);
        }}
      >
        <DialogContent data-bb-plugin="evolve">
          <DialogHeader>
            <DialogTitle>编辑工作记忆</DialogTitle>
            <DialogDescription>
              修改后直接更新外置 MemoryStore 并刷新下回合上下文快照。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>分类</Label>
                <Select value={editMemType} onValueChange={setEditMemType}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value="constraint">强约束 (constraint)</SelectItem>
                    <SelectItem value="decision">架构决策 (decision)</SelectItem>
                    <SelectItem value="pitfall">踩坑避险 (pitfall)</SelectItem>
                    <SelectItem value="preference">工程偏好 (preference)</SelectItem>
                    <SelectItem value="fact">项目事实 (fact)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>优先级 (P{editMemPriority})</Label>
                <Slider
                  min={1}
                  max={10}
                  step={1}
                  value={[editMemPriority]}
                  onValueChange={(v) => setEditMemPriority(v[0] ?? 7)}
                  className="pt-2"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {editingMemory?.recordKind !== "fuzzy" ? (
                <div className="space-y-1.5">
                  <Label>层级 (Tier)</Label>
                  <Select
                    value={editMemTier}
                    onValueChange={(v) => setEditMemTier(v as MemoryTier)}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="evolve">
                      <SelectItem value="hot">Hot (优先直注)</SelectItem>
                      <SelectItem value="warm">Warm (按需检索)</SelectItem>
                      <SelectItem value="deep">Deep (深层折叠)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1.5">
                <Label>主题 (Topic)</Label>
                <Input
                  value={editMemTopic}
                  onChange={(e) => setEditMemTopic(e.target.value)}
                  placeholder="Topic..."
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label>标签 (逗号分隔)</Label>
                <Input
                  value={editMemTags}
                  onChange={(e) => setEditMemTags(e.target.value)}
                  placeholder="tag1, tag2..."
                  className="h-8 text-xs"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>正文内容</Label>
              <Textarea
                rows={4}
                value={editMemContent}
                onChange={(e) => setEditMemContent(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingMemory(null)}>
              取消
            </Button>
            <Button
              disabled={busyId !== null || !editMemContent.trim()}
              onClick={() => void handleSaveMemoryEdit()}
            >
              保存修改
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
          title="确认删除该条工作记忆？"
          description={deleteTarget?.content ?? ""}
          confirmLabel="确认删除"
          pending={busyId === deleteTarget?.id}
          onConfirm={handleDeleteMemory}
          onCancel={() => setDeleteTarget(null)}
        />
      </ConfirmDeleteDialog>

      <ConfirmDeleteDialog open={clearAllOpen} onOpenChange={setClearAllOpen}>
        <ConfirmDeleteDialogContent
          title={`确认全部忽略 ${totalPendingCount} 条待审候选？`}
          description="全部忽略后，这些候选项将移出待审队列且后续不会因同一对话再次重复捕获。"
          confirmLabel="确认全部忽略"
          pending={busyId === "clear-pending"}
          onConfirm={handleClearAllPending}
          onCancel={() => setClearAllOpen(false)}
        />
      </ConfirmDeleteDialog>

      <MemoryDetailSheet
        projectKey={project.projectKey}
        memoryId={detailMemoryId}
        open={detailMemoryId !== null}
        onOpenChange={(open) => {
          if (!open) setDetailMemoryId(null);
        }}
        onSelectMemoryId={(nextId) => setDetailMemoryId(nextId)}
        onMutated={onRefresh}
      />

      <MemoryConsolidateDialog
        projectKey={project.projectKey}
        open={consolidateOpen}
        onOpenChange={setConsolidateOpen}
        onConsolidated={onRefresh}
      />
    </div>
  );
}
