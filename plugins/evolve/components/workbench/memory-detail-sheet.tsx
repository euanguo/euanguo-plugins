import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@bb-ui/sheet";
import { Skeleton } from "@bb-ui/skeleton";
import type {
  MemoryDetailDto,
  MemoryTier,
  MemoryTierPromotionEventDto,
} from "../../lib/schemas/evolve.ts";
import {
  cleanDuplicateMemoryPrefix,
  copyToClipboard,
  formatCompactTargetId,
  formatRelativeTime,
  getKindMeta,
  getTierMeta,
} from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface MemoryDetailSheetProps {
  readonly projectKey: string;
  readonly memoryId: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelectMemoryId: (nextId: string) => void;
  readonly onMutated: () => void;
}

const FEEDBACK_OUTCOMES: ReadonlyArray<{
  readonly value: "adopted" | "helpful" | "ineffective" | "conflict";
  readonly label: string;
}> = [
  { value: "adopted", label: "已采纳 (+晋升)" },
  { value: "helpful", label: "有用 (+热度)" },
  { value: "ineffective", label: "无效 (-降权)" },
  { value: "conflict", label: "报告冲突" },
];

export function MemoryDetailSheet({
  projectKey,
  memoryId,
  open,
  onOpenChange,
  onSelectMemoryId,
  onMutated,
}: MemoryDetailSheetProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const [detail, setDetail] = useState<MemoryDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [promotionBanner, setPromotionBanner] =
    useState<MemoryTierPromotionEventDto | null>(null);

  const [topicInput, setTopicInput] = useState("");
  const [tagsInput, setTagsInput] = useState("");

  useEffect(() => {
    if (!open || !memoryId) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    setPromotionBanner(null);
    void rpc
      .call("getMemoryDetail", {
        projectKey,
        id: memoryId,
        trackUsage: false,
      })
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setTopicInput(res?.record.topic ?? "");
        setTagsInput((res?.record.tags ?? []).join(", "));
        if (res?.promotion) setPromotionBanner(res.promotion);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [memoryId, open, projectKey, rpc]);

  const reloadDetail = async (id: string, trackUsage = false) => {
    const fresh = await rpc.call("getMemoryDetail", {
      projectKey,
      id,
      trackUsage,
    });
    setDetail(fresh);
    setTopicInput(fresh?.record.topic ?? "");
    setTagsInput((fresh?.record.tags ?? []).join(", "));
    if (fresh?.promotion) setPromotionBanner(fresh.promotion);
  };

  const handleSetTier = async (nextTier: MemoryTier) => {
    if (!detail) return;
    setBusyAction(`tier:${nextTier}`);
    setErrorMsg(null);
    try {
      await rpc.call("setMemoryTier", {
        projectKey,
        id: detail.record.id,
        tier: nextTier,
      });
      await reloadDetail(detail.record.id);
      onMutated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveClassification = async () => {
    if (!detail) return;
    setBusyAction("classification");
    setErrorMsg(null);
    try {
      const parsedTags = tagsInput
        .split(/[,，]/u)
        .map((t) => t.trim())
        .filter(Boolean);
      await rpc.call("updateMemoryClassification", {
        projectKey,
        id: detail.record.id,
        topic: topicInput.trim(),
        tags: parsedTags,
      });
      await reloadDetail(detail.record.id);
      onMutated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFeedback = async (
    outcome: "adopted" | "helpful" | "ineffective" | "conflict",
  ) => {
    if (!detail) return;
    setBusyAction(`feedback:${outcome}`);
    setErrorMsg(null);
    try {
      const res = await rpc.call("recordMemoryFeedback", {
        projectKey,
        id: detail.record.id,
        outcome,
      });
      if (res.promotion) setPromotionBanner(res.promotion);
      await reloadDetail(detail.record.id);
      onMutated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateRead = async () => {
    if (!detail) return;
    setBusyAction("read");
    setErrorMsg(null);
    try {
      await reloadDetail(detail.record.id, true);
      onMutated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const rec = detail?.record ?? null;
  const tierMeta = rec ? getTierMeta(rec) : null;
  const kindMeta = rec ? getKindMeta(rec.type) : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-bb-plugin="evolve"
        className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
      >
        <SheetHeader className="border-b border-border px-4 py-3 text-left">
          <SheetTitle className="flex flex-wrap items-center gap-1.5 pr-6 text-sm font-semibold">
            {rec && kindMeta && tierMeta ? (
              <>
                <Badge
                  variant="outline"
                  className={`px-1.5 py-0 text-[10px] ${kindMeta.badgeClass}`}
                >
                  {kindMeta.shortLabel}
                </Badge>
                <Badge
                  variant="outline"
                  className={`px-1.5 py-0 text-[10px] ${tierMeta.badgeClass}`}
                >
                  {tierMeta.label}
                </Badge>
                <Pill variant="secondary" size="sm">
                  P{rec.priority}
                </Pill>
                {rec.topic ? (
                  <Pill variant="outline" size="sm">
                    {rec.topic}
                  </Pill>
                ) : null}
              </>
            ) : (
              "记忆详情与全生命周期血缘"
            )}
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span>{rec ? formatCompactTargetId(rec.id, 36) : memoryId ?? ""}</span>
            {rec ? (
              <span className="text-muted-foreground">
                · v{rec.version} · {formatRelativeTime(rec.updatedAt)}
              </span>
            ) : null}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea
          viewportProps={{
            className: "flex-1 h-auto overscroll-contain",
          }}
        >
          <div className="space-y-4 p-4 text-xs">
            {loading && !detail ? (
              <div className="space-y-2">
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : null}

            {errorMsg ? (
              <Alert variant="destructive">
                <Icon name="AlertCircle" className="size-4" />
                <AlertDescription className="text-xs">{errorMsg}</AlertDescription>
              </Alert>
            ) : null}

            {promotionBanner ? (
              <Alert className="evolve-surface-info">
                <Icon name="Info" className="evolve-text-info size-4" />
                <AlertTitle className="text-xs font-semibold">
                  触发自动层级晋升：{promotionBanner.fromTier} →{" "}
                  {promotionBanner.toTier}
                </AlertTitle>
                <AlertDescription className="text-[11px]">
                  触发原因：{promotionBanner.reason}
                  {promotionBanner.releasedMemberIds.length > 0
                    ? ` · 释放关联聚簇成员 ${promotionBanner.releasedMemberIds.length} 条`
                    : ""}
                </AlertDescription>
              </Alert>
            ) : null}

            {detail && rec ? (
              <>
                {/* Main Content */}
                <div className="space-y-2 rounded-md border border-border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      记忆正文
                      {rec.synthesisMode
                        ? ` · 摘要引擎 ${rec.synthesisMode.toUpperCase()}`
                        : ""}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void copyToClipboard(rec.content)}
                    >
                      <Icon name="Copy" className="mr-1 size-3" />
                      复制
                    </Button>
                  </div>
                  <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                    {cleanDuplicateMemoryPrefix(rec.content)}
                  </div>
                  {rec.exactValues?.length ? (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {rec.exactValues.map((val) => (
                        <Pill key={val} variant="outline" size="sm">
                          <span className="font-mono">{val}</span>
                        </Pill>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Tier Management & Usage Promotion */}
                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-foreground">
                        分层状态与热度反馈
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {tierMeta?.hint}
                        {rec.cooldownUntil
                          ? `（冷却期至 ${rec.cooldownUntil.slice(0, 10)}）`
                          : ""}
                      </div>
                    </div>
                    {rec.recordKind !== "fuzzy" ? (
                      <div className="flex items-center gap-1">
                        {(["hot", "warm", "deep"] as const).map((tierVal) => (
                          <Button
                            key={tierVal}
                            size="sm"
                            variant={rec.tier === tierVal ? "default" : "outline"}
                            className="h-6 px-2 text-[11px]"
                            disabled={busyAction !== null}
                            onClick={() => void handleSetTier(tierVal)}
                          >
                            {MEMORY_TIER_LABEL_SHORT[tierVal]}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <Separator />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1">
                      {FEEDBACK_OUTCOMES.map((item) => (
                        <Button
                          key={item.value}
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[11px]"
                          disabled={busyAction !== null}
                          onClick={() => void handleFeedback(item.value)}
                        >
                          {item.label}
                        </Button>
                      ))}
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-muted-foreground"
                      disabled={busyAction !== null}
                      onClick={() => void handleSimulateRead()}
                    >
                      <Icon name="RotateCcw" className="mr-1 size-3" />
                      计入引用 (+read)
                    </Button>
                  </div>

                  {detail.usage ? (
                    <div className="grid grid-cols-4 gap-2 pt-1 text-center text-[11px]">
                      <div className="rounded bg-muted/30 px-2 py-1">
                        <div className="text-muted-foreground">检索命中</div>
                        <div className="evolve-tabular font-semibold">
                          {detail.usage.searchHits}
                        </div>
                      </div>
                      <div className="rounded bg-muted/30 px-2 py-1">
                        <div className="text-muted-foreground">显式阅读</div>
                        <div className="evolve-tabular font-semibold">
                          {detail.usage.readCount}
                        </div>
                      </div>
                      <div className="rounded bg-muted/30 px-2 py-1">
                        <div className="text-muted-foreground">正向反馈</div>
                        <div className="evolve-tabular font-semibold evolve-text-success">
                          {detail.usage.helpfulCount}
                        </div>
                      </div>
                      <div className="rounded bg-muted/30 px-2 py-1">
                        <div className="text-muted-foreground">无效 / 冲突</div>
                        <div className="evolve-tabular font-semibold">
                          {detail.usage.ineffectiveCount + detail.usage.conflictCount}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Dynamic Classification Editor */}
                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="font-medium text-foreground">
                    动态主题与标签分类
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-[11px]">主题簇 (Topic)</Label>
                      <Input
                        value={topicInput}
                        onChange={(e) => setTopicInput(e.target.value)}
                        placeholder="如 auth / build-ci / schema..."
                        className="h-7 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">标签 (逗号分隔)</Label>
                      <Input
                        value={tagsInput}
                        onChange={(e) => setTagsInput(e.target.value)}
                        placeholder="tag1, tag2..."
                        className="h-7 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 text-xs"
                      disabled={busyAction !== null}
                      onClick={() => void handleSaveClassification()}
                    >
                      保存分类
                    </Button>
                  </div>
                </div>

                {/* Fuzzy Cluster Members OR Parent Clusters */}
                {detail.fuzzyMembers.length > 0 ? (
                  <div className="space-y-2 rounded-md border border-border p-3">
                    <div className="font-medium text-foreground">
                      折叠成员明细 ({detail.fuzzyMembers.length})
                    </div>
                    <div className="space-y-1.5">
                      {detail.fuzzyMembers.map((fm) => (
                        <div
                          key={`${fm.fuzzyId}:${fm.memberId}`}
                          className="flex items-start justify-between gap-2 rounded border border-border/70 p-2"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant="outline" className="px-1 py-0 text-[10px]">
                                {fm.state}
                              </Badge>
                              {fm.member ? (
                                <Badge
                                  variant="outline"
                                  className={`px-1 py-0 text-[10px] ${getTierMeta(fm.member).badgeClass}`}
                                >
                                  {getTierMeta(fm.member).shortLabel}
                                </Badge>
                              ) : null}
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {formatCompactTargetId(fm.memberId, 20)}
                              </span>
                            </div>
                            {fm.member ? (
                              <div className="line-clamp-2 text-xs text-foreground">
                                {cleanDuplicateMemoryPrefix(fm.member.content)}
                              </div>
                            ) : null}
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 shrink-0 px-2 text-[11px]"
                            onClick={() => onSelectMemoryId(fm.memberId)}
                          >
                            钻取
                            <Icon name="ArrowRight" className="ml-1 size-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {detail.parents.length > 0 ? (
                  <div className="space-y-2 rounded-md border border-border p-3">
                    <div className="font-medium text-foreground">
                      归属 Fuzzy 主题簇 ({detail.parents.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {detail.parents.map((parent) => (
                        <Button
                          key={parent.id}
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => onSelectMemoryId(parent.id)}
                        >
                          <Icon name="Layers" className="mr-1 size-3" />
                          {parent.topic ?? formatCompactTargetId(parent.id, 18)}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Lineage Edges */}
                {(detail.lineage.consolidates.length > 0 ||
                  detail.lineage.consolidatedInto.length > 0 ||
                  detail.lineage.tierPromotions.length > 0 ||
                  detail.lineage.supersedes.length > 0 ||
                  detail.lineage.supersededBy.length > 0) && (
                  <div className="space-y-1.5 rounded-md border border-border p-3">
                    <div className="font-medium text-foreground">生命周期血缘链</div>
                    {[
                      ...detail.lineage.consolidates,
                      ...detail.lineage.consolidatedInto,
                      ...detail.lineage.tierPromotions,
                      ...detail.lineage.supersedes,
                      ...detail.lineage.supersededBy,
                    ].map((edge) => (
                      <div
                        key={edge.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/25 px-2 py-1 text-[11px]"
                      >
                        <div className="flex items-center gap-1.5">
                          <Pill variant="outline" size="sm">
                            {edge.relation}
                          </Pill>
                          <span className="font-mono text-muted-foreground">
                            {formatCompactTargetId(edge.fromId, 16)} →{" "}
                            {formatCompactTargetId(edge.toId, 16)}
                          </span>
                        </div>
                        {edge.rationale ? (
                          <span className="text-muted-foreground">
                            {edge.rationale}
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}

                {/* Grounded Conversation Sources & Version History */}
                {detail.sources.length > 0 ? (
                  <div className="space-y-1.5 rounded-md border border-border p-3">
                    <div className="font-medium text-foreground">
                      对话原始出处 ({detail.sources.length})
                    </div>
                    {detail.sources.slice(0, 5).map((src) => (
                      <div
                        key={src.id}
                        className="space-y-0.5 rounded border border-border/60 p-2 text-[11px]"
                      >
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {src.role ?? "message"} · {src.id}
                        </div>
                        <div className="line-clamp-3 text-foreground/90">
                          {src.content}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {detail.history.length > 0 ? (
                  <div className="space-y-1.5 rounded-md border border-border p-3">
                    <div className="font-medium text-foreground">
                      版本修订历史 ({detail.history.length})
                    </div>
                    {detail.history.map((h) => (
                      <div
                        key={`${h.id}:v${h.version}:${h.archivedAt}`}
                        className="space-y-0.5 rounded border border-border/60 p-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                          <span>
                            v{h.version} · {h.reason}
                          </span>
                          <span>{formatRelativeTime(h.archivedAt)}</span>
                        </div>
                        <div className="line-clamp-2 text-muted-foreground">
                          {h.content}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

const MEMORY_TIER_LABEL_SHORT: Record<MemoryTier, string> = {
  hot: "Hot",
  warm: "Warm",
  fuzzy: "Fuzzy",
  deep: "Deep",
};
