import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { useBbNavigate, type ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import type { FindingState } from "../../lib/domain-types.ts";
import { SESSION_STATUS_LABELS, selectThreadSessions } from "../../hooks/cockpit-logic.ts";
import {
  useWorkflowActions, useWorkflowSessionDetail, useWorkflowSessions,
} from "../../hooks/use-workflow-data.ts";
import { SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS } from "../ui/catalog-pickers.tsx";
import { AuditStatusBanner } from "./AuditStatusBanner.tsx";
import { EvidenceSections } from "./EvidenceSections.tsx";
import { PhasePipeline } from "./PhasePipeline.tsx";
import { SignoffDialog, WaiveFindingDialog } from "./WaiveAndSignoffDialogs.tsx";
import { WaveLanesPanel } from "./WaveLanesPanel.tsx";

/** 360px Thread Cockpit sidebar sharing evidence blocks with Full Workbench. */

export function SessionThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const navigate = useBbNavigate();
  const [scopeMode, setScopeMode] = useState<"thread" | "all">("thread");
  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null);
  const [waiveTarget, setWaiveTarget] = useState<FindingState | null>(null);
  const [signoffOpen, setSignoffOpen] = useState(false);

  const sessionsQuery = useWorkflowSessions({ limit: 100 });
  const sessions = sessionsQuery.data?.sessions ?? [];
  const threadSessions = useMemo(() => selectThreadSessions(sessions, threadId), [sessions, threadId]);
  const threadSession = useMemo(
    () => (pickedSessionId ? threadSessions.find((s) => s.sessionId === pickedSessionId) : undefined) ?? threadSessions[0] ?? null,
    [pickedSessionId, threadSessions],
  );
  const activeSessionId = scopeMode === "thread"
    ? threadSession?.sessionId ?? null
    : pickedSessionId ?? threadSession?.sessionId ?? sessions[0]?.sessionId ?? null;
  const switcherSessions = scopeMode === "all" ? sessions : threadSessions;

  const detailQuery = useWorkflowSessionDetail(activeSessionId);
  const detail = detailQuery.data ?? null;
  const actions = useWorkflowActions();

  const openFullView = () => {
    navigate.toPluginPanel("workflow-harness", {
      subPath: activeSessionId ? `session/${activeSessionId}` : "sessions",
    });
  };

  return (
    <div className="wh-root wh-scroll flex h-full min-h-0 min-w-0 flex-col overflow-y-auto">
      <div className="sticky top-0 z-10 shrink-0 space-y-1.5 border-b border-border bg-background/95 p-2.5 backdrop-blur-sm">
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <Button type="button" size="sm"
              variant={scopeMode === "thread" ? "secondary" : "ghost"}
              onClick={() => setScopeMode("thread")}>
              本线程
            </Button>
            <Button type="button" size="sm"
              variant={scopeMode === "all" ? "secondary" : "ghost"}
              onClick={() => setScopeMode("all")}>
              项目全部
            </Button>
          </div>
          <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={openFullView}>
            完整视图 ↗
          </Button>
        </div>

        {(scopeMode === "all" ? sessions.length > 0 : threadSessions.length > 1) ? (
          <Select value={activeSessionId ?? ""} onValueChange={setPickedSessionId}>
            <SelectTrigger aria-label={scopeMode === "all" ? "切换会话" : "切换本线程切片"} className={SELECT_TRIGGER_CLASS}>
              <SelectValue placeholder="选择会话" />
            </SelectTrigger>
            <SelectContent className={SELECT_CONTENT_CLASS}>
              {switcherSessions.map((s) => (
                <SelectItem key={s.sessionId} value={s.sessionId}>
                  {s.title} · {SESSION_STATUS_LABELS[s.status]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      <div className="min-w-0 flex-1 space-y-3 p-2.5">
        {sessionsQuery.loading && sessions.length === 0 ? (
          <EmptyState message="正在读取会话列表…" />
        ) : sessionsQuery.error ? (
          <EmptyState message={sessionsQuery.error} />
        ) : activeSessionId === null ? (
          <EmptyStatePanel className="space-y-2 text-left">
            <p className="text-xs font-medium text-foreground">当前线程还没有关联的 Workflow 会话</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              可在输入框按 ⌘⇧W 插入 Playbook / Skill Pack，或直接让 Agent 调用 wh_gate / wh_review（会自动创建会话）。
            </p>
          </EmptyStatePanel>
        ) : detailQuery.loading && !detail ? (
          <EmptyState message="正在加载会话驾驶舱…" />
        ) : detailQuery.error && !detail ? (
          <EmptyState message={detailQuery.error} />
        ) : detail ? (
          <>
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-xs font-semibold text-foreground">{detail.session.title}</p>
              <p className="truncate text-[11px] text-muted-foreground">
                {detail.session.playbookId ?? "自由模式"} · {SESSION_STATUS_LABELS[detail.session.status]}
              </p>
            </div>
            <AuditStatusBanner audit={detail.audit} onRequestSignoff={() => setSignoffOpen(true)} />
            <WaveLanesPanel
              lanes={detail.waveLanes ?? []}
              currentSessionId={detail.session.sessionId}
              onSelectSession={(sessionId) => { setScopeMode("all"); setPickedSessionId(sessionId); }}
            />
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-foreground">阶段进度</h3>
              <PhasePipeline phases={detail.phases} layout="vertical" />
            </section>
            <Separator />
            <EvidenceSections detail={detail} actions={actions} onWaive={setWaiveTarget} scope="all" />
          </>
        ) : null}
      </div>

      {detail ? (
        <>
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
        </>
      ) : null}
    </div>
  );
}
