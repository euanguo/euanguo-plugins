import { useMemo, useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Skeleton } from "@bb-ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { useHarnessDashboard } from "../../hooks/use-harness-data.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import type { RunSummary } from "../../lib/schemas.ts";
import { HorizontalFadeStrip } from "../shared/horizontal-fade-strip.tsx";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import { ProjectConfigDrawer } from "../shared/project-config-drawer.tsx";
import {
  RUN_STAGE_LABELS,
  RunStatusBadge,
  TrackBadge,
  formatRelativeTime,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";

type SidebarStatusFilter = "all" | "attention" | "active" | "completed";

function isAttentionRun(item: RunSummary): boolean {
  return (
    item.run.status === "blocked" ||
    item.run.status === "waiting_approval" ||
    item.run.status === "failed" ||
    item.pendingAmendments > 0 ||
    item.pendingClarifications > 0 ||
    (item.pendingArbitrations ?? 0) > 0 ||
    (item.pendingP0Waivers ?? 0) > 0 ||
    Boolean(item.awaitingParentOversight) ||
    item.awaitingPlanApproval
  );
}

export function HarnessSidebar({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useHarnessDashboard();
  const navigate = useBbNavigate();
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<SidebarStatusFilter>("all");
  const [newRunOpen, setNewRunOpen] = useState(false);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);
  const [projectConfigTargetBbId, setProjectConfigTargetBbId] = useState<
    string | null
  >(null);

  const selectedRunId = subPath?.replace(/^\/+/, "").split("/")[0] || null;
  const runs = data?.runs ?? [];

  const attentionRuns = useMemo(() => runs.filter(isAttentionRun), [runs]);
  const activeRunsCount = useMemo(
    () =>
      runs.filter(
        (item) =>
          item.run.status === "running" ||
          item.run.status === "waiting_agent" ||
          item.run.status === "paused",
      ).length,
    [runs],
  );
  const completedRunsCount = useMemo(
    () => runs.filter((item) => item.run.status === "completed").length,
    [runs],
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return runs.filter((item) => {
      if (statusFilter === "attention" && !isAttentionRun(item)) return false;
      if (
        statusFilter === "active" &&
        item.run.status !== "running" &&
        item.run.status !== "waiting_agent" &&
        item.run.status !== "paused"
      ) {
        return false;
      }
      if (statusFilter === "completed" && item.run.status !== "completed") {
        return false;
      }
      if (!q) return true;
      return (
        item.run.changeId.toLowerCase().includes(q) ||
        item.run.title.toLowerCase().includes(q) ||
        item.run.projectName.toLowerCase().includes(q) ||
        item.run.stage.toLowerCase().includes(q)
      );
    });
  }, [filter, runs, statusFilter]);

  const activeRunId = selectedRunId ?? runs[0]?.run.id ?? null;

  const openRun = (runId: string) => {
    navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: runId });
  };

  return (
    <TooltipProvider>
      <div
        className="flex h-full min-h-0 flex-col gap-2 text-sm"
        data-bb-plugin="spec-harness"
        data-sh-sidebar=""
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-1.5 px-2.5 pt-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <SpecHarnessMarkGlyph className="size-4 shrink-0 text-primary" />
            <span className="truncate font-semibold text-foreground">
              Spec Harness
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="项目门禁与模型覆盖配置"
                  onClick={() => {
                    setProjectConfigTargetBbId(null);
                    setProjectConfigOpen(true);
                  }}
                  className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                >
                  <Icon name="SlidersHorizontal" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>项目门禁与覆盖配置</TooltipContent>
            </Tooltip>
            {runs.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setNewRunOpen(true)}
                className="shrink-0"
              >
                <Icon name="Plus" />
                新建
              </Button>
            ) : null}
          </div>
        </div>

        {/* Attention Inbox Shortcut */}
        {attentionRuns.length > 0 ? (
          <div className="px-2.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setStatusFilter("attention");
                const first = attentionRuns[0];
                if (first) openRun(first.run.id);
              }}
              className="sh-surface-warning w-full justify-between"
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <Icon name="AlertTriangle" className="size-3.5 shrink-0" />
                <span className="truncate">待处理收件箱</span>
              </span>
              <Pill
                variant="secondary"
                size="sm"
                className="sh-badge-danger sh-tabular"
              >
                {attentionRuns.length}
              </Pill>
            </Button>
          </div>
        ) : null}

        {/* Filter Input + Status Chips */}
        <div className="space-y-2 px-2.5">
          <div className="relative">
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜索变更 / 项目 / 阶段..."
              className={filter ? "pr-9" : undefined}
            />
            {filter ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="清空搜索"
                onClick={() => setFilter("")}
                className={`absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground ${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}`}
              >
                <Icon name="X" />
              </Button>
            ) : null}
          </div>

          {runs.length > 0 ? (
            <HorizontalFadeStrip tone="sidebar">
              <div className="flex w-max items-center gap-1">
                {(
                  [
                    { id: "all", label: `全部 (${runs.length})` },
                    { id: "attention", label: `待处理 (${attentionRuns.length})` },
                    { id: "active", label: `进行中 (${activeRunsCount})` },
                    { id: "completed", label: `已交付 (${completedRunsCount})` },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    variant={statusFilter === item.id ? "secondary" : "ghost"}
                    onClick={() => setStatusFilter(item.id)}
                    className="shrink-0"
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </HorizontalFadeStrip>
          ) : null}
        </div>

        <Separator />

        {/* Runs List */}
        <ScrollArea
          className="min-h-0 w-full flex-1"
          viewportProps={{
            className: "h-full max-h-[calc(100dvh-12rem)] overscroll-contain",
          }}
          data-sh-scroll=""
        >
          <div className="space-y-1.5 px-2.5 pb-2">
            {loading && runs.length === 0 ? (
              <DelayedLoading>
                <div className="space-y-2 py-1">
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-16 w-5/6 rounded-lg" />
                </div>
              </DelayedLoading>
            ) : filtered.length === 0 ? (
              <EmptyStatePanel className="space-y-2.5 py-6">
                <p className="text-xs text-muted-foreground">
                  {runs.length === 0
                    ? "暂无交付 Run。可点击下方启动，或在任意对话输入 @Spec Harness 直接开始。"
                    : "当前筛选条件下没有匹配的交付 Run。"}
                </p>
                {runs.length === 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setNewRunOpen(true)}
                  >
                    <Icon name="Plus" />
                    启动交付
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setFilter("");
                      setStatusFilter("all");
                    }}
                  >
                    重置筛选
                  </Button>
                )}
              </EmptyStatePanel>
            ) : (
              filtered.map((item) => {
                const selected = item.run.id === activeRunId;
                return (
                  <Button
                    key={item.run.id}
                    type="button"
                    variant="ghost"
                    onClick={() => openRun(item.run.id)}
                    className={`flex h-auto w-full flex-col items-stretch justify-start gap-0 whitespace-normal rounded-lg border p-2.5 text-left font-normal ${
                      selected
                        ? "border-primary/40 bg-accent/60 hover:bg-accent/70"
                        : "border-transparent bg-card/40 hover:border-border hover:bg-accent/30"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-sm font-semibold text-foreground">
                        {item.run.changeId}
                      </span>
                      <TrackBadge track={item.run.track} />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate">{item.run.projectName}</span>
                      <span className="shrink-0">
                        {formatRelativeTime(item.run.updatedAt)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <RunStatusBadge status={item.run.status} />
                      <Pill variant="outline" size="sm">
                        {RUN_STAGE_LABELS[item.run.stage]}
                      </Pill>
                      {item.awaitingParentOversight ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-warning"
                        >
                          {item.run.parentOversightStatus === "awaiting_delivery_signoff"
                            ? "待交付终验"
                            : "待架构复核"}
                        </Pill>
                      ) : null}
                      {(item.pendingP0Waivers ?? 0) > 0 ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-danger"
                        >
                          {item.pendingP0Waivers} P0 待确认
                        </Pill>
                      ) : null}
                      {(item.pendingArbitrations ?? 0) > 0 ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-warning"
                        >
                          {item.pendingArbitrations} 待仲裁
                        </Pill>
                      ) : null}
                      {item.openBlockingFindings > 0 ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-danger"
                        >
                          {item.openBlockingFindings} 阻断
                        </Pill>
                      ) : null}
                      {item.pendingAmendments > 0 ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-warning"
                        >
                          {item.pendingAmendments} 待审修订
                        </Pill>
                      ) : null}
                      {item.pendingClarifications > 0 ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-warning"
                        >
                          {item.pendingClarifications} 待澄清
                        </Pill>
                      ) : null}
                      {item.awaitingPlanApproval ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-info"
                        >
                          DAG 待批
                        </Pill>
                      ) : null}
                    </div>
                  </Button>
                );
              })
            )}
          </div>
        </ScrollArea>

        <Separator />
        <div className="flex items-center justify-between px-2.5 pb-2 text-xs text-muted-foreground">
          <span className="sh-tabular">共 {runs.length} 条交付</span>
          <span>仅本地提交</span>
        </div>

        <NewRunDialog
          open={newRunOpen}
          onOpenChange={setNewRunOpen}
          projects={data?.projects ?? []}
          bbProjects={data?.bbProjects ?? []}
          globalCascades={data?.settings.cascades ?? null}
          globalEfficiency={data?.settings.efficiency ?? null}
          p0WaiverPolicy={data?.settings.p0WaiverPolicy ?? "human_ui_only"}
          defaultEntryMode={data?.settings.defaultEntryMode ?? "auto"}
          defaultTrack={data?.settings.defaultTrack ?? "standard"}
          defaultAutoApprovePlan={data?.settings.autoApprovePlan ?? false}
          onSettingsChanged={refresh}
          onOpenProjectConfig={(bbId) => {
            setProjectConfigTargetBbId(bbId);
            setProjectConfigOpen(true);
          }}
          onCreated={(runId) => {
            refresh();
            openRun(runId);
          }}
        />

        <ProjectConfigDrawer
          open={projectConfigOpen}
          onOpenChange={setProjectConfigOpen}
          projects={data?.projects ?? []}
          bbProjects={data?.bbProjects ?? []}
          modelHealth={data?.modelHealth ?? []}
          globalSettings={data?.settings ?? null}
          initialBbProjectId={projectConfigTargetBbId}
          onChanged={refresh}
        />
      </div>
    </TooltipProvider>
  );
}
