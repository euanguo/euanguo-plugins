import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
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
import type { WorkspaceMemberRole } from "../../lib/schemas/evolve.ts";
import type { EvolveSection } from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";

interface OverviewViewProps {
  readonly detail: ProjectDetailData;
  readonly onNavigateSection: (section: EvolveSection) => void;
  readonly onSelectProject?: (projectKey: string) => void;
  readonly onRefresh: () => void;
}

function statusBadgeClass(status: string): string {
  if (status === "ready") return "evolve-badge-success border-0";
  if (status === "indexing") return "evolve-badge-info border-0";
  if (status === "error" || status === "unavailable") {
    return "evolve-badge-danger border-0";
  }
  return "";
}

export function OverviewView({
  detail,
  onNavigateSection,
  onSelectProject,
  onRefresh,
}: OverviewViewProps) {
  const rpc = useRpc<EvolveRpcContract>();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { project, worktrees, pendingCandidates, captures } = detail;
  const isComposite = project.topology === "composite-workspace";
  const memberNameByKey = new Map(
    project.members
      .filter((m) => m.effectiveRole !== "muted" && m.enabled)
      .map((m) => [m.memberProjectKey, m.dirName]),
  );

  const handleCodegraph = async (
    targetProjectKey: string,
    worktreeKey: string,
    mode: "sync" | "rebuild",
  ) => {
    setBusyKey(worktreeKey);
    setActionError(null);
    try {
      const res = await rpc.call("indexCodegraph", {
        projectKey: targetProjectKey,
        worktreeKey,
        mode,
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

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="text-xs">{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {/* KPI Metrics Grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card
          className="min-w-0 cursor-pointer transition-colors hover:border-foreground/30"
          onClick={() => onNavigateSection("memory")}
        >
          <CardHeader className="pb-1 pt-3">
            <CardDescription className="truncate text-xs">工作记忆 (MemoryStore)</CardDescription>
            <CardTitle className="text-2xl">{project.memoryCount}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3 text-[11px] text-muted-foreground">
            外置 SQLite + 分词索引
          </CardContent>
        </Card>

        <Card
          className="min-w-0 cursor-pointer transition-colors hover:border-foreground/30"
          onClick={() => onNavigateSection("wiki")}
        >
          <CardHeader className="pb-1 pt-3">
            <CardDescription className="truncate text-xs">外置 Wiki 页数</CardDescription>
            <CardTitle className="text-2xl">{project.wikiCount}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3 text-[11px] text-muted-foreground">
            Markdown 知识库
          </CardContent>
        </Card>

        <Card
          className="min-w-0 cursor-pointer transition-colors hover:border-foreground/30"
          onClick={() => onNavigateSection("rules")}
        >
          <CardHeader className="pb-1 pt-3">
            <CardDescription className="truncate text-xs">激活 Rule Overlays</CardDescription>
            <CardTitle className="text-2xl">
              {project.activeOverlayCount}
              <span className="ml-1 text-sm font-normal text-muted-foreground">
                /{project.overlayCount}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3 text-[11px] text-muted-foreground">
            零侵入规则注入
          </CardContent>
        </Card>

        <Card
          className="min-w-0 cursor-pointer transition-colors hover:border-foreground/30"
          onClick={() => onNavigateSection("memory")}
        >
          <CardHeader className="pb-1 pt-3">
            <CardDescription className="truncate text-xs">待审 Candidates</CardDescription>
            <CardTitle className="text-2xl">
              <span
                className={
                  project.pendingCandidateCount > 0 ? "evolve-text-warning" : ""
                }
              >
                {project.pendingCandidateCount}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pb-3 text-[11px] text-muted-foreground">
            Closeout 候选池
          </CardContent>
        </Card>

        <Card
          className="col-span-2 min-w-0 cursor-pointer transition-colors hover:border-foreground/30 lg:col-span-1"
          onClick={() => onNavigateSection("sessions")}
        >
          <CardHeader className="pb-1 pt-3">
            <CardDescription className="truncate text-xs">主题 Sessions</CardDescription>
            <CardTitle className="text-2xl">{project.openSessionCount}</CardTitle>
          </CardHeader>
          <CardContent className="pb-3 text-[11px] text-muted-foreground">
            WorkflowStore 会话
          </CardContent>
        </Card>
      </div>

      {/* Federated Members Card for Multi-Repo Composite Workspaces */}
      {isComposite ? (
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <CardTitle className="flex items-center gap-1.5 text-base">
                  <Icon name="Layers" className="size-4 text-primary" />
                  联邦成员仓库 ({project.members.length})
                </CardTitle>
                <CardDescription className="space-y-1 text-xs">
                  <div>
                    按物理拓扑自动发现一级子目录与软链 Git 仓：实体子目录默认为主仓（自动注入长期规则），符号链接默认为参考仓（按需检索不挤占上下文预算）。
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>统一识别键</span>
                    <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                      {project.projectKey}
                    </code>
                    <span>（来源：{project.identitySource}）</span>
                  </div>
                </CardDescription>
              </div>
              <Badge className="evolve-badge-success shrink-0 border-0">
                <Icon name="Lock" className="mr-1 size-3" />
                业务目录 0 写入
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            {project.members.length === 0 ? (
              <EmptyState
                icon="Layers"
                message="该多仓目录当前未探测到一级成员 Git 仓库。"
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
                          <Icon name="FolderGit" className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate font-mono font-medium">{m.dirName}</span>
                          <Pill variant="outline" size="sm">
                            {m.mountKind === "symlink" ? "symlink" : "dir"}
                          </Pill>
                        </div>
                        <Badge
                          variant="outline"
                          className={statusBadgeClass(m.codegraphStatus)}
                        >
                          {m.codegraphStatus}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {m.memberDisplayName}
                          {m.branch ? ` · ${m.branch}` : ""}
                        </span>
                        {!m.enabled ? (
                          <Badge variant="secondary" className="px-1 py-0 text-[10px]">
                            成员未启用
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Select
                          value={m.roleOverride ?? "auto"}
                          disabled={busyKey === `role:${m.dirName}`}
                          onValueChange={(val) => void handleMemberRoleChange(m.dirName, val)}
                        >
                          <SelectTrigger className="h-7 w-40 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent data-bb-plugin="evolve">
                            <SelectItem value="auto">
                              自动 ({m.mountKind === "symlink" ? "参考仓" : "主仓"})
                            </SelectItem>
                            <SelectItem value="primary">主仓 (auto-inject)</SelectItem>
                            <SelectItem value="reference">参考仓 (on-demand)</SelectItem>
                            <SelectItem value="muted">忽略 (muted)</SelectItem>
                          </SelectContent>
                        </Select>
                        <div className="flex items-center gap-1.5">
                          {onSelectProject ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => onSelectProject(m.memberProjectKey)}
                            >
                              进入子仓
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="outline"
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
                        <TableHead>挂载子目录</TableHead>
                        <TableHead>归属子仓 / 分支</TableHead>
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
                              <Icon name="FolderGit" className="size-3.5 text-muted-foreground" />
                              <span className="font-mono text-xs font-medium">{m.dirName}</span>
                              <Pill variant="outline" size="sm">
                                {m.mountKind === "symlink" ? "symlink" : "dir"}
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
                                <Badge variant="secondary" className="px-1 py-0 text-[10px]">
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
                                <SelectItem value="primary">主仓 (auto-inject)</SelectItem>
                                <SelectItem value="reference">参考仓 (on-demand)</SelectItem>
                                <SelectItem value="muted">忽略 (muted)</SelectItem>
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={statusBadgeClass(m.codegraphStatus)}
                            >
                              {m.codegraphStatus}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {onSelectProject ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => onSelectProject(m.memberProjectKey)}
                                >
                                  查看子仓
                                  <Icon name="ArrowRight" className="ml-1 size-3" />
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="outline"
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
                                    busyKey === m.memberWorktreeKey ? "Loading" : "Code"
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
      ) : null}

      {/* Zero-Intrusion Worktree Matrix (single-repo / plain-directory) */}
      {!isComposite ? (
      <Card className="min-w-0">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <CardTitle className="text-base">
                项目 & Worktree 无侵入共享矩阵
              </CardTitle>
              <CardDescription className="space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>统一识别键</span>
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                    {project.projectKey}
                  </code>
                  <span>（来源：{project.identitySource}）</span>
                </div>
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-1.5">
                  <span className="shrink-0">外置根目录：</span>
                  <TruncateStart className="min-w-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/90">
                    {project.evolveRoot}
                  </TruncateStart>
                </div>
              </CardDescription>
            </div>
            <Badge className="evolve-badge-success shrink-0 border-0">
              <Icon name="Lock" className="mr-1 size-3" />
              业务仓 0 文件写入
            </Badge>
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
              {/* Mobile Worktree Cards */}
              <div className="space-y-2 md:hidden">
                {worktrees.map((wt) => (
                  <div
                    key={wt.worktreeKey}
                    className="space-y-2 rounded-md border border-border p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon
                          name="GitBranch"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate font-mono font-medium">
                          {wt.branch ?? "HEAD"}
                        </span>
                        <Pill
                          variant={wt.isMainWorktree ? "secondary" : "outline"}
                          size="sm"
                        >
                          {wt.isMainWorktree ? "主仓" : "Worktree"}
                        </Pill>
                      </div>
                      <Badge
                        variant="outline"
                        className={statusBadgeClass(wt.codegraphStatus)}
                      >
                        {wt.codegraphStatus}
                      </Badge>
                    </div>
                    <TruncateStart className="font-mono text-[11px] text-muted-foreground">
                      {wt.path}
                    </TruncateStart>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-muted-foreground">
                        {wt.codegraphNodeCount > 0
                          ? `${wt.codegraphFileCount} 文件 / ${wt.codegraphNodeCount} 符号`
                          : "尚未建立外部图谱"}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyKey === wt.worktreeKey}
                        onClick={() =>
                          handleCodegraph(project.projectKey, wt.worktreeKey, "sync")
                        }
                      >
                        <Icon
                          name={busyKey === wt.worktreeKey ? "Loading" : "Code"}
                          className={
                            busyKey === wt.worktreeKey
                              ? "mr-1 size-3 animate-spin"
                              : "mr-1 size-3"
                          }
                        />
                        增量建图
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>分支 / 角色</TableHead>
                      <TableHead>工作树路径</TableHead>
                      <TableHead>CodeGraph 沙盒状态</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {worktrees.map((wt) => (
                      <TableRow key={wt.worktreeKey}>
                        <TableCell className="whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Icon name="GitBranch" className="size-3.5 text-muted-foreground" />
                            <span className="font-mono text-xs font-medium">
                              {wt.branch ?? "HEAD"}
                            </span>
                            {wt.isMainWorktree ? (
                              <Pill variant="secondary" size="sm">
                                主仓
                              </Pill>
                            ) : (
                              <Pill variant="outline" size="sm">
                                Worktree
                              </Pill>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-[260px]">
                          <TruncateStart className="font-mono text-xs text-muted-foreground">
                            {wt.path}
                          </TruncateStart>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Badge
                              variant="outline"
                              className={statusBadgeClass(wt.codegraphStatus)}
                            >
                              {wt.codegraphStatus}
                            </Badge>
                            {wt.codegraphNodeCount > 0 ? (
                              <span className="text-xs text-muted-foreground">
                                {wt.codegraphFileCount} 文件 / {wt.codegraphNodeCount} 符号
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyKey === wt.worktreeKey}
                            onClick={() =>
                              handleCodegraph(project.projectKey, wt.worktreeKey, "sync")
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
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      ) : null}

      {/* Pending Candidates & Captures Two-Column Row */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">待审 Candidate 快速审批</CardTitle>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onNavigateSection("memory")}
              >
                全部 ({pendingCandidates.length})
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {pendingCandidates.length === 0 ? (
              <EmptyState
                icon="Check"
                message="当前没有待审候选项；对话结束或触发 Closeout 后会自动汇聚到这里。"
              />
            ) : (
              pendingCandidates.slice(0, 4).map((cand) => (
                <div
                  key={cand.id}
                  className="space-y-2 rounded-md border border-border p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px]">
                          {cand.kind}
                        </Badge>
                        {cand.suggestedTargetProjectKey &&
                        memberNameByKey.has(cand.suggestedTargetProjectKey) ? (
                          <Badge
                            variant="outline"
                            className="evolve-badge-info border-0 text-[10px]"
                          >
                            回流 → {memberNameByKey.get(cand.suggestedTargetProjectKey)}
                          </Badge>
                        ) : null}
                        <span className="truncate text-sm font-medium">
                          {cand.title}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {cand.content}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="default"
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
                      disabled={busyKey === cand.id}
                      onClick={() =>
                        handleCandidate(
                          cand.id,
                          "promote_overlay",
                          cand.suggestedTargetProjectKey,
                        )
                      }
                    >
                      升格为规则 Overlay
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyKey === cand.id}
                      onClick={() =>
                        handleCandidate(
                          cand.id,
                          "promote_wiki",
                          cand.suggestedTargetProjectKey,
                        )
                      }
                    >
                      写入 Wiki
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyKey === cand.id}
                      onClick={() => handleCandidate(cand.id, "reject")}
                    >
                      忽略
                    </Button>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">最近 Closeout 捕获记录</CardTitle>
            <CardDescription className="text-xs">
              线程空闲 / 归档时轻量捕获，按需触发模型提炼
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {captures.length === 0 ? (
              <EmptyState
                icon="Clock"
                message="暂无捕获记录。可在任意线程结束一轮对话或右侧 Evolve Tab 点击立即提炼。"
              />
            ) : (
              captures.slice(0, 6).map((cap) => (
                <div
                  key={cap.id}
                  className="flex items-center justify-between gap-2 rounded border border-border/70 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {cap.threadTitle || cap.threadId}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {cap.summary}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={
                        cap.extractedWithModel ? "evolve-badge-info border-0" : ""
                      }
                    >
                      {cap.extractedWithModel ? "模型提炼" : "轻量捕获"}
                    </Badge>
                    {cap.candidateCount > 0 ? (
                      <Pill variant="secondary" size="sm">
                        +{cap.candidateCount} 候选
                      </Pill>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
