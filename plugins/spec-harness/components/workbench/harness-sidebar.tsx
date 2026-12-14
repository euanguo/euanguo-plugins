import { useMemo, useState } from "react";
import {
  type PluginNavPanelProps,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { useHarnessDashboard } from "../../hooks/use-harness-data.ts";
import { SPEC_HARNESS_PANEL_PATH } from "../../lib/realtime-channels.ts";
import { NewRunDialog } from "../shared/new-run-dialog.tsx";
import {
  RUN_STAGE_LABELS,
  RunStatusBadge,
  TrackBadge,
  formatRelativeTime,
} from "../shared/status-badges.tsx";
import { SpecHarnessMarkGlyph } from "../ui/harness-icon.tsx";

export function HarnessSidebar({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useHarnessDashboard();
  const navigate = useBbNavigate();
  const [filter, setFilter] = useState("");
  const [newRunOpen, setNewRunOpen] = useState(false);

  const selectedRunId = subPath?.replace(/^\/+/, "").split("/")[0] || null;
  const runs = data?.runs ?? [];

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (item) =>
        item.run.changeId.toLowerCase().includes(q) ||
        item.run.title.toLowerCase().includes(q) ||
        item.run.projectName.toLowerCase().includes(q) ||
        item.run.stage.toLowerCase().includes(q),
    );
  }, [filter, runs]);

  const activeRunId = selectedRunId ?? runs[0]?.run.id ?? null;

  const openRun = (runId: string) => {
    navigate.toPluginPanel(SPEC_HARNESS_PANEL_PATH, { subPath: runId });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-2 text-xs"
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
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setNewRunOpen(true)}
          className="shrink-0"
        >
          <Icon name="Plus" />
          新建
        </Button>
      </div>

      {/* Filter */}
      <div className="px-2.5">
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="搜索变更 / 项目 / 阶段..."
        />
      </div>

      <Separator />

      {/* Runs List */}
      <ScrollArea
        className="min-h-0 w-full flex-1"
        viewportProps={{
          className: "h-full max-h-[calc(100dvh-10rem)] overscroll-contain",
        }}
        data-sh-scroll=""
      >
        <div className="space-y-1.5 px-2.5 pb-2">
          {loading && runs.length === 0 ? (
            <div className="py-6 text-center text-muted-foreground">
              加载中...
            </div>
          ) : filtered.length === 0 ? (
            <EmptyStatePanel className="py-6 text-xs">
              暂无交付 Run，点击右上角“新建”开始。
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
                    <span className="truncate font-semibold text-foreground">
                      {item.run.changeId}
                    </span>
                    <TrackBadge track={item.run.track} />
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate">{item.run.projectName}</span>
                    <span className="shrink-0">
                      {formatRelativeTime(item.run.updatedAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <RunStatusBadge status={item.run.status} />
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                      {RUN_STAGE_LABELS[item.run.stage]}
                    </Badge>
                    {item.openBlockingFindings > 0 ? (
                      <Badge
                        variant="secondary"
                        className="sh-badge-danger border-0 px-1.5 py-0 text-[10px]"
                      >
                        {item.openBlockingFindings} 阻断
                      </Badge>
                    ) : null}
                    {item.pendingAmendments > 0 ? (
                      <Badge
                        variant="secondary"
                        className="sh-badge-warning border-0 px-1.5 py-0 text-[10px]"
                      >
                        {item.pendingAmendments} 待审修订
                      </Badge>
                    ) : null}
                  </div>
                </Button>
              );
            })
          )}
        </div>
      </ScrollArea>

      <Separator />
      <div className="flex items-center justify-between px-2.5 pb-2 text-[11px] text-muted-foreground">
        <span className="sh-tabular">共 {runs.length} 条交付</span>
        <span>仅本地提交</span>
      </div>

      <NewRunDialog
        open={newRunOpen}
        onOpenChange={setNewRunOpen}
        projects={data?.projects ?? []}
        defaultTrack={data?.settings.defaultTrack ?? "standard"}
        onCreated={(runId) => {
          refresh();
          openRun(runId);
        }}
      />
    </div>
  );
}
