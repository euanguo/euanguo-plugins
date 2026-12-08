import { useState } from "react";
import {
  experimental_Diff as DiffView,
  experimental_SourceCode as SourceCode,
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
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { TruncateStart } from "@bb-ui/truncate-start";
import {
  type ProjectDetailData,
  useEvolveKnowledgeHealth,
} from "../../hooks/use-evolve-data.ts";
import type { WikiChangeItemDto } from "../../lib/schemas/evolve.ts";
import {
  copyToClipboard,
  formatCompactTargetId,
  formatRelativeTime,
} from "../../lib/ui/format.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ExpandableText } from "../ui/expandable-text.tsx";

interface HealthViewProps {
  readonly detail: ProjectDetailData;
  readonly onNavigateWiki: (pageId: string) => void;
  readonly onNavigateMemory: (memoryId: string) => void;
  readonly onRefresh: () => void;
}

export function HealthView({
  detail,
  onNavigateWiki,
  onNavigateMemory,
  onRefresh,
}: HealthViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { project } = detail;
  const health = useEvolveKnowledgeHealth(project.projectKey, true);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);
  const [showAllLint, setShowAllLint] = useState(false);
  const [exportTarget, setExportTarget] = useState("json");
  const [exportResult, setExportResult] = useState<{
    dryRun: boolean;
    outputPath: string | null;
    summary: string;
    previewText: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const data = health.data;

  const handleSyncLint = async () => {
    setBusyKey("lint");
    setFeedback(null);
    try {
      await health.syncLintAndRefresh();
      onRefresh();
      setFeedback({ tone: "ok", text: "已完成全量知识巡检并同步冲突台账" });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveConflict = async (
    conflictId: string,
    status: "resolved_superseded" | "resolved_merged" | "dismissed",
  ) => {
    setBusyKey(conflictId);
    setFeedback(null);
    try {
      await rpc.call("resolveConflict", {
        projectKey: project.projectKey,
        conflictId,
        status,
        rationale: "Resolved from BB Evolve Workbench",
      });
      health.refresh();
      onRefresh();
      setFeedback({ tone: "ok", text: "已更新冲突裁决状态" });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyProposal = async (change: WikiChangeItemDto) => {
    setBusyKey(change.id);
    setFeedback(null);
    try {
      await rpc.call("applyWikiChange", {
        projectKey: project.projectKey,
        changeId: change.id,
        expectedBaselineSha256: change.beforeSha256,
      });
      setExpandedDiffId(null);
      health.refresh();
      onRefresh();
      setFeedback({ tone: "ok", text: `已应用 Wiki 草案：${change.entry}` });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleExport = async (dryRun: boolean) => {
    setBusyKey(dryRun ? "export-dry" : "export-run");
    setFeedback(null);
    try {
      const res = await rpc.call("exportKnowledge", {
        projectKey: project.projectKey,
        target: exportTarget,
        dryRun,
        includeDeprecated: false,
      });
      setExportResult({
        dryRun: res.dryRun,
        outputPath: res.outputPath,
        summary: res.summary,
        previewText: res.previewText,
      });
      setFeedback({ tone: "ok", text: res.summary });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const jumpToTarget = (targetId: string) => {
    if (targetId.startsWith("entries/") || targetId.includes("/")) {
      onNavigateWiki(targetId);
    } else {
      onNavigateMemory(targetId);
    }
  };

  if (health.loading && !data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (health.error && !data) {
    return (
      <Alert variant="destructive">
        <Icon name="AlertCircle" className="size-4" />
        <AlertTitle>无法加载遥测与健康度数据</AlertTitle>
        <AlertDescription className="text-xs">{health.error}</AlertDescription>
      </Alert>
    );
  }

  if (!data) return null;

  const openConflicts = data.conflicts.filter(
    (c) => c.status === "open" || c.status === "contested",
  );
  const zeroHitRate =
    data.totalQueries > 0
      ? ((data.zeroHitQueriesCount / data.totalQueries) * 100).toFixed(1)
      : "0.0";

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

      {/* Top Health Strip */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="grid min-w-0 flex-1 grid-cols-2 divide-x divide-y divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-4 sm:divide-y-0">
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">检索次数 / 零命中</div>
            <div className="evolve-tabular text-base font-semibold">
              {data.totalQueries}{" "}
              <span className="text-xs font-normal text-muted-foreground">
                ({zeroHitRate}%)
              </span>
            </div>
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">Wiki / 记忆新鲜度</div>
            <div className="evolve-tabular text-base font-semibold">
              {Math.round(data.wikiFreshnessAvg * 100)}% /{" "}
              {Math.round(data.episodicFreshnessAvg * 100)}%
            </div>
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">Lint (P0 / P1 / P2)</div>
            <div className="evolve-tabular text-base font-semibold">
              <span className={data.lintSummary.p0 > 0 ? "evolve-text-danger" : ""}>
                {data.lintSummary.p0}
              </span>
              {" / "}
              <span className={data.lintSummary.p1 > 0 ? "evolve-text-warning" : ""}>
                {data.lintSummary.p1}
              </span>
              {" / "}
              <span>{data.lintSummary.p2}</span>
            </div>
            {(data.lintSummary.episodicTotal ?? 0) > 0 ? (
              <div className="evolve-tabular truncate text-[10px] text-muted-foreground">
                H:{data.lintSummary.episodicHot} · W:{data.lintSummary.episodicWarm} · F:{data.lintSummary.episodicFuzzy} · D:{data.lintSummary.episodicDeep}
              </div>
            ) : null}
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">待审草案 / 冲突</div>
            <div className="evolve-tabular text-base font-semibold">
              <span
                className={
                  data.pendingWikiChanges.length > 0 ? "evolve-text-warning" : ""
                }
              >
                {data.pendingWikiChanges.length}
              </span>
              {" / "}
              <span className={openConflicts.length > 0 ? "evolve-text-danger" : ""}>
                {openConflicts.length}
              </span>
            </div>
          </div>
        </div>

        <Button
          size="sm"
          variant="outline"
          className="h-9 w-full shrink-0 text-xs sm:w-auto"
          disabled={busyKey === "lint" || health.loading}
          onClick={() => void handleSyncLint()}
        >
          <Icon
            name={busyKey === "lint" ? "Loading" : "FolderSync"}
            className={
              busyKey === "lint"
                ? "mr-1.5 size-3.5 animate-spin"
                : "mr-1.5 size-3.5"
            }
          />
          运行巡检并同步冲突
        </Button>
      </div>

      {/* Pending Governed Wiki Diff Proposals */}
      {data.pendingWikiChanges.length > 0 ? (
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              待应用 Wiki 变更草案 ({data.pendingWikiChanges.length})
            </CardTitle>
            <CardDescription className="text-xs">
              所有正式 Wiki 变更均经过基线 SHA-256 校验与 Diff 审核后落盘
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {data.pendingWikiChanges.map((ch) => {
              const isExpanded = expandedDiffId === ch.id;
              return (
                <div
                  key={ch.id}
                  className="space-y-2 rounded-md border border-border p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className="evolve-badge-warning shrink-0 border-0 px-1.5 py-0 text-[10px]"
                      >
                        {ch.operation.toUpperCase()}
                      </Badge>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-auto max-w-full p-0 font-mono text-xs font-medium hover:bg-transparent hover:underline"
                        onClick={() => onNavigateWiki(ch.entry)}
                      >
                        <span className="truncate">{ch.entry}</span>
                      </Button>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {ch.beforeSha256?.slice(0, 8) ?? "new"} →{" "}
                        {ch.afterSha256.slice(0, 8)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() =>
                          setExpandedDiffId(isExpanded ? null : ch.id)
                        }
                      >
                        {isExpanded ? "收起 Diff" : "核对 Diff"}
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 text-xs"
                        disabled={busyKey === ch.id}
                        onClick={() => void handleApplyProposal(ch)}
                      >
                        <Icon name="Check" className="mr-1 size-3" />
                        应用发布
                      </Button>
                    </div>
                  </div>
                  {isExpanded ? (
                    <div className="max-h-72 overflow-auto rounded border border-border bg-background">
                      <DiffView
                        patch={ch.patch}
                        path={`wiki/${ch.entry}.md`}
                        view="unified"
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {/* Unresolved Conflicts Ledger */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold">
            知识冲突裁决台账 ({openConflicts.length} 待处理 / {data.conflicts.length} 总计)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {openConflicts.length === 0 ? (
            <EmptyState
              icon="Check"
              message="当前没有未裁决的知识冲突。"
            />
          ) : (
            openConflicts.map((cf) => (
              <div
                key={cf.conflictId}
                className="flex min-w-0 flex-col gap-2 overflow-hidden rounded-md border border-border p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className="evolve-badge-danger shrink-0 border-0 px-1.5 py-0 text-[10px]"
                    >
                      {cf.relation}
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 max-w-full px-1.5 font-mono text-[10px]"
                      onClick={() => jumpToTarget(cf.leftId)}
                    >
                      <span className="truncate" title={cf.leftId}>
                        {formatCompactTargetId(cf.leftId, 26)}
                      </span>
                    </Button>
                    <span className="shrink-0 text-muted-foreground">vs</span>
                    {cf.rightId ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 max-w-full px-1.5 font-mono text-[10px]"
                        onClick={() => jumpToTarget(cf.rightId)}
                      >
                        <span className="truncate" title={cf.rightId}>
                          {formatCompactTargetId(cf.rightId, 26)}
                        </span>
                      </Button>
                    ) : null}
                  </div>
                  <ExpandableText
                    text={cf.reason}
                    lines={3}
                    className="text-xs text-muted-foreground"
                  />
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 text-xs"
                    disabled={busyKey === cf.conflictId}
                    onClick={() =>
                      void handleResolveConflict(
                        cf.conflictId,
                        "resolved_merged",
                      )
                    }
                  >
                    标为已合并
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={busyKey === cf.conflictId}
                    onClick={() =>
                      void handleResolveConflict(
                        cf.conflictId,
                        "resolved_superseded",
                      )
                    }
                  >
                    标为已取代
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-muted-foreground"
                    disabled={busyKey === cf.conflictId}
                    onClick={() =>
                      void handleResolveConflict(cf.conflictId, "dismissed")
                    }
                  >
                    忽略误报
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Telemetry Hotspots & Lint Findings Two-Column Split */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              查询热点与零命中盲区
            </CardTitle>
            <CardDescription className="text-xs">
              记录真实检索词频与未命中词，指导补充缺失 Wiki 或记忆
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.topQueries.length === 0 ? (
              <EmptyState
                icon="Search"
                message="暂无检索遥测事件；在工作台或右侧 Tab 检索后自动汇聚。"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>检索词</TableHead>
                      <TableHead className="text-right">次数</TableHead>
                      <TableHead className="text-right">零命中</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.topQueries.slice(0, 8).map((q) => (
                      <TableRow key={q.query}>
                        <TableCell className="max-w-[180px] truncate font-mono text-xs sm:max-w-[220px]">
                          {q.query}
                        </TableCell>
                        <TableCell className="evolve-tabular text-right font-mono text-xs">
                          {q.count}
                        </TableCell>
                        <TableCell className="evolve-tabular text-right font-mono text-xs">
                          <span
                            className={
                              q.zeroHits > 0 ? "evolve-text-warning font-medium" : ""
                            }
                          >
                            {q.zeroHits}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {data.zeroHitQueries.length > 0 ? (
              <div className="space-y-1.5 border-t border-border pt-2.5">
                <div className="text-[11px] font-medium text-muted-foreground">
                  高频零命中盲区（建议补齐知识）：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {data.zeroHitQueries.slice(0, 8).map((z) => (
                    <span
                      key={z.query}
                      title={`最近搜索于 ${formatRelativeTime(z.lastSeen)}`}
                    >
                      <Pill variant="outline" size="sm">
                        {z.query} ({z.count})
                      </Pill>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">
              Lint 健康诊断 ({data.lintFindings.length})
            </CardTitle>
            <CardDescription className="text-xs">
              自动检测重复、过期、断链与膨胀条目，点击目标直达修复
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.lintFindings.length === 0 ? (
              <EmptyState icon="Check" message="知识库巡检零告警。" />
            ) : (
              <>
                {(showAllLint
                  ? data.lintFindings
                  : data.lintFindings.slice(0, 10)
                ).map((f) => (
                  <div
                    key={f.id}
                    className="space-y-1 rounded-md border border-border/80 p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={
                          f.severity === "P0"
                            ? "evolve-badge-danger border-0 px-1.5 py-0 text-[10px]"
                            : f.severity === "P1"
                              ? "evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                              : "evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                        }
                      >
                        {f.severity}
                      </Badge>
                      <span className="font-mono text-[11px] font-medium">
                        {f.category}
                      </span>
                      <div className="flex min-w-0 flex-wrap gap-1">
                        {f.targets.slice(0, 3).map((t) => (
                          <Button
                            key={t}
                            size="sm"
                            variant="secondary"
                            className="h-6 max-w-full px-1.5 font-mono text-[10px]"
                            onClick={() => jumpToTarget(t)}
                          >
                            <span className="truncate" title={t}>
                              {formatCompactTargetId(t, 26)}
                            </span>
                          </Button>
                        ))}
                      </div>
                    </div>
                    <ExpandableText
                      text={f.message}
                      lines={3}
                      className="text-[11px] text-muted-foreground"
                    />
                  </div>
                ))}
                {data.lintFindings.length > 10 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-full text-xs text-muted-foreground"
                    onClick={() => setShowAllLint((v) => !v)}
                  >
                    {showAllLint
                      ? "收起部分告警"
                      : `展开全部 ${data.lintFindings.length} 条告警`}
                  </Button>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Extensible Knowledge Export (Safe External Directory Only) */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <CardTitle className="text-sm font-semibold">
                增量知识导出 (evolve-kb-export/1.0)
              </CardTitle>
              <CardDescription className="break-words text-xs">
                先 Dry-Run 预演，正式导出均落在外置 <code className="font-mono">evolveRoot/exports/</code>，绝不写入业务仓
              </CardDescription>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Select value={exportTarget} onValueChange={setExportTarget}>
                <SelectTrigger className="h-8 w-full text-xs sm:w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="evolve">
                  {data.exporters.map((exp) => (
                    <SelectItem key={exp.name} value={exp.name} className="text-xs">
                      {exp.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={busyKey !== null}
                onClick={() => void handleExport(true)}
              >
                {busyKey === "export-dry" ? "预演中..." : "Dry-Run 预演"}
              </Button>
              <Button
                size="sm"
                className="h-8 text-xs"
                disabled={busyKey !== null}
                onClick={() => void handleExport(false)}
              >
                {busyKey === "export-run" ? "导出中..." : "导出至外置目录"}
              </Button>
            </div>
          </div>
        </CardHeader>
        {exportResult ? (
          <CardContent className="space-y-2 pt-1">
            {exportResult.outputPath ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
                <TruncateStart className="min-w-0 flex-1 font-mono text-[11px]">
                  {exportResult.outputPath}
                </TruncateStart>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => {
                    const outPath = exportResult.outputPath;
                    if (!outPath) return;
                    void copyToClipboard(outPath).then((ok) => {
                      if (ok) setFeedback({ tone: "ok", text: "已复制导出路径" });
                    });
                  }}
                >
                  <Icon name="Copy" className="mr-1 size-3" />
                  复制路径
                </Button>
              </div>
            ) : null}
            <div className="max-h-64 overflow-auto rounded border border-border">
              <SourceCode
                content={exportResult.previewText}
                path="export-preview.json"
              />
            </div>
          </CardContent>
        ) : null}
      </Card>
    </div>
  );
}
