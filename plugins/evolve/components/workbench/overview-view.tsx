import { useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { TruncateStart } from "@bb-ui/truncate-start";
import type { ProjectDetailData } from "../../hooks/use-evolve-data.ts";
import { useEvolveTasks } from "../../hooks/use-evolve-tasks.tsx";
import type { WorkspaceMemberRole } from "../../lib/schemas/evolve.ts";
import {
  codegraphStatusBadgeClass,
  codegraphStatusLabel,
  copyToClipboard,
  formatRelativeTime,
  formatWorktreeLabel,
  getKindMeta,
  parseCandidateWikiRelations,
} from "../../lib/ui/format.ts";
import type { EvolveSection } from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { MemoryTierDistributionBar } from "../charts/evolve-charts.tsx";
import { ExpandableText } from "../ui/expandable-text.tsx";
import type { GovernanceLaunchContext } from "./governance-launch-dialog.tsx";
import { ExternalStorageCard } from "./storage-root-dialog.tsx";

interface OverviewViewProps {
  readonly detail: ProjectDetailData;
  readonly onNavigateSection: (section: EvolveSection) => void;
  readonly onSelectProject?: (projectKey: string) => void;
  readonly onOpenGovernance?: (ctx: GovernanceLaunchContext) => void;
  readonly onOpenStorageDialog?: () => void;
  readonly onRefresh: () => void;
}

export function OverviewView({
  detail,
  onNavigateSection,
  onSelectProject,
  onOpenGovernance,
  onOpenStorageDialog,
  onRefresh,
}: OverviewViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const { runTrackedTask } = useEvolveTasks();
  const navigate = useBbNavigate();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [metaOpen, setMetaOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const {
    project,
    worktrees,
    pendingCandidates,
    captures,
    pendingWikiChangesCount,
    unresolvedConflictsCount,
    effectivePreview,
  } = detail;
  const isComposite = project.topology === "composite-workspace";
  const memberNameByKey = new Map(
    project.members
      .filter((m) => m.effectiveRole !== "muted" && m.enabled)
      .map((m) => [m.memberProjectKey, m.dirName]),
  );

  const handleCopy = async (label: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedField(label);
      setTimeout(() => setCopiedField((prev) => (prev === label ? null : prev)), 1500);
    }
  };

  const handleCodegraph = async (
    targetProjectKey: string,
    worktreeKey: string,
    mode: "sync" | "rebuild",
  ) => {
    setBusyKey(worktreeKey);
    setActionError(null);
    try {
      const res = await runTrackedTask({
        kind: "codegraph",
        title: `增量建图 (${project.displayName})`,
        projectKey: targetProjectKey,
        projectName: project.displayName,
        cancellable: false,
        task: async () => {
          const out = await rpc.call("indexCodegraph", {
            projectKey: targetProjectKey,
            worktreeKey,
            mode,
          });
          return {
            result: out,
            summary: out.ok ? "Worktree CodeGraph 同步完成" : out.error ?? "同步异常",
          };
        },
      });
      if (!res.ok && res.error) setActionError(res.error);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMemberRoleChange = async (dirName: string, nextValue: string) => {
    setBusyKey(`role:${dirName}`);
    setActionError(null);
    try {
      await rpc.call("setWorkspaceMemberRole", {
        workspaceProjectKey: project.projectKey,
        dirName,
        roleOverride:
          nextValue === "auto" ? null : (nextValue as WorkspaceMemberRole),
      });
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCandidate = async (
    candidateId: string,
    action: "approve_memory" | "promote_overlay" | "promote_wiki" | "reject",
    targetProjectKey?: string | null,
  ) => {
    setBusyKey(candidateId);
    setActionError(null);
    try {
      await rpc.call("resolveCandidate", {
        projectKey: project.projectKey,
        candidateId,
        action,
        ...(targetProjectKey &&
        targetProjectKey !== project.projectKey &&
        memberNameByKey.has(targetProjectKey)
          ? { targetProjectKey }
          : {}),
      });
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const governanceAlertsCount = pendingWikiChangesCount + unresolvedConflictsCount;
  const budgetPct = Math.min(
    100,
    Math.round(
      (effectivePreview.injectedChars / Math.max(1, effectivePreview.budgetChars)) *
        100,
    ),
  );

  const metrics: Array<{
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly sub: string;
    readonly toneClass?: string;
    readonly section: EvolveSection;
  }> = [
    {
      key: "pending",
      label: "待审候选",
      value: String(pendingCandidates.length),
      sub: pendingCandidates.length > 0 ? "点击立即分诊" : "队列已清空",
      toneClass: pendingCandidates.length > 0 ? "evolve-text-warning" : undefined,
      section: "memory",
    },
    {
      key: "memory",
      label: "工作记忆",
      value: String(project.memoryCount),
      sub: "活跃条目",
      section: "memory",
    },
    {
      key: "wiki",
      label: "外置 Wiki",
      value: String(project.wikiCount),
      sub:
        pendingWikiChangesCount > 0
          ? `${pendingWikiChangesCount} 份待审草案`
          : "Markdown 百科",
      toneClass: pendingWikiChangesCount > 0 ? "evolve-text-warning" : undefined,
      section: "wiki",
    },
    {
      key: "rules",
      label: "生效规则",
      value: `${project.activeOverlayCount}/${project.overlayCount}`,
      sub: `注入占比 ${budgetPct}%`,
      section: "rules",
    },
    {
      key: "health",
      label: "冲突与治理",
      value: String(governanceAlertsCount),
      sub:
        unresolvedConflictsCount > 0
          ? `${unresolvedConflictsCount} 条待裁决`
          : "遥测与导出",
      toneClass: unresolvedConflictsCount > 0 ? "evolve-text-danger" : undefined,
      section: "health",
    },
    {
      key: "sessions",
      label: "进行中会话",
      value: String(project.openSessionCount),
      sub: `共 ${detail.sessions.length} 个会话`,
      section: "sessions",
    },
  ];

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {/* Compact Actionable Metric Strip (replaces tall uniform KPI cards) */}
      <div className="grid grid-cols-2 divide-x divide-y divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-3 lg:grid-cols-6 lg:divide-y-0">
        {metrics.map((m) => (
          <Button
            key={m.key}
            variant="ghost"
            onClick={() => onNavigateSection(m.section)}
            className="h-auto min-w-0 flex-col items-start justify-between gap-0.5 rounded-none px-3 py-2.5 text-left font-normal hover:bg-accent/40"
          >
            <span className="text-[11px] text-muted-foreground">{m.label}</span>
            <span
              className={`evolve-tabular text-xl font-semibold tracking-tight ${m.toneClass ?? "text-foreground"}`}
            >
              {m.value}
            </span>
            <span className="w-full truncate text-[10px] text-muted-foreground">
              {m.sub}
            </span>
          </Button>
        ))}
      </div>

      {/* Tiered Memory Visualization & Topic Cluster Summary Strip */}
      {(detail.episodicByTier && detail.episodicByTier.total > 0) ||
      detail.topics.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-border bg-card/60 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                记忆分层与主题聚类:
              </span>
              {detail.topics.slice(0, 5).map((t) => (
                <Pill key={t.topic} variant="outline" size="sm">
                  #{t.topic} ({t.total})
                </Pill>
              ))}
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={() => onNavigateSection("memory")}
            >
              管理分层与聚类
              <Icon name="ArrowRight" className="ml-1 size-3" />
            </Button>
          </div>
          {detail.episodicByTier ? (
            <MemoryTierDistributionBar
              compact
              tiers={detail.episodicByTier}
              onSelectTier={() => onNavigateSection("memory")}
            />
          ) : null}
        </div>
      ) : null}

      {/* Action-First Governance Attention Strip */}
      {governanceAlertsCount > 0 ? (
        <div className="evolve-surface-info flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="Info" className="evolve-text-info size-4 shrink-0" />
            <span className="font-medium text-foreground">
              当前有治理项待处理：
            </span>
            {pendingWikiChangesCount > 0 ? (
              <Badge variant="outline" className="evolve-badge-warning border-0">
                {pendingWikiChangesCount} 份 Wiki Diff 草案
              </Badge>
            ) : null}
            {unresolvedConflictsCount > 0 ? (
              <Badge variant="outline" className="evolve-badge-danger border-0">
                {unresolvedConflictsCount} 条知识冲突
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onOpenGovernance ? (
              <Button
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  onOpenGovernance({
                    scopes: ["pending", "health"],
                    title: `Evolve 综合治理 · ${project.displayName}`,
                  })
                }
              >
                <Icon name="Play" className="mr-1 size-3" />
                派发 Agent 协同治理
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              className="h-7 text-xs"
              onClick={() => onNavigateSection("health")}
            >
              前往洞察与治理
              <Icon name="ArrowRight" className="ml-1 size-3" />
            </Button>
          </div>
        </div>
      ) : null}

      {/* Priority Action Queue + Recent Captures (above topology when pending items exist) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <Card className="min-w-0 lg:col-span-7">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold">
                待审候选快处
                {pendingCandidates.length > 0 ? (
                  <span className="evolve-text-warning evolve-tabular ml-1.5 text-xs">
                    ({pendingCandidates.length})
                  </span>
                ) : null}
              </CardTitle>
              <div className="flex items-center gap-1">
                {onOpenGovernance ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() =>
                      onOpenGovernance({
                        scopes: ["pending", "consolidate"],
                        title: `Agent 协同分诊 · ${project.displayName}`,
                      })
                    }
                  >
                    <Icon name="Play" className="mr-1 size-3" />
                    Agent 分诊
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => onNavigateSection("memory")}
                >
                  进入批量分诊
                  <Icon name="ArrowRight" className="ml-1 size-3" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {pendingCandidates.length === 0 ? (
              <EmptyState
                icon="Check"
                message="待审队列已清空，暂无需要审批的候选知识。"
              />
            ) : (
              pendingCandidates.slice(0, 4).map((cand) => {
                const kindMeta = getKindMeta(cand.kind);
                const wikiRelations = parseCandidateWikiRelations(cand.evidence);
                const targetName =
                  cand.suggestedTargetProjectKey &&
                  memberNameByKey.has(cand.suggestedTargetProjectKey)
                    ? memberNameByKey.get(cand.suggestedTargetProjectKey)
                    : null;
                return (
                  <div
                    key={cand.id}
                    className="space-y-2 rounded-md border border-border/90 p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant="outline"
                            className={`px-1.5 py-0 text-[10px] ${kindMeta.badgeClass}`}
                          >
                            {kindMeta.shortLabel}
                          </Badge>
                          {wikiRelations.map((rel) => (
                            <Badge
                              key={`${rel.relation}:${rel.entryId}`}
                              variant="outline"
                              className={
                                rel.relation === "conflict"
                                  ? "evolve-badge-danger border-0 px-1.5 py-0 text-[10px]"
                                  : "evolve-badge-warning border-0 px-1.5 py-0 text-[10px]"
                              }
                            >
                              {rel.relation === "conflict" ? "冲突" : "重叠"}: {rel.entryId}
                            </Badge>
                          ))}
                          {targetName ? (
                            <Badge
                              variant="outline"
                              className="evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                            >
                              回流 → {targetName}
                            </Badge>
                          ) : null}
                          <span className="break-words text-xs font-medium text-foreground [overflow-wrap:anywhere]">
                            {cand.title}
                          </span>
                        </div>
                        <ExpandableText
                          text={cand.content}
                          lines={2}
                          className="text-xs leading-relaxed text-muted-foreground"
                        />
                      </div>
                      {cand.threadId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 shrink-0 px-1.5 text-[11px] text-muted-foreground"
                          onClick={() => {
                            if (cand.threadId) {
                              navigate.toThread(cand.threadId, { split: true });
                            }
                          }}
                        >
                          <Icon name="ExternalLink" className="mr-1 size-3" />
                          原线程
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        className="h-7 text-xs"
                        disabled={busyKey === cand.id}
                        onClick={() =>
                          handleCandidate(
                            cand.id,
                            "approve_memory",
                            cand.suggestedTargetProjectKey,
                          )
                        }
                      >
                        批准入记忆
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 text-xs"
                        disabled={busyKey === cand.id}
                        onClick={() =>
                          handleCandidate(
                            cand.id,
                            "promote_overlay",
                            cand.suggestedTargetProjectKey,
                          )
                        }
                      >
                        升格规则
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={busyKey === cand.id}
                        onClick={() =>
                          handleCandidate(
                            cand.id,
                            "promote_wiki",
                            cand.suggestedTargetProjectKey,
                          )
                        }
                      >
                        沉淀 Wiki
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs text-muted-foreground"
                        disabled={busyKey === cand.id}
                        onClick={() => handleCandidate(cand.id, "reject")}
                      >
                        忽略
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 lg:col-span-5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">最近 Closeout 动态</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {captures.length === 0 ? (
              <EmptyState
                icon="Clock"
                message="暂无捕获记录；对话结束或在右侧 Evolve Tab 点击提炼后出现。"
              />
            ) : (
              captures.slice(0, 6).map((cap) => (
                <div
                  key={cap.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          navigate.toThread(cap.threadId, { split: true })
                        }
                        className="h-auto max-w-full justify-start truncate p-0 text-xs font-medium text-foreground hover:bg-transparent hover:underline"
                      >
                        <span className="truncate">
                          {cap.threadTitle || cap.threadId}
                        </span>
                      </Button>
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {cap.summary} · {formatRelativeTime(cap.createdAt)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Badge
                      variant="outline"
                      className={
                        cap.extractedWithModel
                          ? "evolve-badge-info border-0 px-1.5 py-0 text-[10px]"
                          : "px-1.5 py-0 text-[10px]"
                      }
                    >
                      {cap.extractedWithModel ? "模型" : "轻量"}
                    </Badge>
                    {cap.candidateCount > 0 ? (
                      <Pill variant="secondary" size="sm">
                        +{cap.candidateCount}
                      </Pill>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Federated Members OR Worktree Topology Matrix */}
      {isComposite ? (
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                  <Icon name="Layers" className="size-4 text-primary" />
                  联邦成员仓库 ({project.members.length})
                </CardTitle>
                <CardDescription className="text-xs">
                  主仓自动注入长期规则，参考仓按需检索不占预算
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => onNavigateSection("codegraph")}
              >
                打开多仓 CodeGraph
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {project.members.length === 0 ? (
              <EmptyState
                icon="Layers"
                message="当前工作区未探测到一级成员 Git 仓库。"
              />
            ) : (
              <>
                <div className="space-y-2 md:hidden">
                  {project.members.map((m) => (
                    <div
                      key={m.dirName}
                      className="space-y-2 rounded-md border border-border p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Icon
                            name="FolderGit"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="truncate font-mono font-medium">
                            {m.dirName}
                          </span>
                          <Pill variant="outline" size="sm">
                            {m.mountKind}
                          </Pill>
                        </div>
                        <Badge
                          variant="outline"
                          className={codegraphStatusBadgeClass(m.codegraphStatus)}
                        >
                          {codegraphStatusLabel(m.codegraphStatus)}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Select
                          value={m.roleOverride ?? "auto"}
                          disabled={busyKey === `role:${m.dirName}`}
                          onValueChange={(val) =>
                            void handleMemberRoleChange(m.dirName, val)
                          }
                        >
                          <SelectTrigger className="h-7 w-40 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent data-bb-plugin="evolve">
                            <SelectItem value="auto">
                              自动 ({m.mountKind === "symlink" ? "参考仓" : "主仓"})
                            </SelectItem>
                            <SelectItem value="primary">主仓 (自动注入)</SelectItem>
                            <SelectItem value="reference">参考仓 (按需检索)</SelectItem>
                            <SelectItem value="muted">忽略 (不参与)</SelectItem>
                          </SelectContent>
                        </Select>
                        <div className="flex items-center gap-1.5">
                          {onSelectProject ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs"
                              onClick={() => onSelectProject(m.memberProjectKey)}
                            >
                              进入子仓
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={busyKey === m.memberWorktreeKey}
                            onClick={() =>
                              void handleCodegraph(
                                m.memberProjectKey,
                                m.memberWorktreeKey,
                                "sync",
                              )
                            }
                          >
                            建图
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>挂载目录</TableHead>
                        <TableHead>成员仓 / 分支</TableHead>
                        <TableHead>联邦角色</TableHead>
                        <TableHead>CodeGraph</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {project.members.map((m) => (
                        <TableRow key={m.dirName}>
                          <TableCell className="whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <Icon
                                name="FolderGit"
                                className="size-3.5 text-muted-foreground"
                              />
                              <span className="font-mono text-xs font-medium">
                                {m.dirName}
                              </span>
                              <Pill variant="outline" size="sm">
                                {m.mountKind}
                              </Pill>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5 text-xs">
                              <span className="font-medium text-foreground">
                                {m.memberDisplayName}
                              </span>
                              {m.branch ? (
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  · {m.branch}
                                </span>
                              ) : null}
                              {!m.enabled ? (
                                <Badge
                                  variant="secondary"
                                  className="px-1 py-0 text-[10px]"
                                >
                                  未开启
                                </Badge>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Select
                              value={m.roleOverride ?? "auto"}
                              disabled={busyKey === `role:${m.dirName}`}
                              onValueChange={(val) =>
                                void handleMemberRoleChange(m.dirName, val)
                              }
                            >
                              <SelectTrigger className="h-7 w-40 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent data-bb-plugin="evolve">
                                <SelectItem value="auto">
                                  自动 ({m.mountKind === "symlink" ? "参考" : "主仓"})
                                </SelectItem>
                                <SelectItem value="primary">主仓 (自动注入)</SelectItem>
                                <SelectItem value="reference">参考仓 (按需检索)</SelectItem>
                                <SelectItem value="muted">忽略 (不参与)</SelectItem>
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={codegraphStatusBadgeClass(m.codegraphStatus)}
                            >
                              {codegraphStatusLabel(m.codegraphStatus)}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {onSelectProject ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 text-xs"
                                  onClick={() => onSelectProject(m.memberProjectKey)}
                                >
                                  查看子仓
                                  <Icon name="ArrowRight" className="ml-1 size-3" />
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                disabled={busyKey === m.memberWorktreeKey}
                                onClick={() =>
                                  void handleCodegraph(
                                    m.memberProjectKey,
                                    m.memberWorktreeKey,
                                    "sync",
                                  )
                                }
                              >
                                <Icon
                                  name={
                                    busyKey === m.memberWorktreeKey
                                      ? "Loading"
                                      : "Code"
                                  }
                                  className={
                                    busyKey === m.memberWorktreeKey
                                      ? "mr-1 size-3 animate-spin"
                                      : "mr-1 size-3"
                                  }
                                />
                                建图
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold">
                关联 Worktrees ({worktrees.length})
              </CardTitle>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => onNavigateSection("codegraph")}
              >
                符号检索与调用图
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {worktrees.length === 0 ? (
              <EmptyState
                icon="GitBranch"
                message="尚未检测到 Worktree 路径，打开该项目下任意对话即可自动挂载。"
              />
            ) : (
              <>
                <div className="space-y-2 md:hidden">
                  {worktrees.map((wt) => {
                    const wtLabel = formatWorktreeLabel(wt);
                    return (
                      <div
                        key={wt.worktreeKey}
                        className="space-y-1.5 rounded-md border border-border p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <Icon
                              name="GitBranch"
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                            <span className="truncate font-medium">
                              {wtLabel.primary}
                            </span>
                            {wtLabel.hasAlias && wtLabel.branch ? (
                              <span className="truncate font-mono text-[11px] text-muted-foreground">
                                · {wtLabel.branch}
                              </span>
                            ) : null}
                            <Pill
                              variant={wt.isMainWorktree ? "secondary" : "outline"}
                              size="sm"
                            >
                              {wt.isMainWorktree ? "主仓" : "Worktree"}
                            </Pill>
                          </div>
                          <Badge
                            variant="outline"
                            className={codegraphStatusBadgeClass(wt.codegraphStatus)}
                          >
                            {codegraphStatusLabel(wt.codegraphStatus)}
                          </Badge>
                        </div>
                        <TruncateStart className="font-mono text-[11px] text-muted-foreground">
                          {wt.path}
                        </TruncateStart>
                        <div className="flex items-center justify-between gap-2">
                          <span className="evolve-tabular text-[11px] text-muted-foreground">
                            {wt.codegraphNodeCount > 0
                              ? `${wt.codegraphFileCount} 文件 · ${wt.codegraphNodeCount} 符号`
                              : "尚未建图"}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={busyKey === wt.worktreeKey}
                            onClick={() =>
                              handleCodegraph(
                                project.projectKey,
                                wt.worktreeKey,
                                "sync",
                              )
                            }
                          >
                            增量建图
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Worktree / 分支</TableHead>
                        <TableHead>路径</TableHead>
                        <TableHead>CodeGraph</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {worktrees.map((wt) => {
                        const wtLabel = formatWorktreeLabel(wt);
                        return (
                          <TableRow key={wt.worktreeKey}>
                            <TableCell className="whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <Icon
                                  name="GitBranch"
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                />
                                {wtLabel.hasAlias ? (
                                  <>
                                    <span className="text-xs font-medium text-foreground">
                                      {wtLabel.primary}
                                    </span>
                                    <span className="text-muted-foreground">·</span>
                                    <span className="font-mono text-xs text-muted-foreground">
                                      {wtLabel.branch}
                                    </span>
                                  </>
                                ) : (
                                  <span className="font-mono text-xs font-medium">
                                    {wtLabel.primary}
                                  </span>
                                )}
                                <Pill
                                  variant={wt.isMainWorktree ? "secondary" : "outline"}
                                  size="sm"
                                >
                                  {wt.isMainWorktree ? "主仓" : "Worktree"}
                                </Pill>
                              </div>
                            </TableCell>
                          <TableCell className="max-w-[280px]">
                            <TruncateStart className="font-mono text-xs text-muted-foreground">
                              {wt.path}
                            </TruncateStart>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Badge
                                variant="outline"
                                className={codegraphStatusBadgeClass(
                                  wt.codegraphStatus,
                                )}
                              >
                                {codegraphStatusLabel(wt.codegraphStatus)}
                              </Badge>
                              {wt.codegraphNodeCount > 0 ? (
                                <span className="evolve-tabular text-xs text-muted-foreground">
                                  {wt.codegraphFileCount} 文件 /{" "}
                                  {wt.codegraphNodeCount} 符号
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              disabled={busyKey === wt.worktreeKey}
                              onClick={() =>
                                handleCodegraph(
                                  project.projectKey,
                                  wt.worktreeKey,
                                  "sync",
                                )
                              }
                            >
                              <Icon
                                name={
                                  busyKey === wt.worktreeKey ? "Loading" : "Code"
                                }
                                className={
                                  busyKey === wt.worktreeKey
                                    ? "mr-1 size-3 animate-spin"
                                    : "mr-1 size-3"
                                }
                              />
                              增量建图
                            </Button>
                          </TableCell>
                        </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* 6-Slot External Storage Matrix */}
      <ExternalStorageCard
        project={project}
        onConfigure={() => onOpenStorageDialog?.()}
      />

      {/* Collapsible External Storage Metadata (keeps low-frequency technical identifiers compact) */}
      <Collapsible open={metaOpen} onOpenChange={setMetaOpen}>
        <div className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-auto w-full min-w-0 justify-between gap-2 p-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <Icon name="Lock" className="evolve-text-success size-3.5 shrink-0" />
                <span className="shrink-0">外置库标识</span>
                <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/80">
                  {project.projectKey}
                </code>
              </span>
              <Icon
                name={metaOpen ? "ChevronDown" : "ChevronRight"}
                className="size-3.5 shrink-0"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                识别来源：{project.identitySource} · 拓扑：{project.topology}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => void handleCopy("key", project.projectKey)}
              >
                <Icon name="Copy" className="mr-1 size-3" />
                {copiedField === "key" ? "已复制 Key" : "复制 Key"}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TruncateStart className="min-w-0 flex-1 font-mono text-[11px] text-foreground/90">
                {project.evolveRoot}
              </TruncateStart>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 shrink-0 px-2 text-[11px]"
                onClick={() => void handleCopy("root", project.evolveRoot)}
              >
                <Icon name="Copy" className="mr-1 size-3" />
                {copiedField === "root" ? "已复制路径" : "复制路径"}
              </Button>
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    </div>
  );
}
