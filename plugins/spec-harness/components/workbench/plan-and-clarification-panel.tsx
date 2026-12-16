import { useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  SETTINGS_CARD_CLASS,
  SettingsListItem,
  SettingsListRows,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import type {
  ClarificationRecord,
  ReviewVoteRecord,
  RunDetail,
  SettledDecisionRecord,
} from "../../lib/schemas.ts";
import {
  DifficultyTierBadge,
  REVIEW_LENS_LABELS,
  TrackBadge,
  WAVE_EXECUTION_MODE_LABELS,
  WaveWorkerTierBadge,
  formatRelativeTime,
} from "../shared/status-badges.tsx";

export interface PlanAndClarificationPanelProps {
  readonly detail: RunDetail;
  readonly busy: string | null;
  readonly onRunAction: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}

function ClarificationItemCard({
  runId,
  item,
  busy,
  onRunAction,
}: {
  readonly runId: string;
  readonly item: ClarificationRecord;
  readonly busy: string | null;
  readonly onRunAction: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [answer, setAnswer] = useState(item.recommendedOption ?? "");
  const [lockDecision, setLockDecision] = useState(true);

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill variant="secondary" size="sm" className="sh-badge-warning">
              实质歧义待拍板
            </Pill>
            <span className="sh-wrap-safe text-sm font-semibold text-foreground">
              {item.question}
            </span>
          </div>
          {item.context ? (
            <p className="sh-wrap-safe text-xs text-muted-foreground">
              已核查上下文：{item.context}
            </p>
          ) : null}
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTime(item.createdAt)}
        </span>
      </div>

      {item.options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {item.options.map((opt) => {
            const selected = answer.trim() === opt.label.trim();
            return (
              <Button
                key={opt.label}
                type="button"
                size="sm"
                variant={selected ? "default" : "outline"}
                onClick={() => setAnswer(opt.label)}
                className="h-auto min-w-0 max-w-full whitespace-normal py-1.5 text-left"
              >
                <span className="sh-wrap-safe">
                  {opt.label}
                  {opt.recommended || opt.label === item.recommendedOption
                    ? " (推荐)"
                    : ""}
                </span>
              </Button>
            );
          })}
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label>你的决策 / 补充说明</Label>
        <Textarea
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder="点击上方推荐选项或直接输入明确裁定..."
          rows={2}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch
            id={`sh-lock-${item.id}`}
            checked={lockDecision}
            onCheckedChange={setLockDecision}
            aria-label="锁定为 Settled Decision"
          />
          <Label
            htmlFor={`sh-lock-${item.id}`}
            className="cursor-pointer text-xs font-normal text-muted-foreground"
          >
            锁定为 Settled Decision（下游 Worker 严禁推翻重问）
          </Label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() =>
              void onRunAction(`dismiss-clr-${item.id}`, () =>
                rpc.call("dismissClarification", {
                  runId,
                  clarificationId: item.id,
                }),
              )
            }
          >
            跳过（自主裁量）
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || !answer.trim()}
            onClick={() =>
              void onRunAction(`answer-clr-${item.id}`, () =>
                rpc.call("answerClarification", {
                  runId,
                  clarificationId: item.id,
                  answer: answer.trim(),
                  lockAsSettledDecision: lockDecision,
                }),
              )
            }
          >
            {busy === `answer-clr-${item.id}`
              ? "提交中..."
              : "确认拍板并唤醒推进"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function PlanAndClarificationPanel({
  detail,
  busy,
  onRunAction,
}: PlanAndClarificationPanelProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectFeedback, setRejectFeedback] = useState("");
  const [approveNote, setApproveNote] = useState("");

  const { run, waves, clarifications } = detail;
  const pendingClarifications = clarifications.filter((c) => c.status === "pending");
  const awaitingPlanApproval =
    run.stage === "plan" &&
    run.planStatus === "draft" &&
    run.status === "waiting_approval";

  if (pendingClarifications.length === 0 && !awaitingPlanApproval) {
    return null;
  }

  return (
    <div className="space-y-3">
      {pendingClarifications.length > 0 ? (
        <Card className="sh-surface-warning">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Icon name="AlertTriangle" className="size-4 shrink-0" />
                  轻量歧义阻断闸门 ({pendingClarifications.length})
                </CardTitle>
                <CardDescription>
                  仅拦截读代码无法查证的实质性需求歧义；拍板后自动唤醒当前线程并沉淀到 Settled Decisions。
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {pendingClarifications.map((item) => (
              <ClarificationItemCard
                key={item.id}
                runId={run.id}
                item={item}
                busy={busy}
                onRunAction={onRunAction}
              />
            ))}
          </CardContent>
        </Card>
      ) : null}

      {awaitingPlanApproval ? (
        <Card className="border-primary/40">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Icon name="GitBranch" className="size-4 shrink-0 text-primary" />
                  Wave DAG 执行计划待审阅 ({waves.length} 个波次)
                </CardTitle>
                <CardDescription>
                  Plan 已通过无环依赖与并行 Scope 冲突校验。请审阅依赖拓扑与文件范围，确认后启动波次实现。
                </CardDescription>
              </div>
              <Pill variant="secondary" size="sm" className="sh-badge-info">
                DAG 校验通过
              </Pill>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {run.planSummary ? (
              <Alert>
                <Icon name="Info" className="size-4" />
                <AlertTitle>规划摘要</AlertTitle>
                <AlertDescription className="sh-wrap-safe">
                  {run.planSummary}
                </AlertDescription>
              </Alert>
            ) : null}

            {run.ephemeralProfile ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground">
                      临时工作流预设（随本 Plan 一次确认）
                    </span>
                    <DifficultyTierBadge tier={run.ephemeralProfile.difficultyTier} />
                    <TrackBadge track={run.track} />
                    <Pill variant="outline" size="sm">
                      {run.ephemeralProfile.source === "plan_agent"
                        ? "Plan 动态规划"
                        : run.ephemeralProfile.source === "parent_chat"
                          ? "主对话预生成"
                          : "人工覆写"}
                    </Pill>
                  </div>
                  {run.ephemeralProfile.profileOverrides.parallelReviewers ? (
                    <Pill variant="outline" size="sm" className="sh-tabular">
                      盲审 {run.ephemeralProfile.profileOverrides.parallelReviewers} 位
                    </Pill>
                  ) : null}
                </div>
                {run.ephemeralProfile.recommendedDirectEdit ? (
                  <Alert className="sh-surface-warning">
                    <Icon name="AlertTriangle" className="size-4" />
                    <AlertDescription className="sh-wrap-safe">
                      强模型判断本次改动仅涉及极小范围（1–2 文件），通常更适合在主对话直接修改并跑测试；若仍希望走完整硬闸门，点击下方批准即可继续。
                    </AlertDescription>
                  </Alert>
                ) : null}
                <p className="sh-wrap-safe text-xs text-muted-foreground">
                  {run.ephemeralProfile.rationale}
                </p>
                {run.ephemeralProfile.difficultySignals.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {run.ephemeralProfile.difficultySignals.map((sig) => (
                      <Pill key={sig} variant="outline" size="sm" className="max-w-full truncate">
                        {sig}
                      </Pill>
                    ))}
                  </div>
                ) : null}
                {run.ephemeralProfile.floorClamps.length > 0 ? (
                  <div className="space-y-1 rounded-md border border-border/80 bg-background/80 p-2 text-xs text-muted-foreground">
                    <div className="font-medium text-foreground">
                      Host 安全底线已自动钳制 ({run.ephemeralProfile.floorClamps.length})
                    </div>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {run.ephemeralProfile.floorClamps.map((clamp) => (
                        <li key={clamp} className="sh-wrap-safe">
                          {clamp}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-2">
              {waves.map((w) => (
                <div
                  key={w.id}
                  className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Pill variant="outline" size="sm" className="font-mono">
                        {w.waveKey || `w${w.seq}`}
                      </Pill>
                      <span className="sh-wrap-safe font-medium text-foreground">
                        {w.title}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <WaveWorkerTierBadge tier={w.workerTier} />
                      <Pill
                        variant="secondary"
                        size="sm"
                        className={
                          w.executionMode === "parallel_slices"
                            ? "sh-badge-info"
                            : w.executionMode === "exclusive_singleton"
                              ? "sh-badge-warning"
                              : undefined
                        }
                      >
                        {WAVE_EXECUTION_MODE_LABELS[w.executionMode]}
                        {w.executionMode === "parallel_slices"
                          ? ` ×${w.maxConcurrency}`
                          : ""}
                      </Pill>
                      {w.dependsOn.length > 0 ? (
                        <Pill variant="outline" size="sm" className="font-mono">
                          依赖: {w.dependsOn.join(", ")}
                        </Pill>
                      ) : (
                        <Pill variant="outline" size="sm">
                          根波次
                        </Pill>
                      )}
                    </div>
                  </div>
                  {w.shapeReason ? (
                    <div className="sh-wrap-safe text-xs text-muted-foreground">
                      分档依据：{w.shapeReason}
                    </div>
                  ) : null}
                  {w.allowedScope.length > 0 ? (
                    <div className="sh-wrap-safe font-mono text-xs text-muted-foreground">
                      Scope: {w.allowedScope.join(", ")}
                    </div>
                  ) : null}
                  {w.taskItems.length > 0 ? (
                    <ul className="space-y-0.5 pl-4 text-xs text-muted-foreground list-disc">
                      {w.taskItems.slice(0, 6).map((t) => (
                        <li key={t} className="sh-wrap-safe">
                          {t}
                        </li>
                      ))}
                      {w.taskItems.length > 6 ? (
                        <li>...其余 {w.taskItems.length - 6} 项任务</li>
                      ) : null}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>

            {rejectOpen ? (
              <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
                <Label>修改意见（将回传给 Planner 重新拆波）</Label>
                <Textarea
                  value={rejectFeedback}
                  onChange={(e) => setRejectFeedback(e.target.value)}
                  placeholder="例如: 请把 DB 迁移和 API 契约合并进 w1 串行波次，w2 和 w3 拆分前端和单测并行..."
                  rows={2}
                />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRejectOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null || rejectFeedback.trim().length < 2}
                    onClick={() =>
                      void onRunAction("reject-plan", async () => {
                        await rpc.call("rejectPlan", {
                          runId: run.id,
                          feedback: rejectFeedback.trim(),
                        });
                        setRejectFeedback("");
                        setRejectOpen(false);
                      })
                    }
                  >
                    {busy === "reject-plan" ? "派发重规划中..." : "确认打回重规划"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Input
                  value={approveNote}
                  onChange={(e) => setApproveNote(e.target.value)}
                  placeholder="批准备注（可选）..."
                  className="sm:max-w-xs"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => setRejectOpen(true)}
                  >
                    打回重规划
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void onRunAction("approve-plan", async () => {
                        await rpc.call("approvePlan", {
                          runId: run.id,
                          ...(approveNote.trim() ? { note: approveNote.trim() } : {}),
                        });
                        setApproveNote("");
                      })
                    }
                  >
                    <Icon name="Play" />
                    {busy === "approve-plan"
                      ? "启动中..."
                      : run.ephemeralProfile
                        ? "批准预设与 DAG 并开始执行"
                        : "批准 DAG 并开始执行"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

export function ReviewPanelVotesCard({
  votes,
}: {
  readonly votes: readonly ReviewVoteRecord[];
}) {
  const navigate = useBbNavigate();
  if (votes.length === 0) return null;

  const latestRound = votes[0]?.reviewRound ?? 1;
  const roundVotes = votes.filter((v) => v.reviewRound === latestRound);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-foreground">
          并行异构盲审面板 · 第 {latestRound} 轮 ({roundVotes.length} 位审查者)
        </div>
        <Pill variant="outline" size="sm">
          全票通过 + GAP != PASS
        </Pill>
      </div>
      <div className={SETTINGS_CARD_CLASS}>
        <SettingsListRows label="并行盲审投票列表">
          {roundVotes.map((v) => (
            <SettingsListItem
              key={v.id}
              title={
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <Pill variant="outline" size="sm">
                    #{v.slotIndex + 1} · {REVIEW_LENS_LABELS[v.lens]}
                  </Pill>
                  {v.incrementalDelta ? (
                    <Pill variant="secondary" size="sm">
                      增量复用 #{v.reuseCount ?? 1}
                    </Pill>
                  ) : null}
                  <span className="sh-wrap-safe">
                    {v.providerId} / {v.model}
                  </span>
                </span>
              }
              badge={
                v.status === "running" ? (
                  <Pill variant="secondary" size="sm" className="sh-badge-info">
                    审查中
                  </Pill>
                ) : v.status === "failed" ? (
                  <Pill variant="secondary" size="sm" className="sh-badge-danger">
                    GAP 失败
                  </Pill>
                ) : v.verdict === "pass" ? (
                  <Pill variant="secondary" size="sm" className="sh-badge-success">
                    PASS
                  </Pill>
                ) : (
                  <Pill variant="secondary" size="sm" className="sh-badge-warning">
                    FAIL ({v.findingsCount})
                  </Pill>
                )
              }
              meta={[`家族: ${v.vendorFamily}`, formatRelativeTime(v.createdAt)]}
              description={
                v.error ? (
                  <span className="sh-wrap-safe text-destructive">{v.error}</span>
                ) : v.summary ? (
                  <span className="sh-wrap-safe">{v.summary}</span>
                ) : undefined
              }
              control={
                v.threadId && !v.threadId.startsWith("failed_spawn_") ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => navigate.toThread(v.threadId)}
                  >
                    <Icon name="ExternalLink" />
                    线程
                  </Button>
                ) : undefined
              }
            />
          ))}
        </SettingsListRows>
      </div>
    </div>
  );
}

export function SettledDecisionsCard({
  runId,
  decisions,
  busy,
  onRunAction,
}: {
  readonly runId: string;
  readonly decisions: readonly SettledDecisionRecord[];
  readonly busy: string | null;
  readonly onRunAction: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const [adding, setAdding] = useState(false);
  const [topic, setTopic] = useState("");
  const [decision, setDecision] = useState("");
  const [rationale, setRationale] = useState("");

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-foreground">
          Settled Decisions 锚定决策 ({decisions.length})
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setAdding((prev) => !prev)}
        >
          <Icon name={adding ? "X" : "Plus"} />
          {adding ? "取消" : "手动锁定决策"}
        </Button>
      </div>

      {adding ? (
        <div className="space-y-2.5 rounded-lg border border-border bg-card p-3.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>决策主题</Label>
              <Input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="例如: 并发写入冲突策略"
              />
            </div>
            <div className="space-y-1">
              <Label>背景理由 (可选)</Label>
              <Input
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="例如: 保持客户端向后兼容"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label>最终裁定内容</Label>
            <Textarea
              value={decision}
              onChange={(e) => setDecision(e.target.value)}
              placeholder="下游 Worker 必须严格遵守，盲审保持独立视角..."
              rows={2}
            />
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || !topic.trim() || !decision.trim()}
              onClick={() =>
                void onRunAction("add-decision", async () => {
                  await rpc.call("addSettledDecision", {
                    runId,
                    topic: topic.trim(),
                    decision: decision.trim(),
                    ...(rationale.trim() ? { rationale: rationale.trim() } : {}),
                  });
                  setTopic("");
                  setDecision("");
                  setRationale("");
                  setAdding(false);
                })
              }
            >
              确认锁定
            </Button>
          </div>
        </div>
      ) : null}

      {decisions.length > 0 ? (
        <div className={SETTINGS_CARD_CLASS}>
          <SettingsListRows label="已锁定决策列表">
            {decisions.map((d) => (
              <SettingsListItem
                key={d.id}
                title={d.topic}
                badge={d.decisionClass}
                meta={[`来源: ${d.source}`, formatRelativeTime(d.createdAt)]}
                description={
                  <span className="sh-wrap-safe text-foreground/90">
                    {d.decision}
                  </span>
                }
              />
            ))}
          </SettingsListRows>
        </div>
      ) : null}
    </div>
  );
}
