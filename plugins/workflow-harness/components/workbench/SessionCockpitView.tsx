import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Pill } from "@bb-ui/pill";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import type { FindingState } from "../../lib/domain-types.ts";
import {
  SESSION_STATUS_BADGE, SESSION_STATUS_LABELS, filterSessions, shortSha,
  type SessionFilterValue,
} from "../../hooks/cockpit-logic.ts";
import {
  useWorkflowActions, useWorkflowSessionDetail, useWorkflowSessions,
} from "../../hooks/use-workflow-data.ts";
import { AuditStatusBanner } from "../cockpit/AuditStatusBanner.tsx";
import { EvidenceSections } from "../cockpit/EvidenceSections.tsx";
import { PhasePipeline } from "../cockpit/PhasePipeline.tsx";
import { WaveLanesPanel } from "../cockpit/WaveLanesPanel.tsx";
import { ConfirmActionDialog, SignoffDialog, WaiveFindingDialog } from "../cockpit/WaiveAndSignoffDialogs.tsx";
import { SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS } from "../ui/catalog-pickers.tsx";

/** Space 1: Full session cockpit with desktop left rail, mobile selector, and tabbed evidence. */

const FILTERS: readonly { id: SessionFilterValue; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "active", label: "进行中" },
  { id: "paused", label: "已暂停" },
  { id: "awaiting_signoff", label: "待签收" },
  { id: "completed", label: "已完成" },
];

export function SessionCockpitView({
  projectId, selectedSessionId, onSelectSession,
}: {
  readonly projectId: string | null;
  readonly selectedSessionId: string | null;
  readonly onSelectSession: (sessionId: string) => void;
}) {
  const [filter, setFilter] = useState<SessionFilterValue>("all");
  const [evidenceTab, setEvidenceTab] = useState<"gates" | "reviews" | "git" | "events">("gates");
  const [waiveTarget, setWaiveTarget] = useState<FindingState | null>(null);
  const [signoffOpen, setSignoffOpen] = useState(false);
  const [finishTarget, setFinishTarget] = useState<"completed" | "abandoned" | null>(null);

  const sessionsQuery = useWorkflowSessions({ ...(projectId ? { projectId } : {}), limit: 100 });
  const visibleSessions = useMemo(
    () => filterSessions(sessionsQuery.data?.sessions ?? [], filter),
    [sessionsQuery.data?.sessions, filter],
  );
  const activeId = useMemo(() => {
    if (selectedSessionId && visibleSessions.some((s) => s.sessionId === selectedSessionId)) {
      return selectedSessionId;
    }
    return selectedSessionId ?? visibleSessions[0]?.sessionId ?? null;
  }, [selectedSessionId, visibleSessions]);

  const detailQuery = useWorkflowSessionDetail(activeId);
  const detail = detailQuery.data ?? null;
  const actions = useWorkflowActions();
  const isTerminal = detail?.session.status === "completed" || detail?.session.status === "abandoned";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 md:flex-row">
      {/* Desktop rail */}
      <aside className="hidden min-h-0 shrink-0 flex-col gap-2 md:flex md:w-64">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((entry) => (
            <Button key={entry.id} type="button" size="sm"
              variant={filter === entry.id ? "secondary" : "ghost"}
              onClick={() => setFilter(entry.id)}>
              {entry.label}
            </Button>
          ))}
        </div>
        <div className="wh-scroll min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
          {sessionsQuery.loading && visibleSessions.length === 0 ? (
            <EmptyState message="正在加载会话…" className="p-2" />
          ) : visibleSessions.length === 0 ? (
            <EmptyState message="没有匹配的会话。" className="p-2" />
          ) : visibleSessions.map((session) => (
            <Button
              key={session.sessionId}
              type="button"
              variant={session.sessionId === activeId ? "secondary" : "ghost"}
              className="h-auto w-full flex-col items-start gap-1 whitespace-normal px-2.5 py-2 text-left"
              onClick={() => onSelectSession(session.sessionId)}
            >
              <span className="line-clamp-2 w-full text-xs font-medium text-foreground">{session.title}</span>
              <span className="flex w-full min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                <Badge variant={SESSION_STATUS_BADGE[session.status]}>{SESSION_STATUS_LABELS[session.status]}</Badge>
                <span className="truncate">{session.playbookId ?? "自由模式"}</span>
              </span>
            </Button>
          ))}
        </div>
      </aside>

      {/* Mobile switcher */}
      <div className="space-y-1.5 md:hidden">
        <div className="flex min-w-0 flex-wrap gap-1">
          {FILTERS.map((entry) => (
            <Button key={entry.id} type="button" size="sm"
              variant={filter === entry.id ? "secondary" : "ghost"}
              onClick={() => setFilter(entry.id)}>
              {entry.label}
            </Button>
          ))}
        </div>
        {visibleSessions.length > 0 ? (
          <Select value={activeId ?? ""} onValueChange={onSelectSession}>
            <SelectTrigger aria-label="选择会话" className={SELECT_TRIGGER_CLASS}>
              <SelectValue placeholder="选择会话" />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {visibleSessions.map((session) => (
                <SelectItem key={session.sessionId} value={session.sessionId}>
                  {session.title} · {SESSION_STATUS_LABELS[session.status]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      {/* Main cockpit panel */}
      <div className="wh-scroll min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto">
        {sessionsQuery.error ? (
          <EmptyState message={sessionsQuery.error} />
        ) : activeId === null ? (
          <EmptyStatePanel className="space-y-1.5 text-left">
            <p className="text-sm font-medium text-foreground">暂无 Workflow 会话</p>
            <p className="text-xs text-muted-foreground">
              在任意线程按 ⌘⇧W 插入 Playbook / Skill Pack，或让 Agent 调用 wh_gate / wh_review 自动创建会话。
            </p>
          </EmptyStatePanel>
        ) : detailQuery.loading && !detail ? (
          <EmptyState message="正在读取会话详情…" />
        ) : detailQuery.error && !detail ? (
          <EmptyState message={detailQuery.error} />
        ) : detail ? (
          <>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-card p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <h2 className="min-w-0 break-words text-sm font-semibold text-foreground">{detail.session.title}</h2>
                  <Badge variant={SESSION_STATUS_BADGE[detail.session.status]}>
                    {SESSION_STATUS_LABELS[detail.session.status]}
                  </Badge>
                  <Pill variant="outline" size="sm">{detail.session.playbookId ?? "自由模式"}</Pill>
                </div>
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  {detail.session.baseBranch} · base {shortSha(detail.session.baseSha)} → head {shortSha(detail.audit.headSha)}
                </p>
              </div>
              {!isTerminal ? (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button type="button" size="sm" variant="outline" disabled={actions.pending !== null}
                    onClick={() => void actions.call("session.finish", { sessionId: detail.session.sessionId, status: "paused" })}>
                    暂停
                  </Button>
                  <Button type="button" size="sm" variant="secondary" disabled={actions.pending !== null}
                    onClick={() => setFinishTarget("completed")}>
                    完成
                  </Button>
                  <Button type="button" size="sm" variant="destructive" disabled={actions.pending !== null}
                    onClick={() => setFinishTarget("abandoned")}>
                    放弃
                  </Button>
                </div>
              ) : null}
            </div>

            <AuditStatusBanner audit={detail.audit} onRequestSignoff={() => setSignoffOpen(true)} />
            <WaveLanesPanel
              lanes={detail.waveLanes ?? []}
              currentSessionId={detail.session.sessionId}
              onSelectSession={onSelectSession}
            />

            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-foreground">阶段流水线</h3>
              <div className="hidden md:block">
                <PhasePipeline phases={detail.phases} layout="horizontal" />
              </div>
              <div className="md:hidden">
                <PhasePipeline phases={detail.phases} layout="vertical" />
              </div>
            </section>

            <Tabs value={evidenceTab} onValueChange={(v) => setEvidenceTab(v as typeof evidenceTab)}>
              <TabsList className="wh-scroll w-full justify-start overflow-x-auto">
                <TabsTrigger value="gates" className="shrink-0">概览与门禁</TabsTrigger>
                <TabsTrigger value="reviews" className="shrink-0">盲审与 Findings</TabsTrigger>
                <TabsTrigger value="git" className="shrink-0">提交与 Worktree</TabsTrigger>
                <TabsTrigger value="events" className="shrink-0">事件流</TabsTrigger>
              </TabsList>
              <TabsContent value="gates" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={setWaiveTarget} scope="gates" />
              </TabsContent>
              <TabsContent value="reviews" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={setWaiveTarget} scope="reviews" />
              </TabsContent>
              <TabsContent value="git" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={setWaiveTarget} scope="git" />
              </TabsContent>
              <TabsContent value="events" className="min-w-0">
                <EvidenceSections detail={detail} actions={actions} onWaive={setWaiveTarget} scope="events" />
              </TabsContent>
            </Tabs>

            <WaiveFindingDialog
              sessionId={detail.session.sessionId}
              finding={waiveTarget}
              actions={actions}
              onClose={() => setWaiveTarget(null)}
            />
            <SignoffDialog
              sessionId={detail.session.sessionId}
              open={signoffOpen}
              audit={detail.audit}
              actions={actions}
              onClose={() => setSignoffOpen(false)}
            />
            <ConfirmActionDialog
              open={finishTarget !== null}
              title={finishTarget === "completed" ? "结束并标记会话已完成" : "放弃此会话"}
              description={finishTarget === "completed"
                ? "确认交付已完成？后续仍可在事件流中查看全部证据。"
                : "确认放弃当前会话？工作树和历史记录会被保留供审计。"}
              confirmLabel={finishTarget === "completed" ? "确认完成" : "确认放弃"}
              pending={actions.pending === "session.finish"}
              onOpenChange={(open) => { if (!open) setFinishTarget(null); }}
              onConfirm={() => {
                if (!finishTarget) return;
                void actions.call("session.finish", {
                  sessionId: detail.session.sessionId,
                  status: finishTarget,
                }).then((ok) => { if (ok) setFinishTarget(null); });
              }}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
