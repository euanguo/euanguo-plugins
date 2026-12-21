import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { useBbContext, useBbNavigate, type ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import type { DebtRecord, ReviewFindingRecord } from "../../belay-core/domain/index.ts";
import {
  SESSION_STATUS_LABELS,
  deriveHeadSha,
  deriveProtectedViolations,
  filterSessionsByPaths,
  selectThreadSessions,
} from "../../hooks/cockpit-logic.ts";
import {
  useBelayActions,
  useBelayCatalog,
  useBelayPolicy,
  useBelaySessionDetail,
  useBelaySessions,
} from "../../hooks/use-belay-data.ts";
import { SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, projectById } from "../ui/catalog-pickers.tsx";
import { ActionErrorBanner } from "./ActionErrorBanner.tsx";
import { AuditStatusBanner } from "./AuditStatusBanner.tsx";
import { EvidenceSections } from "./EvidenceSections.tsx";
import { ScenariosAndDebtPanel } from "./ScenariosAndDebtPanel.tsx";
import {
  AddScenarioDialog,
  SignoffDialog,
  WaiveDebtDialog,
  WaiveFindingDialog,
} from "./WaiveAndSignoffDialogs.tsx";

/** 360px Thread Cockpit sidebar sharing evidence & contract panels with the Full Workbench. */

export function SessionThreadTab({ threadId }: ExperimentalThreadTabProps) {
  const navigate = useBbNavigate();
  const bbContext = useBbContext();
  const [scopeMode, setScopeMode] = useState<"thread" | "all">("thread");
  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null);
  const [waiveTarget, setWaiveTarget] = useState<ReviewFindingRecord | null>(null);
  const [waiveDebtTarget, setWaiveDebtTarget] = useState<DebtRecord | null>(null);
  const [signoffOpen, setSignoffOpen] = useState(false);
  const [addScenarioOpen, setAddScenarioOpen] = useState(false);

  const sessionsQuery = useBelaySessions({ limit: 100 });
  const catalog = useBelayCatalog(
    { ...(bbContext.projectId ? { projectId: bbContext.projectId } : {}), sections: ["projects"] },
  );
  const sessions = sessionsQuery.data?.sessions ?? [];
  const projectPaths = useMemo(() => {
    const project = projectById(catalog.data?.projects ?? [], bbContext.projectId);
    if (!project) return null;
    const paths = [project.defaultPath, ...project.environments.map((e) => e.path)].filter(
      (p): p is string => typeof p === "string" && p.length > 0,
    );
    return paths.length > 0 ? [...new Set(paths)] : null;
  }, [catalog.data?.projects, bbContext.projectId]);

  const projectSessions = useMemo(() => {
    const byPaths = filterSessionsByPaths(sessions, projectPaths);
    if (!bbContext.projectId) return byPaths;
    return byPaths.filter((s) => s.projectId === null || s.projectId === bbContext.projectId);
  }, [sessions, projectPaths, bbContext.projectId]);
  const threadMatches = useMemo(() => selectThreadSessions(sessions, threadId), [sessions, threadId]);
  const scopedSessions = useMemo(
    () => (threadMatches.length > 0 ? threadMatches : projectSessions),
    [threadMatches, projectSessions],
  );
  const threadSession = useMemo(
    () =>
      (pickedSessionId ? scopedSessions.find((s) => s.sessionId === pickedSessionId) : undefined) ??
      scopedSessions[0] ??
      null,
    [pickedSessionId, scopedSessions],
  );
  const activeSessionId =
    scopeMode === "thread"
      ? threadSession?.sessionId ?? null
      : (pickedSessionId && projectSessions.some((s) => s.sessionId === pickedSessionId)
          ? pickedSessionId
          : null) ??
        threadSession?.sessionId ??
        projectSessions[0]?.sessionId ??
        null;
  const switcherSessions = scopeMode === "all" ? projectSessions : scopedSessions;

  const detailQuery = useBelaySessionDetail(activeSessionId);
  const detail = detailQuery.data ?? null;
  const policyQuery = useBelayPolicy(detail?.meta.projectId ?? bbContext.projectId);
  const actions = useBelayActions();
  const headSha = detail ? deriveHeadSha(detail) : null;
  const protectedViolations = detail ? deriveProtectedViolations(detail) : 0;
  const anyDialogOpen =
    waiveTarget !== null || waiveDebtTarget !== null || signoffOpen || addScenarioOpen;

  const openFullView = () => {
    navigate.toPluginPanel("belay", {
      subPath: activeSessionId ? `session/${activeSessionId}` : "sessions",
    });
  };

  return (
    <div className="belay-root belay-scroll flex h-full min-h-0 min-w-0 flex-col overflow-y-auto">
      <div className="sticky top-0 z-10 shrink-0 space-y-1.5 border-b border-border bg-background/95 p-2.5 backdrop-blur-sm">
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={scopeMode === "thread" ? "secondary" : "ghost"}
              onClick={() => setScopeMode("thread")}
            >
              本线程
            </Button>
            <Button
              type="button"
              size="sm"
              variant={scopeMode === "all" ? "secondary" : "ghost"}
              onClick={() => setScopeMode("all")}
            >
              项目全部
            </Button>
          </div>
          <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={openFullView}>
            完整视图 ↗
          </Button>
        </div>

        {(scopeMode === "all" ? projectSessions.length > 0 : scopedSessions.length > 1) ? (
          <Select value={activeSessionId ?? ""} onValueChange={setPickedSessionId}>
            <SelectTrigger
              aria-label={scopeMode === "all" ? "切换会话" : "切换当前会话"}
              className={SELECT_TRIGGER_CLASS}
            >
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
        {sessionsQuery.error ? (
          <EmptyState message={sessionsQuery.error} />
        ) : sessionsQuery.loading && sessions.length === 0 ? (
          <EmptyState message="正在读取会话列表…" />
        ) : activeSessionId === null ? (
          <EmptyStatePanel className="space-y-2 text-left">
            <p className="text-xs font-medium text-foreground">
              {scopeMode === "all"
                ? "当前项目还没有关联的 Belay 会话"
                : "当前线程还没有关联的 Belay 会话"}
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              可在输入框按 ⌘⇧B 插入校验配方或原子技能，或让 Agent 调用 belay_session(init) / belay_verify 启动验证。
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
                {detail.meta.playbookId ?? detail.session.targetBranch} · {SESSION_STATUS_LABELS[detail.session.status]}
                {scopeMode === "thread" && threadMatches.length === 0 ? " · 按当前工作区匹配" : ""}
              </p>
            </div>
            <AuditStatusBanner
              audit={detail.audit}
              headSha={headSha}
              baseSha={detail.session.baseSha}
              waveBaseSha={detail.session.waveBaseSha ?? null}
              protectedViolations={protectedViolations}
              signoffRequired={policyQuery.data?.effective.requireSignoff ?? false}
              onRequestSignoff={() => { actions.reset(); setSignoffOpen(true); }}
            />
            <ActionErrorBanner error={anyDialogOpen ? null : actions.error} onDismiss={actions.reset} />
            <ScenariosAndDebtPanel
              sessionId={detail.session.sessionId}
              scenarios={detail.scenarios}
              debts={detail.debts}
              actions={actions}
              onAddScenario={() => { actions.reset(); setAddScenarioOpen(true); }}
              onWaiveDebt={(debt) => { actions.reset(); setWaiveDebtTarget(debt); }}
            />
            <Separator />
            <EvidenceSections
              detail={detail}
              actions={actions}
              onWaive={(finding) => { actions.reset(); setWaiveTarget(finding); }}
              scope="all"
            />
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
          <WaiveDebtDialog
            sessionId={detail.session.sessionId}
            debt={waiveDebtTarget}
            actions={actions}
            onClose={() => setWaiveDebtTarget(null)}
          />
          <SignoffDialog
            sessionId={detail.session.sessionId}
            open={signoffOpen}
            audit={detail.audit}
            headSha={headSha}
            actions={actions}
            onClose={() => setSignoffOpen(false)}
          />
          <AddScenarioDialog
            sessionId={detail.session.sessionId}
            open={addScenarioOpen}
            actions={actions}
            onClose={() => setAddScenarioOpen(false)}
          />
        </>
      ) : null}
    </div>
  );
}
