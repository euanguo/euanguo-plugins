import { useEffect, useMemo, useRef, useState } from "react";
import {
  Markdown,
  experimental_Icon as BbIcon,
  experimental_ImageLightbox as ImageLightbox,
  experimental_SourceCode as SourceCode,
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
  useBbNavigate,
  useRpc,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import {
  isNativeSubagentActive,
  isNativeSubagentKilled,
  telemetryRpcContract,
  type ArtifactEntry,
  type ArtifactPreviewResult,
} from "./telemetry-contract.ts";
import {
  countActiveBackgroundItems,
  formatCacheRate,
  formatCompactNumber,
  formatRelativeAge,
  formatShortModelName,
} from "./telemetry-format.ts";
import {
  ARTIFACTS_TAB_REF,
  type ArtifactsTabSection,
  useAntigravityThreadState,
  useAntigravityThreadTelemetry,
} from "./ui-telemetry-hooks.ts";
import { TelemetryToneBadge } from "./ui-telemetry-primitives.tsx";

const VIRTUAL_PLAN_ID = "__plan__";

export function useArtifactsTabVisible({ threadId }: ExperimentalThreadTabProps): boolean {
  const { isAntigravity } = useAntigravityThreadState(threadId);
  return isAntigravity;
}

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
    setPreviews({});
    setSelectedId(null);
    setLightboxIndex(null);
    setPreviewError(null);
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

  const loadPreview = async (item: ArtifactEntry, force = false) => {
    if (!item.relativePath) return;
    const rel = item.relativePath;
    if (!force && previews[rel]?.ok) return;
    setLoadingPath(rel);
    setPreviewError(null);
    try {
      const mode = item.kind === "image" ? "image" : "text";
      const result = await rpc.call("getArtifactPreview", {
        threadId,
        relativePath: rel,
        mode,
      });
      setPreviews((prev) => ({ ...prev, [rel]: result }));
      if (!result.ok && result.error) {
        setPreviewError(result.error);
      }
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingPath((curr) => (curr === rel ? null : curr));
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
      <div className="space-y-3 p-4 text-xs">
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">
          遥测加载失败：{telemetry.error.message}
        </div>
        <button
          type="button"
          onClick={() => void telemetry.refetch()}
          className="rounded border border-border bg-card px-2.5 py-1 text-xs hover:bg-accent"
        >
          重试
        </button>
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
    <div className="flex h-full flex-col bg-background text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5">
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
          ).map((tab) => {
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-background text-foreground ring-1 ring-border/70 shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{tab.label}</span>
                {tab.warn ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => void telemetry.refetch()}
          disabled={telemetry.isFetching}
          className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded border border-border bg-card px-2.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          title="刷新遥测快照"
        >
          {telemetry.isFetching ? "刷新中…" : "刷新"}
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {section === "artifacts" ? (
          <>
            {!snapshot.hostReachable && snapshot.artifacts.length === 0 ? (
              <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                当前未连接到工作区所在主机，或该会话本地 `brain/` 目录尚无交付物记录。
              </div>
            ) : null}

            {snapshot.pendingFeedback ? (
              <div className="space-y-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
                    <BbIcon name="AlertTriangle" className="h-3.5 w-3.5 shrink-0" />
                    <span>等待你确认交付物：{snapshot.pendingFeedback.name}</span>
                  </div>
                  {snapshot.pendingFeedback.relativePath ? (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedId(snapshot.pendingFeedback?.relativePath ?? null)
                      }
                      className="rounded border border-amber-500/40 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-background"
                    >
                      立即查看
                    </button>
                  ) : null}
                </div>
                {snapshot.pendingFeedback.summary ? (
                  <p className="text-[11px] leading-relaxed text-amber-900/80 dark:text-amber-200/80">
                    {snapshot.pendingFeedback.summary}
                  </p>
                ) : null}
              </div>
            ) : null}

            {primaryArtifacts.length === 0 && secondaryArtifacts.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-6 text-center text-muted-foreground">
                暂无 Antigravity 交付物（`implementation_plan.md`、分析报告、图片或步骤产出）
              </div>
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
                            <button
                              type="button"
                              onClick={() => void openLightboxFor(item)}
                              className="inline-flex h-6 items-center justify-center whitespace-nowrap rounded border border-border bg-background px-2 text-[11px] font-medium hover:bg-accent"
                            >
                              看图
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedId(isSelected ? null : item.id)}
                              className="inline-flex h-6 items-center justify-center whitespace-nowrap rounded border border-border bg-background px-2 text-[11px] font-medium hover:bg-accent"
                            >
                              {isSelected ? "收起" : "预览"}
                            </button>
                          )}
                          {item.hostPath && snapshot.hostId ? (
                            <button
                              type="button"
                              onClick={() => openHostFile(item.hostPath)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                              title="在 BB 文件预览中打开"
                            >
                              <BbIcon name="ExternalLink" className="h-3 w-3" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {selectedArtifact ? (
                  <div
                    ref={previewCardRef}
                    className="space-y-2 rounded-md border border-border bg-card p-3"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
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
                          <button
                            type="button"
                            onClick={() => openHostFile(selectedArtifact.hostPath)}
                            className="inline-flex h-6 items-center whitespace-nowrap rounded border border-border bg-background px-2 text-[11px] hover:bg-accent"
                          >
                            用 BB 打开
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setSelectedId(null)}
                          className="inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          关闭
                        </button>
                      </div>
                    </div>

                    {loadingPath && loadingPath === selectedArtifact.relativePath ? (
                      <div className="py-4 text-center text-muted-foreground">正在加载文件内容…</div>
                    ) : previewError ? (
                      <div className="rounded border border-destructive/40 bg-destructive/10 p-2 text-destructive">
                        {previewError}
                      </div>
                    ) : selectedArtifact.kind === "image" &&
                      selectedPreview?.ok &&
                      selectedPreview.content ? (
                      <button
                        type="button"
                        onClick={() => void openLightboxFor(selectedArtifact)}
                        className="block w-full overflow-hidden rounded border border-border bg-background"
                      >
                        <img
                          src={selectedPreview.content}
                          alt={selectedArtifact.name}
                          className="max-h-72 w-full object-contain"
                        />
                      </button>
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
                  </div>
                ) : null}

                {secondaryArtifacts.length > 0 ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowInternalFiles((prev) => !prev)}
                      className="flex w-full items-center justify-between gap-2 rounded border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="truncate">步骤输出与内部文件 ({secondaryArtifacts.length})</span>
                      <span className="shrink-0">{showInternalFiles ? "收起" : "展开"}</span>
                    </button>
                    {showInternalFiles ? (
                      <div className="mt-1.5 space-y-1.5">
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
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(isSelected ? null : item.id)}
                                  className="inline-flex h-6 items-center justify-center whitespace-nowrap rounded border border-border bg-background px-2 text-[11px] hover:bg-accent"
                                >
                                  {isSelected ? "收起" : "查看"}
                                </button>
                                {item.hostPath && snapshot.hostId ? (
                                  <button
                                    type="button"
                                    onClick={() => openHostFile(item.hostPath)}
                                    className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-accent"
                                    title="在 BB 文件预览中打开"
                                  >
                                    <BbIcon name="ExternalLink" className="h-3 w-3" />
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </>
        ) : null}

        {section === "metrics" ? (
          <>
            {usage.activeRetry ? (
              <div className="space-y-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 p-2.5">
                <div className="flex items-center justify-between gap-2 font-medium text-amber-900 dark:text-amber-200">
                  <span className="flex items-center gap-1.5">
                    <BbIcon name="AlertTriangle" className="h-3.5 w-3.5" />
                    API 正在进行第 #{usage.activeRetry.attempt} 次自动重试
                  </span>
                  <span className="text-[10px] opacity-80">
                    {formatRelativeAge(usage.activeRetry.createdAt) ?? `Step ${usage.activeRetry.stepIndex}`}
                  </span>
                </div>
                <p className="break-words text-[11px] leading-relaxed text-amber-900/85 dark:text-amber-200/85">
                  {usage.activeRetry.error}
                </p>
              </div>
            ) : null}

            {usage.recentCrashPath ? (
              <div className="space-y-1.5 rounded-md border border-destructive/35 bg-destructive/10 p-2.5">
                <div className="flex items-center justify-between gap-2 font-medium text-destructive">
                  <span className="flex items-center gap-1.5">
                    <BbIcon name="Bug" className="h-3.5 w-3.5" />
                    关联到近期崩溃记录
                  </span>
                  {snapshot.hostId ? (
                    <button
                      type="button"
                      onClick={() => openHostFile(usage.recentCrashPath)}
                      className="rounded border border-destructive/40 bg-background/80 px-2 py-0.5 text-[11px] text-foreground hover:bg-background"
                    >
                      查看报告
                    </button>
                  ) : null}
                </div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">
                  {usage.recentCrashPath}
                </div>
              </div>
            ) : null}

            <div className="space-y-2.5 rounded-md border border-border bg-card/60 p-3">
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
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full transition-[width] duration-300 ${
                        contextPct >= 85
                          ? "bg-destructive"
                          : contextPct >= 65
                            ? "bg-amber-500"
                            : "bg-emerald-500"
                      }`}
                      style={{ width: `${contextPct}%` }}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {usage.checkpoints.length > 0 ? (
              <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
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
              </div>
            ) : null}

            {usage.cacheDrops.length > 0 ? (
              <div className="space-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/5 p-3">
                <div className="font-medium text-amber-800 dark:text-amber-300">
                  Prefix 缓存骤降记录 ({usage.cacheDrops.length})
                </div>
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
              </div>
            ) : null}

            <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
              <div className="font-medium text-foreground">
                本次会话已加载 Skills ({snapshot.skills.length})
              </div>
              {snapshot.skills.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  尚未识别到 `SKILL.md` 读取记录。
                </div>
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
                        <button
                          type="button"
                          onClick={() => openHostFile(skill.path)}
                          className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded border border-border bg-card px-2 text-[11px] hover:bg-accent"
                        >
                          查看
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}

        {section === "coop" ? (
          <>
            <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
              <div className="font-medium text-foreground">
                Agy 原生 Subagents ({snapshot.subagents.length})
              </div>
              {snapshot.subagents.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">暂无原生 subagent 记录。</div>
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
            </div>

            <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
              <div className="font-medium text-foreground">
                Schedule & 定时任务 ({snapshot.timers.length})
              </div>
              {snapshot.timers.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">暂无定时器或后台任务。</div>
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
            </div>

            <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
              <div className="font-medium text-foreground">
                派发的 BB 子线程 ({snapshot.childThreads.length})
              </div>
              {snapshot.childThreads.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">尚未调用 BB 子线程协同。</div>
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
                        <button
                          type="button"
                          onClick={() => navigate.toThread(child.threadId)}
                          className="rounded border border-border bg-card px-2 py-0.5 text-[11px] hover:bg-accent"
                        >
                          打开
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate.toThread(child.threadId, { split: true })}
                          className="rounded border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          分屏
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {snapshot.messages.length > 0 ? (
              <div className="space-y-1.5 rounded-md border border-border bg-card/60 p-3">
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
              </div>
            ) : null}
          </>
        ) : null}
      </div>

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
  );
}
