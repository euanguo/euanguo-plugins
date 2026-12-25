import { useEffect, useMemo, useRef, useState } from "react";
import {
  Markdown,
  experimental_ImageLightbox as ImageLightbox,
  experimental_SourceCode as SourceCode,
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
  useBbNavigate,
  useRpc,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Progress } from "@bb-ui/progress";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import type {
  ArtifactEntry,
  ArtifactPreviewResult,
  telemetryRpcContract,
} from "../lib/telemetry-contract.ts";
import {
  isNativeSubagentActive,
  isNativeSubagentKilled,
} from "./ui-rpc-contracts.ts";
import {
  countActiveBackgroundItems,
  formatCacheRate,
  formatCompactNumber,
  formatRelativeAge,
  formatShortModelName,
} from "../lib/telemetry-format.ts";
import {
  ARTIFACTS_TAB_REF,
  type ArtifactsTabSection,
  useAntigravityThreadTelemetry,
} from "./ui-telemetry-hooks.ts";
import { TelemetryToneBadge } from "./ui-telemetry-primitives.tsx";

const VIRTUAL_PLAN_ID = "__plan__";

function artifactKindLabel(kind: ArtifactEntry["kind"]): string {
  switch (kind) {
    case "plan":
      return "方案";
    case "markdown":
      return "文档";
    case "image":
      return "图片";
    case "step-output":
      return "步骤输出";
    case "file":
      return "文件";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function AntigravityArtifactsTab({ threadId }: ExperimentalThreadTabProps) {
  const tabVisible = experimental_useTabVisible();
  const fixedTarget = experimental_useFixedTabTarget(ARTIFACTS_TAB_REF);
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof telemetryRpcContract>();

  const telemetry = useAntigravityThreadTelemetry(threadId, tabVisible);
  const snapshot = telemetry.data;

  const [section, setSection] = useState<ArtifactsTabSection>("artifacts");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showInternalFiles, setShowInternalFiles] = useState(false);
  const [previews, setPreviews] = useState<Record<string, ArtifactPreviewResult>>({});
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const lastSeqRef = useRef<number | null>(null);
  const previewCardRef = useRef<HTMLDivElement | null>(null);
  const activeThreadIdRef = useRef(threadId);
  activeThreadIdRef.current = threadId;
  const previewThreadGenRef = useRef(0);
  const previewPathGenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!fixedTarget) return;
    if (lastSeqRef.current === fixedTarget.sequence) return;
    lastSeqRef.current = fixedTarget.sequence;
    setSection(fixedTarget.target.section);
    if (fixedTarget.target.selectArtifact !== undefined) {
      setSelectedId(fixedTarget.target.selectArtifact);
    }
  }, [fixedTarget]);

  useEffect(() => {
    previewThreadGenRef.current += 1;
    previewPathGenRef.current.clear();
    setPreviews({});
    setSelectedId(null);
    setLightboxIndex(null);
    setPreviewError(null);
    setLoadingPath(null);
  }, [threadId]);

  const artifactItems = useMemo(() => {
    if (!snapshot) return [];
    const list = [...snapshot.artifacts];
    const hasDiskPlan = list.some((item) => item.kind === "plan");
    if (snapshot.plan.planMarkdown && !hasDiskPlan) {
      list.unshift({
        id: VIRTUAL_PLAN_ID,
        kind: "plan",
        name: "实现方案 (exit_plan_mode)",
        relativePath: null,
        hostPath: null,
        summary: snapshot.plan.planSummary,
        userFacing: true,
        requestFeedback: false,
        updatedAt: snapshot.plan.planUpdatedAt
          ? new Date(snapshot.plan.planUpdatedAt).toISOString()
          : null,
        sizeBytes: snapshot.plan.planMarkdown.length,
        inlineText: snapshot.plan.planMarkdown,
        seq: snapshot.plan.planSeq,
      });
    }
    return list;
  }, [snapshot]);

  const primaryArtifacts = useMemo(
    () =>
      artifactItems.filter(
        (item) => item.userFacing || item.kind === "plan" || item.kind === "image",
      ),
    [artifactItems],
  );

  const secondaryArtifacts = useMemo(
    () =>
      artifactItems.filter(
        (item) => !(item.userFacing || item.kind === "plan" || item.kind === "image"),
      ),
    [artifactItems],
  );

  const imageArtifacts = useMemo(
    () => artifactItems.filter((item) => item.kind === "image" && item.relativePath !== null),
    [artifactItems],
  );

  const selectedArtifact = useMemo(() => {
    if (!selectedId) return null;
    if (selectedId === VIRTUAL_PLAN_ID) {
      return (
        artifactItems.find((item) => item.id === VIRTUAL_PLAN_ID) ??
        artifactItems.find((item) => item.kind === "plan") ??
        null
      );
    }
    return (
      artifactItems.find(
        (item) => item.id === selectedId || item.relativePath === selectedId,
      ) ?? null
    );
  }, [artifactItems, selectedId]);

  const selectedRelRef = useRef<string | null>(null);
  selectedRelRef.current = selectedArtifact?.relativePath ?? null;

  useEffect(() => {
    setPreviewError(null);
  }, [selectedArtifact?.relativePath]);

  const loadPreview = async (item: ArtifactEntry, force = false) => {
    if (!item.relativePath) return;
    const rel = item.relativePath;
    if (!force && previews[rel]?.ok) return;
    const reqThreadId = threadId;
    const reqThreadGen = previewThreadGenRef.current;
    const reqPathGen = (previewPathGenRef.current.get(rel) ?? 0) + 1;
    previewPathGenRef.current.set(rel, reqPathGen);
    const isStale = () =>
      activeThreadIdRef.current !== reqThreadId ||
      previewThreadGenRef.current !== reqThreadGen ||
      previewPathGenRef.current.get(rel) !== reqPathGen;

    setLoadingPath(rel);
    if (selectedRelRef.current === rel) {
      setPreviewError(null);
    }
    try {
      const mode = item.kind === "image" ? "image" : "text";
      const result = await rpc.call("getArtifactPreview", {
        threadId: reqThreadId,
        relativePath: rel,
        mode,
      });
      if (isStale()) return;
      setPreviews((prev) => ({ ...prev, [rel]: result }));
      if (!result.ok && result.error && selectedRelRef.current === rel) {
        setPreviewError(result.error);
      }
    } catch (error) {
      if (isStale()) return;
      if (selectedRelRef.current === rel) {
        setPreviewError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!isStale()) {
        setLoadingPath((curr) => (curr === rel ? null : curr));
      }
    }
  };

  useEffect(() => {
    if (!selectedArtifact?.relativePath || selectedArtifact.inlineText !== null) return;
    if (previews[selectedArtifact.relativePath]) return;
    void loadPreview(selectedArtifact);
  }, [selectedArtifact?.id, selectedArtifact?.relativePath]);

  useEffect(() => {
    if (!selectedArtifact?.id) return;
    previewCardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedArtifact?.id]);

  const openHostFile = (hostPath: string | null) => {
    if (!hostPath || !snapshot?.hostId) return;
    navigate.experimental_openFilePreview({
      target: { kind: "host", hostId: snapshot.hostId, path: hostPath },
      location: null,
    });
  };

  const openLightboxFor = async (item: ArtifactEntry) => {
    const idx = imageArtifacts.findIndex((img) => img.id === item.id);
    if (idx < 0) return;
    setLightboxIndex(idx);
    await loadPreview(item);
  };

  const activeLightboxItem =
    lightboxIndex !== null && lightboxIndex >= 0 && lightboxIndex < imageArtifacts.length
      ? imageArtifacts[lightboxIndex]
      : null;

  useEffect(() => {
    if (activeLightboxItem?.relativePath && !previews[activeLightboxItem.relativePath]) {
      void loadPreview(activeLightboxItem);
    }
  }, [activeLightboxItem?.id]);

  if (!telemetry.isAntigravity) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
        仅 Antigravity CLI 会话显示交付物与遥测面板。
      </div>
    );
  }

  if (telemetry.isLoading && !snapshot) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
        正在读取 Antigravity 会话遥测…
      </div>
    );
  }

  if (telemetry.error && !snapshot) {
    return (
      <div data-bb-plugin="antigravity-pro" className="space-y-3 p-4 text-xs">
        <Alert variant="destructive" className="p-3">
          <AlertDescription className="text-xs">
            遥测加载失败：{telemetry.error.message}
          </AlertDescription>
        </Alert>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void telemetry.refetch()}
          className="h-auto bg-card px-2.5 py-1 text-xs font-normal shadow-none"
        >
          重试
        </Button>
      </div>
    );
  }

  if (!snapshot) return null;

  const bgCounts = countActiveBackgroundItems(snapshot);
  const { usage } = snapshot;
  const hitRateLabel = formatCacheRate(usage.lastCacheHitRate ?? usage.overallCacheHitRate);
  const contextPct =
    usage.contextUsedTokens !== null &&
    usage.contextWindowTokens !== null &&
    usage.contextWindowTokens > 0
      ? Math.min(100, Math.round((usage.contextUsedTokens / usage.contextWindowTokens) * 100))
      : null;

  const selectedPreview =
    selectedArtifact?.relativePath ? previews[selectedArtifact.relativePath] ?? null : null;
  const selectedInlineText = selectedArtifact?.inlineText ?? selectedPreview?.content ?? null;

  const lightboxPreview =
    activeLightboxItem?.relativePath ? previews[activeLightboxItem.relativePath] : null;
  const lightboxSrc =
    lightboxPreview?.ok && lightboxPreview.mode === "image" ? lightboxPreview.content : null;

  return (
    <TooltipProvider delayDuration={350}>
      <div data-bb-plugin="antigravity-pro" className="flex h-full flex-col bg-background text-xs">
        <Tabs
          value={section}
          onValueChange={(next) => setSection(next as ArtifactsTabSection)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
            <TabsList
              aria-label="Antigravity telemetry sections"
              className="flex h-auto min-h-7 flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5"
            >
              {(
                [
                  {
                    id: "artifacts",
                    label: `交付物${primaryArtifacts.length > 0 ? ` (${primaryArtifacts.length})` : ""}`,
                    warn: snapshot.pendingFeedback !== null,
                  },
                  {
                    id: "metrics",
                    label: "指标 & Skills",
                    warn: usage.activeRetry !== null || usage.recentCrashPath !== null,
                  },
                  {
                    id: "coop",
                    label: `协同${bgCounts.totalActive > 0 ? ` (${bgCounts.totalActive})` : ""}`,
                    warn: snapshot.childThreads.some((c) => c.waitTimeoutCount > 0),
                  },
                ] as const
              ).map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="inline-flex h-auto min-h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-medium text-muted-foreground shadow-none hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:ring-1 data-[state=active]:ring-border/70 data-[state=active]:shadow-xs"
                >
                  <span>{tab.label}</span>
                  {tab.warn ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void telemetry.refetch()}
                  disabled={telemetry.isFetching}
                  className="h-auto min-h-7 shrink-0 whitespace-nowrap bg-card px-2.5 py-1 text-[11px] font-normal text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                >
                  {telemetry.isFetching ? "刷新中…" : "刷新"}
                </Button>
              </TooltipTrigger>
              <TooltipContent>刷新遥测快照</TooltipContent>
            </Tooltip>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-3 p-3">
              <TabsContent value="artifacts" className="mt-0 space-y-3">
                {!snapshot.hostReachable && snapshot.artifacts.length === 0 ? (
                  <Alert className="bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                    <AlertDescription className="text-[11px]">
                      当前未连接到工作区所在主机，或该会话本地 `brain/` 目录尚无交付物记录。
                    </AlertDescription>
                  </Alert>
                ) : null}

                {snapshot.pendingFeedback ? (
                  <Alert className="space-y-1.5 border-amber-500/35 bg-amber-500/10 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <AlertTitle className="mb-0 flex items-center gap-1.5 text-xs font-medium text-amber-900 dark:text-amber-200">
                        <Icon name="AlertTriangle" className="h-3.5 w-3.5 shrink-0" />
                        <span>等待你确认交付物：{snapshot.pendingFeedback.name}</span>
                      </AlertTitle>
                      {snapshot.pendingFeedback.relativePath ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setSelectedId(snapshot.pendingFeedback?.relativePath ?? null)
                          }
                          className="h-auto border-amber-500/40 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground shadow-none hover:bg-background"
                        >
                          立即查看
                        </Button>
                      ) : null}
                    </div>
                    {snapshot.pendingFeedback.summary ? (
                      <AlertDescription className="text-[11px] leading-relaxed text-amber-900/80 dark:text-amber-200/80">
                        {snapshot.pendingFeedback.summary}
                      </AlertDescription>
                    ) : null}
                  </Alert>
                ) : null}

                {primaryArtifacts.length === 0 && secondaryArtifacts.length === 0 ? (
                  <EmptyStatePanel className="p-6 text-xs">
                    <EmptyState
                      icon="FileText"
                      message="暂无 Antigravity 交付物（`implementation_plan.md`、分析报告、图片或步骤产出）"
                      className="justify-center"
                    />
                  </EmptyStatePanel>
                ) : (
              <div className="space-y-2">
                {primaryArtifacts.map((item) => {
                  const isSelected = selectedArtifact?.id === item.id;
                  const relAge = formatRelativeAge(item.updatedAt);
                  return (
                    <div
                      key={item.id}
                      className={`rounded-md border p-2.5 transition-colors ${
                        isSelected
                          ? "border-foreground/30 bg-accent/40"
                          : "border-border bg-card/60 hover:bg-accent/20"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <TelemetryToneBadge
                              text={artifactKindLabel(item.kind)}
                              tone={item.kind === "plan" ? "active" : "neutral"}
                            />
                            {item.requestFeedback ? (
                              <TelemetryToneBadge text="待确认" tone="warn" />
                            ) : null}
                            <span className="truncate font-medium text-foreground">{item.name}</span>
                          </div>
                          {item.summary ? (
                            <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                              {item.summary}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                            {relAge ? <span>{relAge}</span> : null}
                            {item.sizeBytes !== null ? (
                              <span>{formatCompactNumber(item.sizeBytes)} B</span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {item.kind === "image" ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void openLightboxFor(item)}
                              className="h-auto min-h-6 whitespace-nowrap bg-background px-2 py-0.5 text-[11px] font-medium shadow-none"
                            >
                              看图
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setSelectedId(isSelected ? null : item.id)}
                              className="h-auto min-h-6 whitespace-nowrap bg-background px-2 py-0.5 text-[11px] font-medium shadow-none"
                            >
                              {isSelected ? "收起" : "预览"}
                            </Button>
                          )}
                          {item.hostPath && snapshot.hostId ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon"
                                  aria-label="在 BB 文件预览中打开"
                                  onClick={() => openHostFile(item.hostPath)}
                                  className="size-6 bg-background text-muted-foreground shadow-none hover:text-foreground"
                                >
                                  <Icon name="ExternalLink" className="h-3 w-3" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>在 BB 文件预览中打开</TooltipContent>
                            </Tooltip>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {selectedArtifact ? (
                  <Card
                    ref={previewCardRef}
                    className="space-y-2 rounded-md p-3 shadow-none"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">
                          {selectedArtifact.name}
                        </div>
                        {selectedArtifact.relativePath ? (
                          <div className="truncate font-mono text-[10px] text-muted-foreground">
                            {selectedArtifact.relativePath}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {selectedArtifact.hostPath && snapshot.hostId ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openHostFile(selectedArtifact.hostPath)}
                            className="h-auto min-h-6 whitespace-nowrap bg-background px-2 py-0.5 text-[11px] font-normal shadow-none"
                          >
                            用 BB 打开
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setSelectedId(null)}
                          className="h-auto min-h-6 whitespace-nowrap px-2 py-0.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                        >
                          关闭
                        </Button>
                      </div>
                    </div>
                    <Separator className="bg-border/60" />

                    {loadingPath && loadingPath === selectedArtifact.relativePath ? (
                      <div className="py-4 text-center text-muted-foreground">正在加载文件内容…</div>
                    ) : previewError ? (
                      <Alert variant="destructive" className="rounded p-2">
                        <AlertDescription className="text-xs">{previewError}</AlertDescription>
                      </Alert>
                    ) : selectedArtifact.kind === "image" &&
                      selectedPreview?.ok &&
                      selectedPreview.content ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => void openLightboxFor(selectedArtifact)}
                        className="block h-auto w-full overflow-hidden rounded border border-border bg-background p-0 hover:bg-background"
                      >
                        <img
                          src={selectedPreview.content}
                          alt={selectedArtifact.name}
                          className="max-h-72 w-full object-contain"
                        />
                      </Button>
                    ) : selectedInlineText !== null ? (
                      <div className="max-h-[420px] overflow-y-auto">
                        {selectedArtifact.kind === "plan" ||
                        selectedArtifact.kind === "markdown" ||
                        selectedArtifact.name.endsWith(".md") ? (
                          <Markdown content={selectedInlineText} className="text-xs leading-relaxed" />
                        ) : (
                          <SourceCode
                            content={selectedInlineText}
                            path={selectedArtifact.relativePath ?? selectedArtifact.name}
                            overflow="wrap"
                          />
                        )}
                        {selectedPreview?.truncated ? (
                          <div className="mt-2 text-[10px] text-amber-700 dark:text-amber-300">
                            预览已截断至 512 KB；可使用右上角“用 BB 打开”查看完整文件。
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="py-3 text-center text-muted-foreground">
                        该文件暂无可读文本内容。
                      </div>
                    )}
                  </Card>
                ) : null}

                {secondaryArtifacts.length > 0 ? (
                  <Collapsible
                    open={showInternalFiles}
                    onOpenChange={setShowInternalFiles}
                    className="pt-1"
                  >
                    <CollapsibleTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex h-auto w-full items-center justify-between gap-2 border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground"
                      >
                        <span className="truncate">步骤输出与内部文件 ({secondaryArtifacts.length})</span>
                        <span className="shrink-0">{showInternalFiles ? "收起" : "展开"}</span>
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="mt-1.5 space-y-1.5">
                      {secondaryArtifacts.map((item) => {
                        const isSelected = selectedArtifact?.id === item.id;
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 rounded border border-border/60 bg-card/40 px-2.5 py-1.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-mono text-[11px] text-foreground">
                                {item.relativePath ?? item.name}
                              </div>
                              {item.sizeBytes !== null ? (
                                <div className="text-[10px] text-muted-foreground">
                                  {formatCompactNumber(item.sizeBytes)} B
                                </div>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => setSelectedId(isSelected ? null : item.id)}
                                className="h-auto min-h-6 whitespace-nowrap bg-background px-2 py-0.5 text-[11px] font-normal shadow-none"
                              >
                                {isSelected ? "收起" : "查看"}
                              </Button>
                              {item.hostPath && snapshot.hostId ? (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="icon"
                                      aria-label="在 BB 文件预览中打开"
                                      onClick={() => openHostFile(item.hostPath)}
                                      className="size-6 bg-background text-muted-foreground shadow-none"
                                    >
                                      <Icon name="ExternalLink" className="h-3 w-3" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>在 BB 文件预览中打开</TooltipContent>
                                </Tooltip>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}
              </div>
            )}
              </TabsContent>

              <TabsContent value="metrics" className="mt-0 space-y-3">
                {usage.activeRetry ? (
                  <Alert className="space-y-1.5 border-amber-500/35 bg-amber-500/10 p-2.5">
                    <div className="flex items-center justify-between gap-2 font-medium text-amber-900 dark:text-amber-200">
                      <AlertTitle className="mb-0 flex items-center gap-1.5 text-xs">
                        <Icon name="AlertTriangle" className="h-3.5 w-3.5" />
                        <span>API 正在进行第 #{usage.activeRetry.attempt} 次自动重试</span>
                      </AlertTitle>
                      <span className="text-[10px] opacity-80">
                        {formatRelativeAge(usage.activeRetry.createdAt) ?? `Step ${usage.activeRetry.stepIndex}`}
                      </span>
                    </div>
                    <AlertDescription className="break-words text-[11px] leading-relaxed text-amber-900/85 dark:text-amber-200/85">
                      {usage.activeRetry.error}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {usage.recentCrashPath ? (
                  <Alert variant="destructive" className="space-y-1.5 border-destructive/35 bg-destructive/10 p-2.5">
                    <div className="flex items-center justify-between gap-2 font-medium text-destructive">
                      <AlertTitle className="mb-0 flex items-center gap-1.5 text-xs">
                        <Icon name="Bug" className="h-3.5 w-3.5" />
                        <span>关联到近期崩溃记录</span>
                      </AlertTitle>
                      {snapshot.hostId ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openHostFile(usage.recentCrashPath)}
                          className="h-auto border-destructive/40 bg-background/80 px-2 py-0.5 text-[11px] font-normal text-foreground shadow-none hover:bg-background"
                        >
                          查看报告
                        </Button>
                      ) : null}
                    </div>
                    <AlertDescription className="truncate font-mono text-[10px] text-muted-foreground">
                      {usage.recentCrashPath}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <Card className="space-y-2.5 rounded-md bg-card/60 p-3 shadow-none">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-medium text-foreground">
                      Token 与 Prompt Cache
                    </span>
                    <TelemetryToneBadge
                      text={formatShortModelName(usage.model) ?? "未知模型"}
                      tone="neutral"
                      className="max-w-[45%] truncate"
                    />
                  </div>

                  <div className="grid grid-cols-[repeat(auto-fit,minmax(108px,1fr))] gap-2">
                    <div className="min-w-0 rounded border border-border/60 bg-background/70 p-2">
                      <div className="truncate text-[10px] text-muted-foreground">缓存命中率</div>
                      <div className="mt-0.5 truncate text-sm font-semibold tabular-nums text-foreground">
                        {hitRateLabel ?? "—"}
                      </div>
                    </div>
                    <div className="min-w-0 rounded border border-border/60 bg-background/70 p-2">
                      <div className="truncate text-[10px] text-muted-foreground">新输入 / 缓存命中</div>
                      <div className="mt-0.5 truncate text-sm font-semibold tabular-nums text-foreground">
                        {formatCompactNumber(usage.totalInputTokens)} /{" "}
                        {formatCompactNumber(usage.totalCacheReadTokens)}
                      </div>
                    </div>
                    <div className="min-w-0 rounded border border-border/60 bg-background/70 p-2">
                      <div className="truncate text-[10px] text-muted-foreground">压缩 / 重试</div>
                      <div className="mt-0.5 truncate text-sm font-semibold tabular-nums text-foreground">
                        {usage.compactionCount} / {usage.retryCount}
                      </div>
                    </div>
                  </div>

                  {contextPct !== null ? (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-muted-foreground">
                        <span>上下文水位</span>
                        <span className="tabular-nums">
                          {formatCompactNumber(usage.contextUsedTokens ?? 0)} /{" "}
                          {formatCompactNumber(usage.contextWindowTokens ?? 0)} ({contextPct}%)
                        </span>
                      </div>
                      <Progress
                        value={contextPct}
                        aria-label="上下文水位"
                        className={`h-1.5 ${
                          contextPct >= 85
                            ? "[&>div]:bg-destructive"
                            : contextPct >= 65
                              ? "[&>div]:bg-amber-500"
                              : "[&>div]:bg-emerald-500"
                        }`}
                      />
                    </div>
                  ) : null}
                </Card>

                {usage.checkpoints.length > 0 ? (
                  <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                    <div className="font-medium text-foreground">
                      上下文压缩台账 ({usage.checkpoints.length})
                    </div>
                    <div className="divide-y divide-border/50 rounded border border-border/60 bg-background/70">
                      {usage.checkpoints.map((cp, idx) => (
                        <div
                          key={`${cp.stepIndex}:${idx}`}
                          className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="min-w-0 max-w-full truncate font-medium text-foreground">
                            Checkpoint · Step #{cp.stepIndex}
                          </span>
                          <span className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                            {cp.beforeTokens !== null ? formatCompactNumber(cp.beforeTokens) : "?"} →{" "}
                            {cp.outputTokens !== null ? formatCompactNumber(cp.outputTokens) : "?"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </Card>
                ) : null}

                {usage.cacheDrops.length > 0 ? (
                  <Alert className="space-y-1.5 rounded-md border-amber-500/30 bg-amber-500/5 p-3">
                    <AlertTitle className="mb-0 text-xs font-medium text-amber-800 dark:text-amber-300">
                      Prefix 缓存骤降记录 ({usage.cacheDrops.length})
                    </AlertTitle>
                    <div className="space-y-1">
                      {usage.cacheDrops.map((drop, idx) => (
                        <div
                          key={`${drop.stepIndex}:${idx}`}
                          className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground"
                        >
                          <span className="shrink-0">Step #{drop.stepIndex}</span>
                          <span className="min-w-0 max-w-full truncate tabular-nums">
                            {formatCompactNumber(drop.prevCacheRead)} →{" "}
                            {formatCompactNumber(drop.nextCacheRead)} /{" "}
                            {formatCompactNumber(drop.nextInput)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </Alert>
                ) : null}

                <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                  <div className="font-medium text-foreground">
                    本次会话已加载 Skills ({snapshot.skills.length})
                  </div>
                  {snapshot.skills.length === 0 ? (
                    <EmptyState
                      message="尚未识别到 `SKILL.md` 读取记录。"
                      messageClassName="text-[11px]"
                    />
                  ) : (
                    <div className="space-y-1">
                      {snapshot.skills.map((skill) => (
                        <div
                          key={skill.path}
                          className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background/70 px-2.5 py-1.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="min-w-0 truncate font-medium text-foreground">
                                {skill.name}
                              </span>
                              {skill.count > 1 ? (
                                <span className="shrink-0 text-[10px] text-muted-foreground">
                                  ×{skill.count}
                                </span>
                              ) : null}
                            </div>
                            <div className="truncate font-mono text-[10px] text-muted-foreground">
                              {skill.path}
                            </div>
                          </div>
                          {snapshot.hostId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openHostFile(skill.path)}
                              className="h-auto min-h-6 shrink-0 whitespace-nowrap bg-card px-2 py-0.5 text-[11px] font-normal shadow-none"
                            >
                              查看
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </TabsContent>

              <TabsContent value="coop" className="mt-0 space-y-3">
                <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                  <div className="font-medium text-foreground">
                    Agy 原生 Subagents ({snapshot.subagents.length})
                  </div>
                  {snapshot.subagents.length === 0 ? (
                    <EmptyState message="暂无原生 subagent 记录。" messageClassName="text-[11px]" />
                  ) : (
                    <div className="space-y-1.5">
                      {snapshot.subagents.map((sub) => {
                        const killed = isNativeSubagentKilled(sub);
                        const isAlive = isNativeSubagentActive(sub);
                        return (
                          <div
                            key={sub.conversationId}
                            className="space-y-1 rounded border border-border/60 bg-background/70 p-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-foreground">
                                {sub.role ?? sub.typeName ?? sub.conversationId}
                              </span>
                              <TelemetryToneBadge
                                text={killed ? "已结束" : isAlive ? "运行中" : "空闲"}
                                tone={killed ? "neutral" : isAlive ? "active" : "good"}
                              />
                            </div>
                            <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
                              {sub.typeName ? <span>类型: {sub.typeName}</span> : null}
                              {sub.stepCount !== null ? <span>{sub.stepCount} 步</span> : null}
                              <span className="font-mono">{sub.conversationId.slice(0, 8)}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                  <div className="font-medium text-foreground">
                    Schedule & 定时任务 ({snapshot.timers.length})
                  </div>
                  {snapshot.timers.length === 0 ? (
                    <EmptyState message="暂无定时器或后台任务。" messageClassName="text-[11px]" />
                  ) : (
                    <div className="space-y-1.5">
                      {snapshot.timers.map((timer) => (
                        <div
                          key={timer.id}
                          className="space-y-1 rounded border border-border/60 bg-background/70 p-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{timer.label}</span>
                            <TelemetryToneBadge
                              text={
                                timer.status === "completed"
                                  ? "已触发"
                                  : timer.status === "failed"
                                    ? "已取消/异常"
                                    : timer.status === "active"
                                      ? "等待触发"
                                      : "未知"
                              }
                              tone={
                                timer.status === "completed"
                                  ? "good"
                                  : timer.status === "active"
                                    ? "active"
                                    : "neutral"
                              }
                            />
                          </div>
                          {timer.prompt ? (
                            <p className="line-clamp-2 text-[11px] text-muted-foreground">
                              {timer.prompt}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                  <div className="font-medium text-foreground">
                    派发的 BB 子线程 ({snapshot.childThreads.length})
                  </div>
                  {snapshot.childThreads.length === 0 ? (
                    <EmptyState message="尚未调用 BB 子线程协同。" messageClassName="text-[11px]" />
                  ) : (
                    <div className="space-y-1.5">
                      {snapshot.childThreads.map((child) => (
                        <div
                          key={child.threadId}
                          className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background/70 p-2"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">
                                {child.title ?? child.threadId}
                              </span>
                              {child.status ? (
                                <TelemetryToneBadge
                                  text={child.status}
                                  tone={
                                    child.status === "active" || child.status === "starting"
                                      ? "active"
                                      : child.status === "error"
                                        ? "error"
                                        : "neutral"
                                  }
                                />
                              ) : null}
                              {child.waitTimeoutCount > 0 ? (
                                <TelemetryToneBadge
                                  text={`wait 超时 ×${child.waitTimeoutCount}`}
                                  tone="warn"
                                />
                              ) : null}
                            </div>
                            <div className="text-[10px] text-muted-foreground">
                              <span className="font-mono">{child.threadId}</span>
                              {" · "}spawn {child.spawnCount} / wait {child.waitCount}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => navigate.toThread(child.threadId)}
                              className="h-auto bg-card px-2 py-0.5 text-[11px] font-normal shadow-none"
                            >
                              打开
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => navigate.toThread(child.threadId, { split: true })}
                              className="h-auto bg-card px-2 py-0.5 text-[11px] font-normal text-muted-foreground shadow-none hover:text-foreground"
                            >
                              分屏
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {snapshot.messages.length > 0 ? (
                  <Card className="space-y-1.5 rounded-md bg-card/60 p-3 shadow-none">
                    <div className="font-medium text-foreground">
                      Agent 间消息记录 ({snapshot.messages.length})
                    </div>
                    <div className="space-y-1.5">
                      {snapshot.messages.map((msg) => (
                        <div
                          key={msg.id}
                          className="rounded border border-border/60 bg-background/70 p-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2 text-foreground">
                            <span className="min-w-0 truncate font-medium">{msg.sender}</span>
                            {msg.title ? (
                              <span className="max-w-[50%] shrink-0 truncate text-[10px] text-muted-foreground">
                                {msg.title}
                              </span>
                            ) : null}
                          </div>
                          {msg.preview ? (
                            <p className="mt-0.5 line-clamp-2 text-muted-foreground">{msg.preview}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </Card>
                ) : null}
              </TabsContent>
            </div>
          </ScrollArea>
        </Tabs>

        {activeLightboxItem ? (
          <ImageLightbox
            isOpen={true}
            imageAlt={activeLightboxItem.name}
            imageSrc={lightboxSrc}
            title={activeLightboxItem.name}
            hasMultipleImages={imageArtifacts.length > 1}
            navigationStatus={
              imageArtifacts.length > 1 && lightboxIndex !== null
                ? `${lightboxIndex + 1} / ${imageArtifacts.length}`
                : undefined
            }
            onClose={() => setLightboxIndex(null)}
            onPrevious={
              lightboxIndex !== null && lightboxIndex > 0
                ? () => setLightboxIndex(lightboxIndex - 1)
                : undefined
            }
            onNext={
              lightboxIndex !== null && lightboxIndex < imageArtifacts.length - 1
                ? () => setLightboxIndex(lightboxIndex + 1)
                : undefined
            }
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}
