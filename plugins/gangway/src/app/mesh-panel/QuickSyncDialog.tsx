import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import type { ApprovalPayloadDto } from "../../shared/rpc-contract.ts";
import type {
  MachineInfo,
  PeerRepoMatch,
  RepoInstance,
} from "../../shared/types.ts";
import { ApprovalConfirmDialog } from "../components/ApprovalConfirmDialog.tsx";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import { GANGWAY_OFFLINE_ICON, GANGWAY_SWAP_ICON } from "../constants.ts";
import { formatBytes } from "../format.ts";
import { useGangwayRpc } from "../hooks/use-gangway-rpc.ts";

type QuickSyncPreset = "commits_ref" | "both_worktree";

export interface QuickSyncDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly repo: PeerRepoMatch | null;
  readonly machines: readonly MachineInfo[];
  readonly onStarted?: (message: string) => void;
}

export function QuickSyncDialog({
  open,
  onOpenChange,
  repo,
  machines,
  onStarted,
}: QuickSyncDialogProps) {
  const rpc = useGangwayRpc();

  const machineMap = useMemo(() => {
    const map = new Map<string, MachineInfo>();
    for (const m of machines) {
      map.set(m.hostId, m);
    }
    return map;
  }, [machines]);

  const instances = useMemo<readonly RepoInstance[]>(
    () => repo?.instances ?? [],
    [repo],
  );

  const [sourceInstanceId, setSourceInstanceId] = useState("");
  const [targetInstanceId, setTargetInstanceId] = useState("");
  const [preset, setPreset] = useState<QuickSyncPreset>("commits_ref");
  const [dryRunBytes, setDryRunBytes] = useState<number | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pendingApproval, setPendingApproval] =
    useState<ApprovalPayloadDto | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<unknown>(null);

  const lastRepoKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open || !repo) {
      lastRepoKeyRef.current = null;
      return;
    }
    if (lastRepoKeyRef.current === repo.repoKey) return;
    lastRepoKeyRef.current = repo.repoKey;

    const onlineInst =
      instances.find((inst) => machineMap.get(inst.hostId)?.online) ??
      instances[0] ??
      null;
    const otherInst =
      instances.find(
        (inst) =>
          inst.instanceId !== onlineInst?.instanceId &&
          inst.hostId !== onlineInst?.hostId &&
          machineMap.get(inst.hostId)?.online,
      ) ??
      instances.find(
        (inst) =>
          inst.instanceId !== onlineInst?.instanceId &&
          inst.hostId !== onlineInst?.hostId,
      ) ??
      null;

    setSourceInstanceId(onlineInst?.instanceId ?? "");
    setTargetInstanceId(otherInst?.instanceId ?? "");
    const hasDirty = Boolean(
      onlineInst && (onlineInst.dirtyCount > 0 || onlineInst.untrackedCount > 0),
    );
    setPreset(hasDirty ? "both_worktree" : "commits_ref");
    setError(null);
    setPendingApproval(null);
    setApprovalError(null);
  }, [instances, machineMap, open, repo]);

  const sourceInst = useMemo(
    () =>
      instances.find((item) => item.instanceId === sourceInstanceId) ??
      instances[0] ??
      null,
    [instances, sourceInstanceId],
  );
  const targetInst = useMemo(
    () =>
      instances.find((item) => item.instanceId === targetInstanceId) ??
      instances.find((item) => item.hostId !== sourceInst?.hostId) ??
      null,
    [instances, sourceInst?.hostId, targetInstanceId],
  );

  const sourceMachine = sourceInst
    ? (machineMap.get(sourceInst.hostId) ?? null)
    : null;
  const targetMachine = targetInst
    ? (machineMap.get(targetInst.hostId) ?? null)
    : null;

  const sourceOnline = sourceMachine
    ? sourceMachine.online
    : Boolean(sourceInst && !sourceInst.stale);
  const targetOnline = targetMachine
    ? targetMachine.online
    : Boolean(targetInst && !targetInst.stale);
  const bothOnline = sourceOnline && targetOnline;
  const sameHost = Boolean(
    sourceInst && targetInst && sourceInst.hostId === targetInst.hostId,
  );

  const hostLabel = (hostId: string) => machineMap.get(hostId)?.label ?? hostId;
  const mode = preset === "both_worktree" ? "both" : "commits";
  const destination =
    preset === "both_worktree" ? "isolated_worktree" : "isolated_ref";

  useEffect(() => {
    if (!open || !sourceInst || !targetInst || sameHost || !bothOnline) {
      setDryRunBytes(null);
      setDryRunLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDryRunLoading(true);
      void rpc
        .call("transferStart", {
          action: "pull",
          sourceHostId: sourceInst.hostId,
          sourceRepoPath: sourceInst.repoPath,
          targetHostId: targetInst.hostId,
          targetRepoPath: targetInst.repoPath,
          mode,
          destination,
          ...(sourceInst.fingerprint.currentBranch
            ? { sourceBranch: sourceInst.fingerprint.currentBranch }
            : {}),
          dryRun: true,
        })
        .then((res) => {
          if (!cancelled) setDryRunBytes(res.estimatedWireBytes);
        })
        .catch(() => {
          if (!cancelled) setDryRunBytes(null);
        })
        .finally(() => {
          if (!cancelled) setDryRunLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [bothOnline, destination, mode, open, rpc, sameHost, sourceInst, targetInst]);

  function handleSwapDirection() {
    if (!sourceInst || !targetInst) return;
    setSourceInstanceId(targetInst.instanceId);
    setTargetInstanceId(sourceInst.instanceId);
    setError(null);
  }

  async function submitSync(approvalRequestId?: string) {
    if (!sourceInst || !targetInst || sameHost) return;
    const res = await rpc.call("transferStart", {
      action: "pull",
      sourceHostId: sourceInst.hostId,
      sourceRepoPath: sourceInst.repoPath,
      targetHostId: targetInst.hostId,
      targetRepoPath: targetInst.repoPath,
      mode,
      destination,
      ...(sourceInst.fingerprint.currentBranch
        ? { sourceBranch: sourceInst.fingerprint.currentBranch }
        : {}),
      ...(targetInst.fingerprint.currentBranch
        ? { targetBranch: targetInst.fingerprint.currentBranch }
        : {}),
      ...(approvalRequestId ? { approvalRequestId } : {}),
    });
    if (res.requiresApproval && res.approval) {
      setPendingApproval(res.approval.summary);
      setApprovalError(null);
      return;
    }
    setPendingApproval(null);
    onStarted?.(res.message);
    onOpenChange(false);
  }

  async function handleSubmit() {
    if (!sourceInst || !targetInst || sameHost || !bothOnline) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitSync();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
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
        requestId: pendingApproval.requestId,
        decision,
      });
      if (decision === "rejected") {
        setPendingApproval(null);
        return;
      }
      if (resolved.outcome !== "approved") {
        setPendingApproval(null);
        setError(resolved.message || "确认记录已失效，请重新发起同步。");
        return;
      }
      await submitSync(resolved.requestId);
    } catch (err) {
      setApprovalError(err);
    } finally {
      setApprovalBusy(false);
    }
  }

  const repoTitle = repo?.instances[0]?.displayName ?? repo?.repoKey ?? "仓库";
  const canSubmit =
    Boolean(sourceInst && targetInst) && !sameHost && bothOnline && !submitting;

  return (
    <>
      <Dialog open={open && Boolean(repo)} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[85dvh] max-w-lg flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="truncate">同步 {repoTitle}</DialogTitle>
            <DialogDescription>
              确认同步方向与范围。变更只会落入隔离引用或隔离工作树，不会覆盖目标当前分支。
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5">
            {/* Direction card */}
            <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  同步方向
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting || instances.length < 2}
                  onClick={handleSwapDirection}
                >
                  <Icon
                    name={GANGWAY_SWAP_ICON}
                    className="size-3.5"
                    aria-hidden="true"
                  />
                  <span>对调方向</span>
                </Button>
              </div>

              {instances.length > 2 ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="gangway-qsync-src" className="text-xs">
                      源设备
                    </Label>
                    <Select
                      value={sourceInst?.instanceId ?? ""}
                      onValueChange={setSourceInstanceId}
                    >
                      <SelectTrigger id="gangway-qsync-src">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {instances.map((inst) => (
                          <SelectItem
                            key={inst.instanceId}
                            value={inst.instanceId}
                          >
                            {hostLabel(inst.hostId)} ·{" "}
                            {inst.fingerprint.currentBranch ?? "HEAD"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="gangway-qsync-dst" className="text-xs">
                      目标设备
                    </Label>
                    <Select
                      value={targetInst?.instanceId ?? ""}
                      onValueChange={setTargetInstanceId}
                    >
                      <SelectTrigger id="gangway-qsync-dst">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {instances.map((inst) => (
                          <SelectItem
                            key={inst.instanceId}
                            value={inst.instanceId}
                            disabled={inst.hostId === sourceInst?.hostId}
                          >
                            {hostLabel(inst.hostId)} ·{" "}
                            {inst.fingerprint.currentBranch ?? "HEAD"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : sourceInst && targetInst ? (
                <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
                  <div className="rounded-md border border-border bg-background px-2.5 py-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">源设备</span>
                      {!sourceOnline ? (
                        <Badge variant="outline">离线</Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate font-medium text-foreground">
                      {hostLabel(sourceInst.hostId)}
                    </div>
                    <div className="truncate font-mono text-muted-foreground">
                      {sourceInst.fingerprint.currentBranch ?? "HEAD"}
                      {sourceInst.dirtyCount > 0
                        ? ` · ${sourceInst.dirtyCount} 未提交`
                        : ""}
                    </div>
                  </div>
                  <div className="flex justify-center text-muted-foreground">
                    <Icon
                      name="ArrowDown"
                      className="size-4 sm:hidden"
                      aria-hidden="true"
                    />
                    <Icon
                      name="ArrowRight"
                      className="hidden size-4 sm:block"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="rounded-md border border-border bg-background px-2.5 py-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-muted-foreground">目标设备</span>
                      {!targetOnline ? (
                        <Badge variant="outline">离线</Badge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate font-medium text-foreground">
                      {hostLabel(targetInst.hostId)}
                    </div>
                    <div className="truncate font-mono text-muted-foreground">
                      {targetInst.fingerprint.currentBranch ?? "HEAD"}
                      {targetInst.dirtyCount > 0
                        ? ` · ${targetInst.dirtyCount} 未提交`
                        : ""}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            {!bothOnline && sourceInst && targetInst ? (
              <Alert>
                <Icon name={GANGWAY_OFFLINE_ICON} className="size-4" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  {!sourceOnline && !targetOnline
                    ? `${hostLabel(sourceInst.hostId)} 与 ${hostLabel(targetInst.hostId)} 当前均离线，恢复连接后再试。`
                    : `${hostLabel(!sourceOnline ? sourceInst.hostId : targetInst.hostId)} 当前离线，恢复连接后再同步。`}
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Sync mode */}
            <div className="space-y-2">
              <Label>同步范围与安全落点</Label>
              <RadioGroup
                value={preset}
                onValueChange={(value) => setPreset(value as QuickSyncPreset)}
                className="gap-2"
              >
                <div className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
                  <RadioGroupItem
                    id="gangway-qsync-commits"
                    value="commits_ref"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <Label
                      htmlFor="gangway-qsync-commits"
                      className="cursor-pointer"
                    >
                      仅同步提交（落入安全隔离引用）
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      最省流量，适合常规分支进度同步，不触碰目标工作区文件。
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
                  <RadioGroupItem
                    id="gangway-qsync-both"
                    value="both_worktree"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <Label
                      htmlFor="gangway-qsync-both"
                      className="cursor-pointer"
                    >
                      提交 + 未提交改动（创建隔离工作树）
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      连同源设备工作区改动一并同步，自动排除凭据与构建目录。
                    </p>
                  </div>
                </div>
              </RadioGroup>
            </div>

            {error ? <ErrorRecoveryCard error={error} compact /> : null}

            <Alert>
              <Icon
                name={GANGWAY_SWAP_ICON}
                className="size-4"
                aria-hidden="true"
              />
              <AlertDescription className="text-xs">
                <span className="font-medium text-foreground">
                  预估线上流量：
                  {!bothOnline
                    ? "设备离线，暂无法测算"
                    : dryRunLoading
                      ? "正在精确测算…"
                      : dryRunBytes !== null
                        ? dryRunBytes === 0
                          ? "0 B（两端已是最新）"
                          : formatBytes(dryRunBytes)
                        : "准备就绪"}
                </span>
                {targetMachine?.metered ? " · 目标为计量网络" : ""}
              </AlertDescription>
            </Alert>
          </div>

          <DialogFooter className="shrink-0 border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {submitting ? "正在启动…" : "开始同步"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ApprovalConfirmDialog
        open={Boolean(pendingApproval)}
        payload={pendingApproval}
        busy={approvalBusy}
        error={approvalError}
        onDecision={(decision) => void handleApprovalDecision(decision)}
        onClose={() => {
          if (pendingApproval) {
            void handleApprovalDecision("rejected");
          }
        }}
      />
    </>
  );
}
