import { useMemo, useState } from "react";
import {
  experimental_showErrorToast,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@bb-ui/card";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Progress } from "@bb-ui/progress";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { cn } from "../../../bb-ui/lib/utils.ts";
import type {
  MachineInfo,
  PeerRepoMatch,
  TransferJobRecord,
  WorktreeInfo,
} from "../../shared/types.ts";
import type { ApprovalPayloadDto } from "../../shared/rpc-contract.ts";
import { ApprovalConfirmDialog } from "../components/ApprovalConfirmDialog.tsx";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import {
  formatBytes,
  formatJobModeLabel,
  formatJobPhaseLabel,
  formatMachineRoleLabel,
  formatMatchStatusLabel,
  formatRelativeOrLocalTime,
  formatRttMs,
  isActiveJobPhase,
  isResumableErrorCategory,
  isResumableJobPhase,
} from "../format.ts";
import {
  useGangwayJobs,
  useGangwayRpc,
  useGangwayTopology,
  useGangwayWorktrees,
} from "../hooks/use-gangway-rpc.ts";
import { MigrateDialog } from "./MigrateDialog.tsx";

function isRepoSynced(repo: PeerRepoMatch): boolean {
  if (repo.status !== "matched" || repo.instances.length < 2) return false;
  const firstSha = repo.instances[0]!.fingerprint.headSha;
  return (
    Boolean(firstSha) &&
    repo.instances.every(
      (inst) =>
        inst.fingerprint.headSha === firstSha && inst.dirtyCount === 0,
    )
  );
}

function estimateJobRate(job: TransferJobRecord): string | null {
  const elapsedSec = Math.max(0, (job.updatedAtMs - job.createdAtMs) / 1000);
  if (elapsedSec < 0.5 || job.wireBytesTransferred <= 0) return null;
  return `${formatBytes(job.wireBytesTransferred / elapsedSec)}/s`;
}

export function MeshPage(_props: PluginNavPanelProps) {
  const rpc = useGangwayRpc();
  const navigate = useBbNavigate();
  const topology = useGangwayTopology({ enabled: true });
  const jobsState = useGangwayJobs({ enabled: true, limit: 100 });
  const worktreesState = useGangwayWorktrees({ enabled: true });

  const [activeTab, setActiveTab] = useState("matrix");
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [migrateRepoKey, setMigrateRepoKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [pendingApproval, setPendingApproval] = useState<{
    readonly payload: ApprovalPayloadDto;
    readonly retry: (approvalRequestId: string) => Promise<void>;
  } | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<unknown>(null);

  const [linkRepo, setLinkRepo] = useState<PeerRepoMatch | null>(null);
  const [linkSelectedIds, setLinkSelectedIds] = useState<string[]>([]);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<unknown>(null);

  const machineMap = useMemo(() => {
    const map = new Map<string, MachineInfo>();
    for (const m of topology.machines) {
      map.set(m.hostId, m);
    }
    return map;
  }, [topology.machines]);

  const sortedRepos = useMemo(() => {
    const copy = [...topology.repos];
    copy.sort((a, b) => {
      const aSynced = isRepoSynced(a) ? 1 : 0;
      const bSynced = isRepoSynced(b) ? 1 : 0;
      if (aSynced !== bSynced) return aSynced - bSynced;
      if (a.status === "ambiguous" && b.status !== "ambiguous") return -1;
      if (b.status === "ambiguous" && a.status !== "ambiguous") return 1;
      return a.repoKey.localeCompare(b.repoKey);
    });
    return copy;
  }, [topology.repos]);

  function handleRefreshAll() {
    void topology.refresh(true);
    void jobsState.refresh(true);
    void worktreesState.refresh(true);
  }

  function openMigrateFor(repoKey: string | null) {
    setMigrateRepoKey(repoKey);
    setMigrateOpen(true);
  }

  function openLinkDialog(repo: PeerRepoMatch) {
    setLinkRepo(repo);
    setLinkError(null);
    const defaults: string[] = [];
    const seenHosts = new Set<string>();
    for (const inst of repo.instances) {
      if (!seenHosts.has(inst.hostId)) {
        seenHosts.add(inst.hostId);
        defaults.push(inst.instanceId);
        if (defaults.length === 2) break;
      }
    }
    setLinkSelectedIds(defaults);
  }

  const linkSelectedDistinctHosts = useMemo(() => {
    if (!linkRepo || linkSelectedIds.length !== 2) return false;
    const hostIds = new Set(
      linkSelectedIds
        .map((id) => linkRepo.instances.find((item) => item.instanceId === id)?.hostId)
        .filter((hostId): hostId is string => Boolean(hostId)),
    );
    return hostIds.size === 2;
  }, [linkRepo, linkSelectedIds]);

  async function handleConfirmManualLink() {
    if (!linkRepo || !linkSelectedDistinctHosts) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const res = await rpc.call("manualRepoLinkSet", {
        action: "link",
        instanceAId: linkSelectedIds[0]!,
        instanceBId: linkSelectedIds[1]!,
      });
      setNotice(res.message);
      setLinkRepo(null);
      await topology.refresh(true);
    } catch (err) {
      setLinkError(err);
    } finally {
      setLinkBusy(false);
    }
  }

  async function handleUnlinkManualRepo(repo: PeerRepoMatch) {
    if (!repo.manualLinkId) return;
    setBusyKey(`unlink:${repo.manualLinkId}`);
    setNotice(null);
    try {
      const res = await rpc.call("manualRepoLinkSet", {
        action: "unlink",
        linkId: repo.manualLinkId,
      });
      setNotice(res.message);
      await topology.refresh(true);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "解除手动配对失败",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function runQuickSync(repo: PeerRepoMatch, approvalRequestId?: string) {
    if (repo.instances.length < 2) return;
    const source =
      repo.instances.find((inst) => machineMap.get(inst.hostId)?.online) ??
      repo.instances[0]!;
    const target =
      repo.instances.find(
        (inst) =>
          inst.hostId !== source.hostId && machineMap.get(inst.hostId)?.online,
      ) ?? repo.instances.find((inst) => inst.hostId !== source.hostId);
    if (!target) return;

    const res = await rpc.call("transferStart", {
      action: "pull",
      sourceHostId: source.hostId,
      sourceRepoPath: source.repoPath,
      targetHostId: target.hostId,
      targetRepoPath: target.repoPath,
      mode: "commits",
      destination: "isolated_ref",
      ...(source.fingerprint.currentBranch
        ? { sourceBranch: source.fingerprint.currentBranch }
        : {}),
      ...(approvalRequestId ? { approvalRequestId } : {}),
    });
    if (res.requiresApproval && res.approval) {
      setApprovalError(null);
      setPendingApproval({
        payload: res.approval.summary,
        retry: (reqId) => runQuickSync(repo, reqId),
      });
      return;
    }
    setPendingApproval(null);
    setNotice(res.message);
    setActiveTab("transfers");
    void jobsState.refresh(true);
  }

  async function handleQuickSync(repo: PeerRepoMatch) {
    setBusyKey(`sync:${repo.repoKey}`);
    setNotice(null);
    try {
      await runQuickSync(repo);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "启动仓库同步失败",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApprovalDecision(
    decision: "approved" | "rejected" | "fallback_isolated",
  ) {
    if (!pendingApproval) return;
    setApprovalBusy(true);
    setApprovalError(null);
    try {
      const resolved = await rpc.call("approvalResolve", {
        requestId: pendingApproval.payload.requestId,
        decision,
      });
      if (decision === "rejected") {
        setPendingApproval(null);
        return;
      }
      if (resolved.outcome !== "approved") {
        const msg = resolved.message || "确认记录已失效，请重新发起操作。";
        setPendingApproval(null);
        setNotice(msg);
        experimental_showErrorToast({
          error: new Error(msg),
          fallbackMessage: msg,
        });
        return;
      }
      await pendingApproval.retry(resolved.requestId);
    } catch (err) {
      setApprovalError(err);
    } finally {
      setApprovalBusy(false);
    }
  }

  async function handleJobControl(jobId: string, action: "resume" | "cancel") {
    setBusyKey(`job:${jobId}:${action}`);
    setNotice(null);
    try {
      const res = await rpc.call("jobControl", { jobId, action });
      setNotice(res.message);
      void jobsState.refresh(true);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: action === "resume" ? "恢复传输失败" : "取消传输失败",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCleanupWorktree(wt: WorktreeInfo) {
    setBusyKey(`wt:${wt.worktreeId}`);
    setNotice(null);
    try {
      const res = await rpc.call("worktreeCleanup", {
        hostId: wt.hostId,
        worktreeId: wt.worktreeId,
        repoPath: wt.repoPath,
        worktreePath: wt.worktreePath,
      });
      setNotice(res.message);
      void worktreesState.refresh(true);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "清理隔离工作树失败",
      });
    } finally {
      setBusyKey(null);
    }
  }

  const hostLabel = (hostId: string) =>
    machineMap.get(hostId)?.label ?? hostId;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h1 className="text-lg font-semibold text-foreground">
            Gangway 仓库拓扑与迁移
          </h1>
          <p className="text-xs text-muted-foreground">
            {topology.scannedAtMs
              ? `上次扫描：${formatRelativeOrLocalTime(topology.scannedAtMs)}`
              : "正在读取已注册设备与仓库拓扑…"}
            {topology.stale ? " · 当前为缓存快照" : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={topology.isRefreshing}
            onClick={handleRefreshAll}
          >
            <Icon
              name="RefreshCw"
              className={cn(
                "size-3.5",
                topology.isRefreshing && "animate-spin",
              )}
              aria-hidden="true"
            />
            <span>刷新</span>
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={topology.machines.length < 2 || topology.repos.length === 0}
            onClick={() => openMigrateFor(null)}
          >
            零 GitHub 迁移
          </Button>
        </div>
      </div>

      {notice ? (
        <Alert>
          <AlertDescription className="text-xs">{notice}</AlertDescription>
        </Alert>
      ) : null}

      {/* Enrolled Machines Strip */}
      <section aria-label="已注册设备" className="space-y-2">
        {topology.isLoading && topology.machines.length === 0 ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : topology.error && topology.machines.length === 0 ? (
          <ErrorRecoveryCard
            error={topology.error}
            onRecover={handleRefreshAll}
          />
        ) : topology.machines.length === 0 ? (
          <EmptyState
            icon="Laptop"
            message="尚未发现已注册设备。请确认 BB 中已接入至少一台工作机。"
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {topology.machines.map((machine) => (
              <Card key={machine.hostId}>
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
                  <CardTitle className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    <Icon
                      name={machine.online ? "Server" : "WifiOff"}
                      className={cn(
                        "size-4 shrink-0",
                        machine.online
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate">{machine.label}</span>
                  </CardTitle>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant="outline">
                      {formatMachineRoleLabel(machine.role)}
                    </Badge>
                    {machine.metered ? (
                      <Badge variant="secondary">计量网络</Badge>
                    ) : null}
                    {!machine.online ? (
                      <Badge variant="outline">离线</Badge>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {machine.online
                      ? `延迟 ${formatRttMs(machine.rttMs)}`
                      : `上次在线 ${formatRelativeOrLocalTime(machine.lastSeenAtMs)}`}
                  </span>
                  <span>
                    {machine.allowedCloneRoots.length > 0
                      ? `${machine.allowedCloneRoots.length} 个允许目录`
                      : topology.defaultAllowedCloneRoots.length > 0
                        ? `沿用全局目录（${topology.defaultAllowedCloneRoots.length} 个）`
                        : "未配置克隆目录"}
                  </span>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Main Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList className="w-fit">
          <TabsTrigger value="matrix">
            仓库×设备矩阵 ({topology.repos.length})
          </TabsTrigger>
          <TabsTrigger value="transfers">
            传输与续传队列 ({jobsState.jobs.length})
          </TabsTrigger>
          <TabsTrigger value="worktrees">
            托管工作树 ({worktreesState.worktrees.length})
          </TabsTrigger>
        </TabsList>

        {/* Repo Matrix */}
        <TabsContent value="matrix" className="min-h-0 flex-1">
          {sortedRepos.length === 0 ? (
            <div className="pt-4">
              <EmptyState
                icon="FolderGit2"
                message="尚未扫描到 Git 仓库，点击右上角刷新重新扫描。"
              />
            </div>
          ) : (
            <div className="mt-2 rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>仓库</TableHead>
                    <TableHead>配对状态</TableHead>
                    {topology.machines.map((machine) => (
                      <TableHead key={machine.hostId}>
                        {machine.label}
                      </TableHead>
                    ))}
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedRepos.map((repo) => {
                    const synced = isRepoSynced(repo);
                    const repoTitle =
                      repo.instances[0]?.displayName ?? repo.repoKey;
                    const primaryAction =
                      repo.status === "matched"
                        ? synced
                          ? "view"
                          : "sync"
                        : repo.status === "unmatched"
                          ? "migrate"
                          : "link";

                    return (
                      <TableRow
                        key={repo.repoKey}
                        className={cn(synced && "text-muted-foreground opacity-75")}
                      >
                        <TableCell className="font-medium">
                          <div className="space-y-0.5">
                            <div className="truncate">{repoTitle}</div>
                            {repo.status === "ambiguous" ? (
                              <div className="text-xs text-amber-600 dark:text-amber-400">
                                {repo.reason}
                              </div>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              repo.status === "ambiguous"
                                ? "secondary"
                                : "outline"
                            }
                          >
                            {formatMatchStatusLabel(repo.status)}
                          </Badge>
                        </TableCell>
                        {topology.machines.map((machine) => {
                          const inst = repo.instances.find(
                            (item) => item.hostId === machine.hostId,
                          );
                          if (!inst) {
                            return (
                              <TableCell
                                key={machine.hostId}
                                className="text-xs text-muted-foreground"
                              >
                                —
                              </TableCell>
                            );
                          }
                          return (
                            <TableCell key={machine.hostId} className="text-xs">
                              <div className="font-mono text-foreground">
                                {inst.fingerprint.currentBranch ?? "HEAD"}
                              </div>
                              <div className="text-muted-foreground">
                                {inst.dirtyCount > 0
                                  ? `${inst.dirtyCount} 未提交`
                                  : "干净"}
                                {inst.fingerprint.isShallow ? " · 浅克隆" : ""}
                                {inst.fingerprint.dietMode ? " · 精简" : ""}
                              </div>
                            </TableCell>
                          );
                        })}
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {repo.manualLinkId ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busyKey === `unlink:${repo.manualLinkId}`}
                                onClick={() => void handleUnlinkManualRepo(repo)}
                              >
                                解除配对
                              </Button>
                            ) : null}
                            {primaryAction === "sync" ? (
                              <Button
                                type="button"
                                variant="default"
                                size="sm"
                                disabled={busyKey === `sync:${repo.repoKey}`}
                                onClick={() => void handleQuickSync(repo)}
                              >
                                同步
                              </Button>
                            ) : primaryAction === "migrate" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={topology.machines.length < 2}
                                onClick={() => openMigrateFor(repo.repoKey)}
                              >
                                迁移到此机
                              </Button>
                            ) : primaryAction === "link" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => openLinkDialog(repo)}
                              >
                                确认配对
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => openMigrateFor(repo.repoKey)}
                              >
                                查看
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        {/* Transfers Queue */}
        <TabsContent value="transfers" className="min-h-0 flex-1">
          {jobsState.error && jobsState.jobs.length === 0 ? (
            <div className="pt-3">
              <ErrorRecoveryCard
                error={jobsState.error}
                onRecover={() => void jobsState.refresh(true)}
              />
            </div>
          ) : jobsState.jobs.length === 0 ? (
            <div className="pt-4">
              <EmptyState
                icon="ArrowRightLeft"
                message="当前没有进行中或历史的跨机传输任务。"
              />
            </div>
          ) : (
            <ScrollArea className="mt-2 max-h-[520px]">
              <div className="space-y-3 pr-2">
                {jobsState.jobs.map((job) => {
                  const pct =
                    job.totalChunks > 0
                      ? Math.round((job.completedChunks / job.totalChunks) * 100)
                      : job.phase === "completed"
                        ? 100
                        : 0;
                  const active = isActiveJobPhase(job.phase);
                  const resumable = isResumableJobPhase(job.phase);
                  const failedResumable =
                    job.phase === "failed" &&
                    isResumableErrorCategory(job.errorCategory) &&
                    job.totalChunks > 0;
                  const failedNeedsSettings =
                    job.phase === "failed" &&
                    (job.errorCategory === "path_outside_root" ||
                      job.errorCategory === "policy_denied");
                  const rate = active ? estimateJobRate(job) : null;

                  return (
                    <Card key={job.jobId}>
                      <CardContent className="space-y-2.5 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                            <span className="font-medium text-foreground">
                              {hostLabel(job.sourceHostId)} →{" "}
                              {hostLabel(job.targetHostId)}
                            </span>
                            <Badge variant="outline">
                              {formatJobPhaseLabel(job.phase)}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {formatJobModeLabel(job.mode)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {resumable ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busyKey === `job:${job.jobId}:resume`}
                                onClick={() =>
                                  void handleJobControl(job.jobId, "resume")
                                }
                              >
                                继续传输
                              </Button>
                            ) : null}
                            {active ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busyKey === `job:${job.jobId}:cancel`}
                                onClick={() =>
                                  void handleJobControl(job.jobId, "cancel")
                                }
                              >
                                取消
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        <Progress value={pct} />

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                          <span>
                            分片 {job.completedChunks}/{job.totalChunks} ({pct}%)
                            · 已传 {formatBytes(job.wireBytesTransferred)}
                            {rate ? ` · ${rate}` : ""}
                          </span>
                          <span>
                            更新于 {formatRelativeOrLocalTime(job.updatedAtMs)}
                          </span>
                        </div>

                        {job.phase === "failed" && job.errorMessage ? (
                          <ErrorRecoveryCard
                            error={job.errorMessage}
                            category={job.errorCategory}
                            onRecover={
                              failedResumable
                                ? () => void handleJobControl(job.jobId, "resume")
                                : failedNeedsSettings
                                  ? () => navigate.experimental_toSettings()
                                  : handleRefreshAll
                            }
                            recoverLabel={
                              failedResumable
                                ? "继续传输"
                                : failedNeedsSettings
                                  ? "查看设置"
                                  : "刷新拓扑"
                            }
                            compact
                          />
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </ScrollArea>
          )}
        </TabsContent>

        {/* Managed Worktrees */}
        <TabsContent value="worktrees" className="min-h-0 flex-1">
          {worktreesState.error && worktreesState.worktrees.length === 0 ? (
            <div className="pt-3">
              <ErrorRecoveryCard
                error={worktreesState.error}
                onRecover={() => void worktreesState.refresh(true)}
              />
            </div>
          ) : worktreesState.worktrees.length === 0 ? (
            <div className="pt-4">
              <EmptyState
                icon="FolderGit2"
                message="当前没有由 Gangway 托管的隔离工作树。"
              />
            </div>
          ) : (
            <div className="mt-2 rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>设备</TableHead>
                    <TableHead>引用</TableHead>
                    <TableHead>路径</TableHead>
                    <TableHead>创建时间</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {worktreesState.worktrees.map((wt) => (
                    <TableRow key={wt.worktreeId}>
                      <TableCell className="text-sm">
                        {hostLabel(wt.hostId)}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {wt.refName ?? wt.headSha?.slice(0, 7) ?? "—"}
                      </TableCell>
                      <TableCell className="max-w-[320px] truncate font-mono text-xs text-muted-foreground">
                        {wt.worktreePath}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatRelativeOrLocalTime(wt.createdAtMs)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyKey === `wt:${wt.worktreeId}`}
                          onClick={() => void handleCleanupWorktree(wt)}
                        >
                          清理
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <MigrateDialog
        open={migrateOpen}
        onOpenChange={setMigrateOpen}
        machines={topology.machines}
        repos={topology.repos}
        defaultAllowedCloneRoots={topology.defaultAllowedCloneRoots}
        initialRepoKey={migrateRepoKey}
        onStarted={(message) => {
          setNotice(message);
          setActiveTab("transfers");
          void jobsState.refresh(true);
        }}
      />

      <Dialog
        open={Boolean(linkRepo)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !linkBusy) setLinkRepo(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>手动确认仓库配对</DialogTitle>
            <DialogDescription>
              {linkRepo?.reason ?? "勾选两个确认为同一项目的仓库副本以建立配对关系。"}
            </DialogDescription>
          </DialogHeader>
          {linkRepo ? (
            <div className="space-y-2">
              {linkRepo.instances.map((inst) => {
                const checked = linkSelectedIds.includes(inst.instanceId);
                return (
                  <div
                    key={inst.instanceId}
                    className="flex items-start gap-2.5 rounded-md border border-border p-3 text-xs"
                  >
                    <Checkbox
                      checked={checked}
                      disabled={linkBusy}
                      aria-label={`选择 ${hostLabel(inst.hostId)} ${inst.repoPath}`}
                      onCheckedChange={(val) => {
                        setLinkSelectedIds((prev) => {
                          if (val === true) {
                            if (prev.includes(inst.instanceId)) return prev;
                            // Enforce distinct hosts: selecting an instance replaces any existing selection from the same host.
                            const filtered = prev.filter((id) => {
                              const existing = linkRepo.instances.find((item) => item.instanceId === id);
                              return existing ? existing.hostId !== inst.hostId : false;
                            });
                            return filtered.length >= 2
                              ? [filtered[1]!, inst.instanceId]
                              : [...filtered, inst.instanceId];
                          }
                          return prev.filter((id) => id !== inst.instanceId);
                        });
                      }}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="font-medium text-foreground">
                        {hostLabel(inst.hostId)} · {inst.fingerprint.currentBranch ?? "无分支"}
                      </div>
                      <div className="truncate font-mono text-muted-foreground">
                        {inst.repoPath}
                      </div>
                      <div className="text-muted-foreground">
                        远端地址：{inst.fingerprint.normalizedRemoteUrl ?? "未配置"}
                      </div>
                      <div className="truncate font-mono text-muted-foreground">
                        根提交：
                        {inst.fingerprint.rootCommitShas.length > 0
                          ? inst.fingerprint.rootCommitShas
                              .slice(0, 3)
                              .map((s) => s.slice(0, 8))
                              .join("，")
                          : "无"}
                      </div>
                    </div>
                  </div>
                );
              })}
              {!linkSelectedDistinctHosts ? (
                <p className="text-xs text-muted-foreground">
                  请分别勾选不同设备上的各一份仓库副本。
                </p>
              ) : null}
              {linkError ? <ErrorRecoveryCard error={linkError} compact /> : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={linkBusy}
              onClick={() => setLinkRepo(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={linkBusy || !linkSelectedDistinctHosts}
              onClick={() => void handleConfirmManualLink()}
            >
              {linkBusy ? "正在配对…" : "确认配对"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ApprovalConfirmDialog
        open={Boolean(pendingApproval)}
        payload={pendingApproval?.payload ?? null}
        busy={approvalBusy}
        error={approvalError}
        onDecision={(decision) => void handleApprovalDecision(decision)}
        onClose={() => {
          if (pendingApproval) {
            void handleApprovalDecision("rejected");
          }
        }}
      />
    </div>
  );
}
