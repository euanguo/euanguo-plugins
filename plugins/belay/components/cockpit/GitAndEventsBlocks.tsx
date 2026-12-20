import { useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Pill } from "@bb-ui/pill";
import type { z } from "zod";
import type { BelayWorktreeViewSchema } from "../../lib/bb-domain.ts";
import {
  WORKTREE_STATE_LABELS,
  deriveHeadSha,
  formatTimeShort,
  shortSha,
} from "../../hooks/cockpit-logic.ts";
import type { BelayActionState, BelaySessionDetailView } from "../../hooks/use-belay-data.ts";
import { ConfirmActionDialog } from "./WaiveAndSignoffDialogs.tsx";

/** Checkpoint/rollback, worktree cleanup, local commit ledger, and event stream blocks. */

type BelayWorktreeView = z.infer<typeof BelayWorktreeViewSchema>;

export function GitLedgerBlock({
  detail,
  actions,
}: {
  readonly detail: BelaySessionDetailView;
  readonly actions: BelayActionState;
}) {
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [cleanupTarget, setCleanupTarget] = useState<BelayWorktreeView | null>(null);
  const headSha = deriveHeadSha(detail);
  const hasRollback = Boolean(detail.session.checkpointSha || detail.session.baseSha);
  const activeWorktrees = detail.worktrees.filter((w) => w.status !== "cleaned");
  const isTerminal = detail.session.status === "completed" || detail.session.status === "abandoned";

  return (
    <div className="min-w-0 space-y-2.5">
      <Card className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-2.5">
        <div className="min-w-0 space-y-0.5 text-xs">
          <p className="font-medium text-foreground">检查点与回滚</p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            base {shortSha(detail.session.baseSha)} → cp {shortSha(detail.session.checkpointSha)} → head {shortSha(headSha)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={actions.pending !== null}
            onClick={() => void actions.call("workspace.checkpoint", { sessionId: detail.session.sessionId })}
          >
            保存检查点
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!hasRollback || actions.pending !== null}
            onClick={() => setConfirmRollback(true)}
          >
            回滚
          </Button>
        </div>
      </Card>

      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">Worktrees（{detail.worktrees.length}）</p>
        {detail.worktrees.length === 0 ? (
          <EmptyState message="无隔离 Worktree。" />
        ) : activeWorktrees.length === 0 ? (
          <EmptyState message="全部 Worktree 已清理。" />
        ) : (
          activeWorktrees.map((wt) => (
            <Card key={wt.worktreeId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="truncate text-xs font-medium">{wt.label}</span>
                  <Pill variant="outline" size="sm">
                    {WORKTREE_STATE_LABELS[wt.status]}
                  </Pill>
                  {isTerminal ? <Badge variant="destructive">会话已结束 · 待清理</Badge> : null}
                </div>
                <p className="truncate font-mono text-[11px] text-muted-foreground">{wt.branch}</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={actions.pending !== null}
                onClick={() => setCleanupTarget(wt)}
              >
                清理
              </Button>
            </Card>
          ))
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">本地提交（{detail.commits.length}）</p>
        {detail.commits.length === 0 ? (
          <EmptyState message="尚未记录本地提交。" />
        ) : (
          detail.commits.map((cmt) => (
            <Card key={cmt.commitId} className="min-w-0 space-y-0.5 p-2.5 text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Pill variant="secondary" size="sm">
                  {shortSha(cmt.sha)}
                </Pill>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{cmt.message}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                分支 {cmt.branch} · 变更路径数：{cmt.paths.length || "全部"}
              </p>
            </Card>
          ))
        )}
      </div>

      <ConfirmActionDialog
        open={confirmRollback}
        title="回滚工作树"
        description={`回滚至最新检查点或 base ${shortSha(detail.session.baseSha)}（仅本地 reset）。请确认无未备份改动。`}
        confirmLabel="确认回滚"
        pending={actions.pending === "workspace.rollback"}
        error={actions.error}
        onResetError={actions.reset}
        onOpenChange={setConfirmRollback}
        onConfirm={() => {
          void actions
            .call("workspace.rollback", { sessionId: detail.session.sessionId })
            .then((ok) => { if (ok) setConfirmRollback(false); });
        }}
      />
      <ConfirmActionDialog
        open={cleanupTarget !== null}
        title="清理 Worktree"
        description={`移除隔离工作树「${cleanupTarget?.label ?? ""}」并尝试删除其分支。`}
        confirmLabel="确认清理"
        pending={actions.pending === "workspace.worktree_cleanup"}
        error={actions.error}
        onResetError={actions.reset}
        onOpenChange={(open) => { if (!open) setCleanupTarget(null); }}
        onConfirm={() => {
          if (!cleanupTarget) return;
          void actions
            .call("workspace.worktree_cleanup", {
              sessionId: detail.session.sessionId,
              worktreeId: cleanupTarget.worktreeId,
              deleteBranch: true,
            })
            .then((ok) => { if (ok) setCleanupTarget(null); });
        }}
      />
    </div>
  );
}

export function EventsBlock({ detail }: { readonly detail: BelaySessionDetailView }) {
  if (detail.events.length === 0) return <EmptyState message="暂无事件记录。" />;
  return (
    <div className="min-w-0 space-y-1">
      {detail.events.slice(0, 50).map((evt) => (
        <div
          key={evt.eventId}
          className="flex min-w-0 flex-wrap items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px]"
        >
          <span className="shrink-0 font-mono text-muted-foreground">{formatTimeShort(evt.createdAt)}</span>
          <Pill variant="outline" size="sm">
            {evt.eventType}
          </Pill>
        </div>
      ))}
    </div>
  );
}
