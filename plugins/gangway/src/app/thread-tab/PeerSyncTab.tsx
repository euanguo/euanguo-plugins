import { useCallback, useEffect, useMemo, useState } from "react";
import {
  experimental_Diff as BbDiff,
  experimental_showErrorToast,
  experimental_useTabVisible,
  useBbContext,
  useBbNavigate,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyState } from "@bb-ui/empty-state";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { Progress } from "@bb-ui/progress";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { cn } from "../../../bb-ui/lib/utils.ts";
import type {
  MachineInfo,
  RepoInstance,
  TransferDirection,
  TransferJobRecord,
  WorkingFileEntry,
} from "../../shared/types.ts";
import type { ApprovalPayloadDto } from "../../shared/rpc-contract.ts";
import { ApprovalConfirmDialog } from "../components/ApprovalConfirmDialog.tsx";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import {
  GANGWAY_BINARY_ICON,
  GANGWAY_MESH_PANEL_PATH,
  GANGWAY_OFFLINE_ICON,
  GANGWAY_REFRESH_ICON,
} from "../constants.ts";
import {
  estimateSelectionBytes,
  formatBytes,
  formatJobPhaseLabel,
  formatRelativeOrLocalTime,
  isActiveJobPhase,
  normalizeComparePath,
  parseCommitSummariesFromPatch,
  splitUnifiedDiffByFile,
  type SingleFilePatch,
} from "../format.ts";
import {
  useGangwayJobs,
  useGangwayRpc,
  useGangwayThreadSummary,
  useGangwayTopology,
} from "../hooks/use-gangway-rpc.ts";

type SyncTabSection = "commits" | "working_tree";

function statusToneClass(status: WorkingFileEntry["status"]): string {
  switch (status) {
    case "M":
      return "text-amber-600 dark:text-amber-400";
    case "A":
      return "text-emerald-600 dark:text-emerald-400";
    case "D":
      return "text-destructive";
    case "R":
      return "text-sky-600 dark:text-sky-400";
  }
}

function readParamPeerHost(params: JsonValue | null): string | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const candidate = (params as Record<string, unknown>).peerHostId;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

export function PeerSyncTab({
  threadId,
  params,
}: ExperimentalThreadTabProps & { readonly params: JsonValue | null }) {
  const rpc = useGangwayRpc();
  const bbContext = useBbContext();
  const navigate = useBbNavigate();
  const tabVisible = experimental_useTabVisible();
  const isCompact = useIsCompactViewport();

  const summary = useGangwayThreadSummary(threadId, { enabled: tabVisible });
  const topology = useGangwayTopology({ enabled: tabVisible });
  const jobsState = useGangwayJobs({ enabled: tabVisible, limit: 20 });

  const [selectedPeerHostId, setSelectedPeerHostId] = useState<string>(
    () => readParamPeerHost(params) ?? "",
  );
  const [section, setSection] = useState<SyncTabSection>("commits");

  const [commitDiffLoading, setCommitDiffLoading] = useState(false);
  const [commitDiffError, setCommitDiffError] = useState<unknown>(null);
  const [aheadCount, setAheadCount] = useState(0);
  const [behindCount, setBehindCount] = useState(0);
  const [commitPatch, setCommitPatch] = useState<string | null>(null);
  const [commitTruncated, setCommitTruncated] = useState(false);
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(null);
  const [activeCommitFile, setActiveCommitFile] = useState<SingleFilePatch | null>(null);
  const [mobileCommitDetailOpen, setMobileCommitDetailOpen] = useState(false);

  const [pendingApproval, setPendingApproval] = useState<{
    readonly payload: ApprovalPayloadDto;
    readonly retry: (approvalRequestId: string) => Promise<void>;
  } | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<unknown>(null);

  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<unknown>(null);
  const [workingFiles, setWorkingFiles] = useState<readonly WorkingFileEntry[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [mobileFileDetailOpen, setMobileFileDetailOpen] = useState(false);
  const [fileDiffLoading, setFileDiffLoading] = useState(false);
  const [fileDiffError, setFileDiffError] = useState<unknown>(null);
  const [filePatch, setFilePatch] = useState<string | null>(null);
  const [fileIsBinary, setFileIsBinary] = useState(false);
  const [filePatchTruncated, setFilePatchTruncated] = useState(false);

  const [actionPending, setActionPending] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);

  const machineMap = useMemo(() => {
    const map = new Map<string, MachineInfo>();
    for (const machine of topology.machines) {
      map.set(machine.hostId, machine);
    }
    return map;
  }, [topology.machines]);

  const localInstance = summary.localInstance;
  const peerCandidates = useMemo(() => {
    if (!localInstance) return summary.peers;
    return summary.peers.filter(
      (peer) =>
        peer.hostId !== localInstance.hostId ||
        peer.repoPath !== localInstance.repoPath,
    );
  }, [localInstance, summary.peers]);

  useEffect(() => {
    if (peerCandidates.length === 0) return;
    const stillValid = peerCandidates.some(
      (p) => p.hostId === selectedPeerHostId,
    );
    if (stillValid) return;
    const preferred =
      readParamPeerHost(params) ?? summary.binding?.peerHostId ?? null;
    const matched = preferred
      ? peerCandidates.find((p) => p.hostId === preferred)
      : undefined;
    setSelectedPeerHostId((matched ?? peerCandidates[0])!.hostId);
  }, [params, peerCandidates, selectedPeerHostId, summary.binding?.peerHostId]);

  const selectedPeer: RepoInstance | null = useMemo(
    () =>
      peerCandidates.find((p) => p.hostId === selectedPeerHostId) ??
      peerCandidates[0] ??
      null,
    [peerCandidates, selectedPeerHostId],
  );

  // Clear stale diff data whenever the selected peer changes.
  useEffect(() => {
    setAheadCount(0);
    setBehindCount(0);
    setCommitPatch(null);
    setCommitTruncated(false);
    setSelectedCommitSha(null);
    setActiveCommitFile(null);
    setMobileCommitDetailOpen(false);
    setCommitDiffError(null);
    setWorkingFiles([]);
    setSelectedPaths(new Set());
    setActiveFilePath(null);
    setMobileFileDetailOpen(false);
    setFilePatch(null);
    setFileIsBinary(false);
    setFilePatchTruncated(false);
    setFileDiffError(null);
    setFilesError(null);
    setActionNotice(null);
    setActionError(null);
  }, [selectedPeer?.hostId, selectedPeer?.repoPath]);

  useEffect(() => {
    setMobileCommitDetailOpen(false);
    setMobileFileDetailOpen(false);
  }, [section]);

  const localMachine = localInstance
    ? (machineMap.get(localInstance.hostId) ?? null)
    : null;
  const peerMachine = selectedPeer
    ? (machineMap.get(selectedPeer.hostId) ?? null)
    : null;

  const localOnline = localMachine
    ? localMachine.online
    : Boolean(localInstance && !localInstance.stale);
  const peerOnline = peerMachine
    ? peerMachine.online
    : Boolean(selectedPeer && !selectedPeer.stale);
  const bothOnline = localOnline && peerOnline;

  const localLabel = localMachine?.label ?? localInstance?.hostId ?? "当前设备";
  const peerLabel = peerMachine?.label ?? selectedPeer?.hostId ?? "对端";

  const loadCommitDiff = useCallback(async () => {
    if (!tabVisible || !localInstance || !selectedPeer || !bothOnline) return;
    setCommitDiffLoading(true);
    setCommitDiffError(null);
    try {
      const res = await rpc.call("diffGet", {
        localHostId: localInstance.hostId,
        localRepoPath: localInstance.repoPath,
        peerHostId: selectedPeer.hostId,
        peerRepoPath: selectedPeer.repoPath,
        target: "commits",
        ...(selectedPeer.fingerprint.currentBranch
          ? { sourceBranch: selectedPeer.fingerprint.currentBranch }
          : {}),
        limit: 50,
      });
      setAheadCount(res.aheadCount);
      setBehindCount(res.behindCount);
      setCommitPatch(res.patch);
      setCommitTruncated(res.truncated);
      const parsedCommits = parseCommitSummariesFromPatch(res.patch);
      setSelectedCommitSha(parsedCommits[0]?.sha ?? null);
      const firstFile =
        parsedCommits.find((c) => c.files.length > 0)?.files[0] ??
        splitUnifiedDiffByFile(res.patch)[0] ??
        null;
      setActiveCommitFile(firstFile);
    } catch (err) {
      setCommitDiffError(err);
    } finally {
      setCommitDiffLoading(false);
    }
  }, [bothOnline, localInstance, rpc, selectedPeer, tabVisible]);

  const loadWorkingTree = useCallback(async () => {
    if (!tabVisible || !localInstance || !selectedPeer || !bothOnline) return;
    setFilesLoading(true);
    setFilesError(null);
    try {
      const res = await rpc.call("diffGet", {
        localHostId: localInstance.hostId,
        localRepoPath: localInstance.repoPath,
        peerHostId: selectedPeer.hostId,
        peerRepoPath: selectedPeer.repoPath,
        target: "working_tree",
        statOnly: true,
        limit: 200,
      });
      setAheadCount(res.aheadCount);
      setBehindCount(res.behindCount);
      setWorkingFiles(res.files);
      setSelectedPaths((prev) => {
        const next = new Set<string>();
        for (const file of res.files) {
          if (prev.has(file.relativePathNfc)) next.add(file.relativePathNfc);
        }
        return next;
      });
      setActiveFilePath((prev) =>
        prev && res.files.some((f) => f.relativePathNfc === prev)
          ? prev
          : (res.files[0]?.relativePathNfc ?? null),
      );
    } catch (err) {
      setFilesError(err);
    } finally {
      setFilesLoading(false);
    }
  }, [bothOnline, localInstance, rpc, selectedPeer, tabVisible]);

  const loadSingleFileDiff = useCallback(
    async (file: WorkingFileEntry) => {
      if (!tabVisible || !localInstance || !selectedPeer || !bothOnline) return;
      if (file.isBinary) {
        setFileIsBinary(true);
        setFilePatch(null);
        setFilePatchTruncated(false);
        setFileDiffError(null);
        return;
      }
      setFileDiffLoading(true);
      setFileDiffError(null);
      try {
        const res = await rpc.call("diffGet", {
          localHostId: localInstance.hostId,
          localRepoPath: localInstance.repoPath,
          peerHostId: selectedPeer.hostId,
          peerRepoPath: selectedPeer.repoPath,
          target: "file",
          filePath: file.relativePathNfc,
        });
        setFileIsBinary(res.isBinary);
        setFilePatchTruncated(res.truncated);
        const slices = splitUnifiedDiffByFile(res.patch);
        const matched =
          slices.find((s) => s.path === file.relativePathNfc) ?? slices[0] ?? null;
        setFilePatch(matched?.patch ?? (res.patch?.trim() || null));
      } catch (err) {
        setFileDiffError(err);
      } finally {
        setFileDiffLoading(false);
      }
    },
    [bothOnline, localInstance, rpc, selectedPeer, tabVisible],
  );

  useEffect(() => {
    if (!tabVisible || !localInstance || !selectedPeer || !bothOnline) return;
    if (section === "commits") {
      void loadCommitDiff();
    } else {
      void loadWorkingTree();
    }
  }, [
    bothOnline,
    loadCommitDiff,
    loadWorkingTree,
    localInstance,
    section,
    selectedPeer,
    tabVisible,
  ]);

  const activeFile = useMemo(
    () =>
      workingFiles.find((f) => f.relativePathNfc === activeFilePath) ?? null,
    [activeFilePath, workingFiles],
  );

  useEffect(() => {
    if (section !== "working_tree" || !activeFile) return;
    if (isCompact && !mobileFileDetailOpen) return;
    void loadSingleFileDiff(activeFile);
  }, [activeFile, isCompact, loadSingleFileDiff, mobileFileDetailOpen, section]);

  const commitEntries = useMemo(
    () => parseCommitSummariesFromPatch(commitPatch),
    [commitPatch],
  );
  const selectedCommit = useMemo(
    () =>
      commitEntries.find((c) => c.sha === selectedCommitSha) ??
      commitEntries[0] ??
      null,
    [commitEntries, selectedCommitSha],
  );
  const standaloneCommitFiles = useMemo(
    () => (commitEntries.length === 0 ? splitUnifiedDiffByFile(commitPatch) : []),
    [commitEntries.length, commitPatch],
  );

  const selectionEstimate = useMemo(
    () => estimateSelectionBytes(workingFiles, selectedPaths, false),
    [selectedPaths, workingFiles],
  );

  const relatedActiveJob: TransferJobRecord | null = useMemo(() => {
    if (!localInstance || !selectedPeer) return null;
    const localRepoNorm = normalizeComparePath(localInstance.repoPath);
    const peerRepoNorm = normalizeComparePath(selectedPeer.repoPath);
    return (
      jobsState.jobs.find((job) => {
        if (!isActiveJobPhase(job.phase)) return false;
        const srcRepoNorm = normalizeComparePath(job.sourceRepoPath);
        const dstRepoNorm = normalizeComparePath(job.targetRepoPath);
        const peerToLocal =
          job.sourceHostId === selectedPeer.hostId &&
          srcRepoNorm === peerRepoNorm &&
          job.targetHostId === localInstance.hostId &&
          dstRepoNorm === localRepoNorm;
        const localToPeer =
          job.sourceHostId === localInstance.hostId &&
          srcRepoNorm === localRepoNorm &&
          job.targetHostId === selectedPeer.hostId &&
          dstRepoNorm === peerRepoNorm;
        return peerToLocal || localToPeer;
      }) ?? null
    );
  }, [jobsState.jobs, localInstance, selectedPeer]);

  async function executeTransfer(
    options: {
      readonly key: string;
      readonly action: "pull" | "push" | "offload";
      readonly direction: TransferDirection;
      readonly mode: "commits" | "files" | "both";
      readonly destination: "isolated_ref" | "isolated_worktree";
      readonly paths?: readonly string[];
      readonly verifyPrompt?: string;
    },
    approvalRequestId?: string,
  ) {
    if (!localInstance || !selectedPeer) return;
    const source = options.direction === "pull" ? selectedPeer : localInstance;
    const target = options.direction === "pull" ? localInstance : selectedPeer;
    const res = await rpc.call("transferStart", {
      action: options.action,
      sourceHostId: source.hostId,
      sourceRepoPath: source.repoPath,
      targetHostId: target.hostId,
      targetRepoPath: target.repoPath,
      mode: options.mode,
      destination: options.destination,
      threadId,
      ...(bbContext.projectId ? { projectId: bbContext.projectId } : {}),
      ...(options.verifyPrompt ? { verifyPrompt: options.verifyPrompt } : {}),
      ...(approvalRequestId ? { approvalRequestId } : {}),
      ...(source.fingerprint.currentBranch
        ? { sourceBranch: source.fingerprint.currentBranch }
        : {}),
      ...(target.fingerprint.currentBranch
        ? { targetBranch: target.fingerprint.currentBranch }
        : {}),
      ...(options.paths && options.paths.length > 0
        ? { paths: [...options.paths] }
        : {}),
    });
    if (res.requiresApproval && res.approval) {
      setApprovalError(null);
      setPendingApproval({
        payload: res.approval.summary,
        retry: (reqId) => executeTransfer(options, reqId),
      });
      return;
    }
    setPendingApproval(null);
    setActionNotice(
      res.requiresApproval
        ? `${res.message}（预估 ${formatBytes(res.estimatedWireBytes)}，请在线程审批卡中确认）`
        : res.message,
    );
    void jobsState.refresh(true);
  }

  async function runTransfer(options: {
    readonly key: string;
    readonly action: "pull" | "push" | "offload";
    readonly direction: TransferDirection;
    readonly mode: "commits" | "files" | "both";
    readonly destination: "isolated_ref" | "isolated_worktree";
    readonly paths?: readonly string[];
    readonly verifyPrompt?: string;
  }) {
    if (!localInstance || !selectedPeer || !bothOnline) return;
    setActionPending(options.key);
    setActionNotice(null);
    setActionError(null);
    try {
      await executeTransfer(options);
    } catch (err) {
      setActionError(err);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "同步任务启动失败",
      });
    } finally {
      setActionPending(null);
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
        setActionError(msg);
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

  function handleRefreshAll() {
    void topology.refresh(true);
    void summary.refresh(true);
    void jobsState.refresh(true);
    if (bothOnline) {
      if (section === "commits") {
        void loadCommitDiff();
      } else {
        void loadWorkingTree();
      }
    }
  }

  function toggleFile(path: string, checked: boolean) {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  if (summary.isLoading && !summary.hasLoaded) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (summary.error && !localInstance) {
    return (
      <div className="p-4">
        <ErrorRecoveryCard
          error={summary.error}
          onRecover={handleRefreshAll}
          recoverLabel="重试"
        />
      </div>
    );
  }

  if (!localInstance || !selectedPeer) {
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        <EmptyState
          icon="FolderGit"
          message="当前线程仓库暂无已配对的其他设备。你可以在仓库拓扑页将它迁移到另一台设备或手动确认配对。"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => navigate.toPluginPanel(GANGWAY_MESH_PANEL_PATH)}
        >
          打开仓库拓扑页
        </Button>
      </div>
    );
  }

  const jobProgressPct =
    relatedActiveJob && relatedActiveJob.totalChunks > 0
      ? Math.round(
          (relatedActiveJob.completedChunks / relatedActiveJob.totalChunks) *
            100,
        )
      : 0;

  const offlineMessage = !localOnline && !peerOnline
    ? `${localLabel} 与 ${peerLabel} 当前均离线。当前显示缓存摘要，设备恢复连接后可继续对比与同步。`
    : !localOnline
      ? `当前线程所在设备 ${localLabel} 离线（上次在线 ${formatRelativeOrLocalTime(localMachine?.lastSeenAtMs ?? localInstance.lastScannedAtMs)}）。设备重连后可继续读取差异与同步。`
      : `${peerLabel} 当前离线（上次在线 ${formatRelativeOrLocalTime(peerMachine?.lastSeenAtMs ?? selectedPeer.lastScannedAtMs)}）。当前显示缓存摘要，重连后可继续拉取或推送。`;

  const commitDetailPane = (
    <div className="flex min-h-[200px] min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
      {isCompact ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-2 py-1.5 text-xs">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setMobileCommitDetailOpen(false)}
          >
            <Icon name="ChevronLeft" className="size-3.5" aria-hidden="true" />
            <span>返回列表</span>
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
            {activeCommitFile?.path ?? selectedCommit?.shortSha ?? ""}
          </span>
        </div>
      ) : null}
      {activeCommitFile ? (
        <>
          {!isCompact ? (
            <div className="flex shrink-0 items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
              <span className="truncate font-mono text-foreground">
                {activeCommitFile.path}
              </span>
              {commitTruncated ? (
                <span className="shrink-0 text-muted-foreground">差异已截断</span>
              ) : null}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-auto">
            <BbDiff
              path={activeCommitFile.path}
              patch={activeCommitFile.patch}
              view="unified"
            />
          </div>
        </>
      ) : selectedCommit ? (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-xs">
          <div className="space-y-1.5 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-mono">
                {selectedCommit.sha.slice(0, 12)}
              </Badge>
              {selectedCommit.date ? (
                <span className="text-muted-foreground">
                  {selectedCommit.date}
                </span>
              ) : null}
              {commitTruncated ? (
                <span className="text-muted-foreground">列表已截断</span>
              ) : null}
            </div>
            <p className="text-sm font-medium text-foreground">
              {selectedCommit.subject}
            </p>
          </div>
          <p className="text-muted-foreground">
            当前为提交摘要视图；你可以先将提交安全拉取到本地隔离引用或隔离工作树，再按需检视完整文件补丁。
          </p>
        </div>
      ) : (
        <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
          选择一条提交查看摘要。
        </div>
      )}
    </div>
  );

  const commitListPane = (
    <ScrollArea className="min-h-0 flex-1 rounded-md border border-border">
      <div className="divide-y divide-border p-1">
        {commitEntries.map((commit) => {
          const isSelectedCommit =
            selectedCommit?.sha === commit.sha && !activeCommitFile;
          return (
            <div key={commit.sha} className="space-y-1 p-1">
              <Button
                type="button"
                variant={isSelectedCommit && !isCompact ? "secondary" : "ghost"}
                size="sm"
                className="h-auto w-full flex-col items-start gap-1 px-2 py-2 text-left font-normal"
                onClick={() => {
                  setSelectedCommitSha(commit.sha);
                  setActiveCommitFile(commit.files[0] ?? null);
                  if (isCompact) setMobileCommitDetailOpen(true);
                }}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="font-mono text-xs text-muted-foreground">
                    {commit.shortSha}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {commit.files.length > 0 ? (
                      <Badge variant="outline">
                        {commit.files.length} 文件
                      </Badge>
                    ) : null}
                    {isCompact ? (
                      <Icon
                        name="ChevronRight"
                        className="size-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : null}
                  </div>
                </div>
                <span className="w-full truncate text-xs font-medium text-foreground">
                  {commit.subject}
                </span>
              </Button>
              {commit.files.length > 0 && !isCompact ? (
                <div className="flex flex-col gap-0.5 pl-2">
                  {commit.files.map((fileSlice) => (
                    <Button
                      key={`${commit.sha}:${fileSlice.path}`}
                      type="button"
                      variant={
                        activeCommitFile?.path === fileSlice.path &&
                        activeCommitFile.patch === fileSlice.patch
                          ? "secondary"
                          : "ghost"
                      }
                      size="sm"
                      className="h-auto w-full justify-start px-2 py-1 font-mono text-xs font-normal"
                      onClick={() => {
                        setSelectedCommitSha(commit.sha);
                        setActiveCommitFile(fileSlice);
                      }}
                    >
                      <span className="truncate">{fileSlice.path}</span>
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {standaloneCommitFiles.map((fileSlice) => (
          <Button
            key={fileSlice.path}
            type="button"
            variant={
              activeCommitFile?.path === fileSlice.path &&
              activeCommitFile.patch === fileSlice.patch &&
              !isCompact
                ? "secondary"
                : "ghost"
            }
            size="sm"
            className="h-auto w-full justify-between px-2 py-2 font-mono text-xs font-normal"
            onClick={() => {
              setActiveCommitFile(fileSlice);
              if (isCompact) setMobileCommitDetailOpen(true);
            }}
          >
            <span className="truncate">{fileSlice.path}</span>
            {isCompact ? (
              <Icon
                name="ChevronRight"
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            ) : null}
          </Button>
        ))}
      </div>
    </ScrollArea>
  );

  const fileListPane = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-2.5 py-1.5 text-xs">
        <span className="text-muted-foreground">
          已选 {selectedPaths.size}/{workingFiles.length}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              setSelectedPaths(
                new Set(workingFiles.map((f) => f.relativePathNfc)),
              )
            }
          >
            全选
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSelectedPaths(new Set())}
          >
            清空
          </Button>
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="divide-y divide-border p-1">
          {workingFiles.map((file) => {
            const checked = selectedPaths.has(file.relativePathNfc);
            const active = activeFilePath === file.relativePathNfc;
            return (
              <div
                key={file.relativePathNfc}
                className={cn(
                  "flex items-center gap-2 rounded-sm px-2 py-1.5",
                  active && !isCompact && "bg-muted/70",
                )}
              >
                <Checkbox
                  checked={checked}
                  aria-label={`选择 ${file.relativePathNfc}`}
                  onCheckedChange={(val) =>
                    toggleFile(file.relativePathNfc, val === true)
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto min-w-0 flex-1 justify-between gap-2 px-1 py-1 text-left font-normal"
                  onClick={() => {
                    setActiveFilePath(file.relativePathNfc);
                    if (isCompact) setMobileFileDetailOpen(true);
                  }}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "w-3 shrink-0 font-mono text-xs font-semibold",
                        statusToneClass(file.status),
                      )}
                    >
                      {file.status}
                    </span>
                    <span className="truncate font-mono text-xs text-foreground">
                      {file.relativePathNfc}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {file.isBinary ? (
                      <Badge variant="outline">二进制</Badge>
                    ) : null}
                    {file.isLfs ? <Badge variant="outline">LFS</Badge> : null}
                    {file.isSubmodule ? (
                      <Badge variant="outline">子模块</Badge>
                    ) : null}
                    <span className="tabular-nums text-xs text-muted-foreground">
                      {formatBytes(file.sizeBytes)}
                    </span>
                    {isCompact ? (
                      <Icon
                        name="ChevronRight"
                        className="size-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                    ) : null}
                  </div>
                </Button>
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  );

  const fileDetailPane = (
    <div className="flex min-h-[200px] min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
      {activeFile ? (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-2.5 py-1.5 text-xs">
            <div className="flex min-w-0 items-center gap-1.5">
              {isCompact ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 px-1.5"
                  onClick={() => setMobileFileDetailOpen(false)}
                >
                  <Icon
                    name="ChevronLeft"
                    className="size-3.5"
                    aria-hidden="true"
                  />
                  <span>列表</span>
                </Button>
              ) : null}
              <span className="truncate font-mono text-foreground">
                {activeFile.relativePathNfc}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="tabular-nums text-muted-foreground">
                {formatBytes(activeFile.sizeBytes)}
                {filePatchTruncated ? " · 已截断" : ""}
              </span>
              {isCompact ? (
                <Checkbox
                  checked={selectedPaths.has(activeFile.relativePathNfc)}
                  aria-label={`选择 ${activeFile.relativePathNfc}`}
                  onCheckedChange={(val) =>
                    toggleFile(activeFile.relativePathNfc, val === true)
                  }
                />
              ) : null}
            </div>
          </div>
          {fileDiffLoading ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : fileDiffError ? (
            <div className="p-3">
              <ErrorRecoveryCard
                error={fileDiffError}
                onRecover={() => void loadSingleFileDiff(activeFile)}
                compact
              />
            </div>
          ) : fileIsBinary || activeFile.isBinary ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
              <Icon name={GANGWAY_BINARY_ICON} className="size-5" aria-hidden="true" />
              <p className="font-medium text-foreground">
                二进制文件（不渲染文本补丁）
              </p>
              <p>
                状态：{activeFile.status} · 大小：
                {formatBytes(activeFile.sizeBytes)} · 模式：{activeFile.mode}
              </p>
            </div>
          ) : filePatch ? (
            <div className="min-h-0 flex-1 overflow-auto">
              <BbDiff
                path={activeFile.relativePathNfc}
                patch={filePatch}
                view="unified"
              />
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
              该文件当前没有可展示的文本差异。
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
          选择单个文件查看补丁预览。
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Compact Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {peerCandidates.length > 1 ? (
            <Select
              value={selectedPeer.hostId}
              onValueChange={setSelectedPeerHostId}
            >
              <SelectTrigger
                className="w-auto min-w-[140px]"
                aria-label="选择对端设备"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {peerCandidates.map((peer) => {
                  const label = machineMap.get(peer.hostId)?.label ?? peer.hostId;
                  return (
                    <SelectItem key={peer.hostId} value={peer.hostId}>
                      {label} · {peer.fingerprint.currentBranch ?? "HEAD"}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
              <Icon
                name="GitBranch"
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="truncate">{peerLabel}</span>
              <span className="text-muted-foreground">·</span>
              <span className="truncate font-mono text-xs text-muted-foreground">
                {selectedPeer.fingerprint.currentBranch ?? "HEAD"}
              </span>
            </div>
          )}

          <Pill variant="outline" size="sm">
            领先 {aheadCount}
          </Pill>
          <Pill variant="outline" size="sm">
            落后 {behindCount}
          </Pill>
          {selectedPeer.dirtyCount > 0 ? (
            <Pill variant="secondary" size="sm">
              {selectedPeer.dirtyCount} 未提交
            </Pill>
          ) : null}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新对端状态"
          className="shrink-0"
          disabled={summary.isRefreshing || commitDiffLoading || filesLoading}
          onClick={handleRefreshAll}
        >
          <Icon
            name={GANGWAY_REFRESH_ICON}
            className={cn(
              "size-4",
              (summary.isRefreshing || commitDiffLoading || filesLoading) &&
                "animate-spin",
            )}
            aria-hidden="true"
          />
        </Button>
      </div>

      {!bothOnline ? (
        <div className="shrink-0 border-b border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground sm:px-4">
          <div className="flex items-start gap-2">
            <Icon
              name={GANGWAY_OFFLINE_ICON}
              className="mt-0.5 size-3.5 shrink-0"
              aria-hidden="true"
            />
            <span>{offlineMessage}</span>
          </div>
        </div>
      ) : null}

      {relatedActiveJob ? (
        <div className="shrink-0 space-y-1.5 border-b border-border bg-muted/20 px-3 py-2 sm:px-4">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">
              {formatJobPhaseLabel(relatedActiveJob.phase)} ·{" "}
              {relatedActiveJob.direction === "pull" ? "拉取" : "推送"}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {relatedActiveJob.completedChunks}/{relatedActiveJob.totalChunks} 分片 ·{" "}
              {formatBytes(relatedActiveJob.wireBytesTransferred)}
            </span>
          </div>
          <Progress value={jobProgressPct} />
        </div>
      ) : null}

      {actionError ? (
        <div className="shrink-0 px-3 pt-2.5 sm:px-4">
          <ErrorRecoveryCard
            error={actionError}
            onRecover={handleRefreshAll}
            compact
          />
        </div>
      ) : actionNotice ? (
        <div className="shrink-0 px-3 pt-2.5 sm:px-4">
          <Alert>
            <AlertDescription className="text-xs">{actionNotice}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {/* Dual tabs */}
      <Tabs
        value={section}
        onValueChange={(value) => setSection(value as SyncTabSection)}
        className="flex min-h-0 flex-1 flex-col px-3 pt-2.5 sm:px-4"
      >
        <TabsList className="grid w-full shrink-0 grid-cols-2 sm:inline-flex sm:w-fit">
          <TabsTrigger value="commits">提交差异</TabsTrigger>
          <TabsTrigger value="working_tree">
            未提交文件
            {workingFiles.length > 0 ? ` (${workingFiles.length})` : ""}
          </TabsTrigger>
        </TabsList>

        {/* Commits Tab */}
        <TabsContent
          value="commits"
          className="flex min-h-0 flex-1 flex-col pb-3 data-[state=inactive]:hidden"
        >
          {!bothOnline ? (
            <div className="pt-4">
              <EmptyState
                icon={GANGWAY_OFFLINE_ICON}
                message="待两端设备恢复在线后，即可对比并拉取提交差异。"
              />
            </div>
          ) : commitDiffLoading ? (
            <div className="space-y-2 pt-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : commitDiffError ? (
            <div className="pt-3">
              <ErrorRecoveryCard
                error={commitDiffError}
                onRecover={() => void loadCommitDiff()}
              />
            </div>
          ) : commitEntries.length === 0 && standaloneCommitFiles.length === 0 ? (
            <div className="pt-4">
              <EmptyState
                icon="Check"
                message="当前两端提交历史已一致，没有需要拉取或推送的提交差异。"
              />
            </div>
          ) : isCompact ? (
            <div className="mt-2 flex min-h-0 flex-1 flex-col">
              {mobileCommitDetailOpen ? commitDetailPane : commitListPane}
            </div>
          ) : (
            <div className="mt-2 grid min-h-0 flex-1 grid-cols-[minmax(0,260px)_minmax(0,1fr)] gap-3">
              {commitListPane}
              {commitDetailPane}
            </div>
          )}
        </TabsContent>

        {/* Working Tree Tab */}
        <TabsContent
          value="working_tree"
          className="flex min-h-0 flex-1 flex-col pb-3 data-[state=inactive]:hidden"
        >
          {!bothOnline ? (
            <div className="pt-4">
              <EmptyState
                icon={GANGWAY_OFFLINE_ICON}
                message="待两端设备恢复在线后，即可查看并勾选未提交文件。"
              />
            </div>
          ) : filesLoading ? (
            <div className="space-y-2 pt-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : filesError ? (
            <div className="pt-3">
              <ErrorRecoveryCard
                error={filesError}
                onRecover={() => void loadWorkingTree()}
              />
            </div>
          ) : workingFiles.length === 0 ? (
            <div className="pt-4">
              <EmptyState
                icon="Check"
                message="对端工作区当前干净，没有未提交文件需要同步。"
              />
            </div>
          ) : isCompact ? (
            <div className="mt-2 flex min-h-0 flex-1 flex-col">
              {mobileFileDetailOpen ? fileDetailPane : fileListPane}
            </div>
          ) : (
            <div className="mt-2 grid min-h-0 flex-1 grid-cols-[minmax(0,280px)_minmax(0,1fr)] gap-3">
              {fileListPane}
              {fileDetailPane}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Unified Sticky Bottom Action Bar (Thumb Zone) */}
      <div className="shrink-0 border-t border-border bg-background/95 px-3 py-2.5 sm:px-4">
        {!bothOnline ? (
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs text-muted-foreground">
              等待设备重连
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRefreshAll}
            >
              重新检查连接
            </Button>
          </div>
        ) : section === "commits" ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Button
                type="button"
                variant="default"
                size="sm"
                className="flex-1 sm:flex-none"
                aria-label="拉取提交到安全隔离引用"
                disabled={actionPending !== null}
                onClick={() =>
                  void runTransfer({
                    key: "pull-commits",
                    action: "pull",
                    direction: "pull",
                    mode: "commits",
                    destination: "isolated_ref",
                  })
                }
              >
                {actionPending === "pull-commits" ? "启动中…" : "拉取提交"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 sm:flex-none"
                aria-label="推送提交到对端安全隔离引用"
                disabled={actionPending !== null}
                onClick={() =>
                  void runTransfer({
                    key: "push-commits",
                    action: "push",
                    direction: "push",
                    mode: "commits",
                    destination: "isolated_ref",
                  })
                }
              >
                {actionPending === "push-commits" ? "启动中…" : "推送提交"}
              </Button>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="更多同步选项"
                  disabled={actionPending !== null}
                >
                  <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() =>
                    void runTransfer({
                      key: "pull-worktree",
                      action: "pull",
                      direction: "pull",
                      mode: "both",
                      destination: "isolated_worktree",
                    })
                  }
                >
                  拉取提交与未提交（隔离工作树）
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() =>
                    navigate.toPluginPanel(GANGWAY_MESH_PANEL_PATH)
                  }
                >
                  打开仓库拓扑页
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="truncate text-xs tabular-nums text-muted-foreground">
              {selectedPaths.size > 0
                ? `已选 ${selectionEstimate.fileCount} 项 · 原始 ${formatBytes(selectionEstimate.rawBytes)} · 预估线上 ${formatBytes(selectionEstimate.estimatedWireBytes)}`
                : "勾选需要同步的最小文件子集"}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="flex-1 sm:flex-none"
                  disabled={selectedPaths.size === 0 || actionPending !== null}
                  onClick={() =>
                    void runTransfer({
                      key: "pull-selected",
                      action: "pull",
                      direction: "pull",
                      mode: "files",
                      destination: "isolated_worktree",
                      paths: [...selectedPaths],
                    })
                  }
                >
                  {actionPending === "pull-selected" ? "启动中…" : "拉取所选"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-1 sm:flex-none"
                  disabled={selectedPaths.size === 0 || actionPending !== null}
                  onClick={() =>
                    void runTransfer({
                      key: "push-selected",
                      action: "push",
                      direction: "push",
                      mode: "files",
                      destination: "isolated_worktree",
                      paths: [...selectedPaths],
                    })
                  }
                >
                  {actionPending === "push-selected" ? "启动中…" : "推送所选"}
                </Button>
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="更多文件操作"
                    disabled={
                      selectedPaths.size === 0 || actionPending !== null
                    }
                  >
                    <Icon
                      name="MoreHorizontal"
                      className="size-4"
                      aria-hidden="true"
                    />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() =>
                      void runTransfer({
                        key: "offload-verify",
                        action: "offload",
                        direction: "push",
                        mode: "both",
                        destination: "isolated_worktree",
                        paths: [...selectedPaths],
                        verifyPrompt:
                          "请在此隔离工作树中检查本次同步的改动并运行相关测试，完成后简要汇报验证结果。",
                      })
                    }
                  >
                    委派远端验证
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}
      </div>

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
