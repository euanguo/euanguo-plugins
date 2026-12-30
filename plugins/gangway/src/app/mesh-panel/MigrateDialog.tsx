import { useEffect, useMemo, useRef, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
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
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { isPathWithinAllowedRoots } from "../../shared/policy-rules.ts";
import type {
  MachineInfo,
  MigrationStrategy,
  PeerRepoMatch,
  RepoInstance,
} from "../../shared/types.ts";
import type { ApprovalPayloadDto } from "../../shared/rpc-contract.ts";
import { ApprovalConfirmDialog } from "../components/ApprovalConfirmDialog.tsx";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import { GANGWAY_SWAP_ICON } from "../constants.ts";
import { formatBytes } from "../format.ts";
import { useGangwayRpc } from "../hooks/use-gangway-rpc.ts";

interface MigrateDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly machines: readonly MachineInfo[];
  readonly repos: readonly PeerRepoMatch[];
  readonly defaultAllowedCloneRoots?: readonly string[];
  readonly initialRepoKey?: string | null;
  readonly initialTargetHostId?: string | null;
  readonly onStarted?: (message: string) => void;
}

export function MigrateDialog({
  open,
  onOpenChange,
  machines,
  repos,
  defaultAllowedCloneRoots = [],
  initialRepoKey = null,
  initialTargetHostId = null,
  onStarted,
}: MigrateDialogProps) {
  const rpc = useGangwayRpc();
  const navigate = useBbNavigate();

  const sourceOptions = useMemo<
    readonly { readonly key: string; readonly repoKey: string; readonly instance: RepoInstance; readonly label: string }[]
  >(() => {
    const out: {
      key: string;
      repoKey: string;
      instance: RepoInstance;
      label: string;
    }[] = [];
    for (const repo of repos) {
      for (const inst of repo.instances) {
        const machineLabel =
          machines.find((m) => m.hostId === inst.hostId)?.label ?? inst.hostId;
        out.push({
          key: `${repo.repoKey}\0${inst.instanceId}`,
          repoKey: repo.repoKey,
          instance: inst,
          label: `${inst.displayName} (${machineLabel} · ${inst.fingerprint.currentBranch ?? "HEAD"})`,
        });
      }
    }
    return out;
  }, [machines, repos]);

  const [selectedSourceKey, setSelectedSourceKey] = useState("");
  const [targetHostId, setTargetHostId] = useState("");
  const [targetPath, setTargetPath] = useState("");
  const [strategy, setStrategy] = useState<MigrationStrategy>("shallow");
  const [dryRunBytes, setDryRunBytes] = useState<number | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pendingApproval, setPendingApproval] = useState<ApprovalPayloadDto | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<unknown>(null);

  const wasOpenRef = useRef(false);
  const targetPathTouchedRef = useRef(false);

  const effectiveRootsFor = (machine: MachineInfo | null | undefined): readonly string[] =>
    machine && machine.allowedCloneRoots.length > 0
      ? machine.allowedCloneRoots
      : defaultAllowedCloneRoots;

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const defaultSource =
      (initialRepoKey
        ? sourceOptions.find((opt) => opt.repoKey === initialRepoKey)
        : undefined) ?? sourceOptions[0];

    const candidateTarget =
      (initialTargetHostId
        ? machines.find((m) => m.hostId === initialTargetHostId)
        : undefined) ??
      machines.find(
        (m) => m.hostId !== defaultSource?.instance.hostId && m.online,
      ) ??
      machines.find((m) => m.hostId !== defaultSource?.instance.hostId) ??
      machines[0];

    const root =
      candidateTarget && candidateTarget.allowedCloneRoots.length > 0
        ? candidateTarget.allowedCloneRoots[0] ?? ""
        : defaultAllowedCloneRoots[0] ?? "";
    const suggestedPath =
      candidateTarget && defaultSource && root
        ? `${root.replace(/\/+$/, "")}/${defaultSource.instance.displayName.replace(/[^\w.-]+/g, "-")}`
        : "";

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      targetPathTouchedRef.current = false;
      setError(null);
      setPendingApproval(null);
      setApprovalError(null);
      setSelectedSourceKey(defaultSource?.key ?? "");
      setTargetHostId(candidateTarget?.hostId ?? "");
      setTargetPath(suggestedPath);
      setStrategy("shallow");
      return;
    }

    // Dialog already open: backfill only empty fields on background topology refreshes;
    // never overwrite edited state, strategy, or an open approval prompt.
    if (defaultSource) {
      setSelectedSourceKey((prev) => prev || defaultSource.key);
    }
    if (candidateTarget) {
      setTargetHostId((prev) => prev || candidateTarget.hostId);
    }
    if (suggestedPath && !targetPathTouchedRef.current) {
      setTargetPath((prev) => prev || suggestedPath);
    }
  }, [defaultAllowedCloneRoots, initialRepoKey, initialTargetHostId, machines, open, sourceOptions]);

  const selectedSource = useMemo(
    () => sourceOptions.find((opt) => opt.key === selectedSourceKey) ?? null,
    [selectedSourceKey, sourceOptions],
  );
  const targetMachine = useMemo(
    () => machines.find((m) => m.hostId === targetHostId) ?? null,
    [machines, targetHostId],
  );
  const effectiveAllowedRoots = useMemo(
    () =>
      targetMachine && targetMachine.allowedCloneRoots.length > 0
        ? targetMachine.allowedCloneRoots
        : defaultAllowedCloneRoots,
    [defaultAllowedCloneRoots, targetMachine],
  );

  const rootCheckValid = useMemo(() => {
    if (!targetPath.trim()) return false;
    if (effectiveAllowedRoots.length === 0) {
      return false;
    }
    return isPathWithinAllowedRoots(
      targetPath.trim(),
      effectiveAllowedRoots,
    );
  }, [effectiveAllowedRoots, targetPath]);

  const sameHostSelected =
    Boolean(selectedSource && targetMachine) &&
    selectedSource!.instance.hostId === targetMachine!.hostId;

  useEffect(() => {
    if (
      !open ||
      !selectedSource ||
      !targetMachine ||
      sameHostSelected ||
      !targetPath.trim()
    ) {
      setDryRunBytes(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDryRunLoading(true);
      void rpc
        .call("transferStart", {
          action: "migrate",
          sourceHostId: selectedSource.instance.hostId,
          sourceRepoPath: selectedSource.instance.repoPath,
          targetHostId: targetMachine.hostId,
          targetRepoPath: targetPath.trim(),
          mode: strategy === "code_only" ? "files" : "commits",
          destination: "isolated_ref",
          migrationStrategy: strategy,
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
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, rpc, sameHostSelected, selectedSource, strategy, targetMachine, targetPath]);

  async function submitMigration(approvalRequestId?: string) {
    if (!selectedSource || !targetMachine || !targetPath.trim()) return;
    const res = await rpc.call("transferStart", {
      action: "migrate",
      sourceHostId: selectedSource.instance.hostId,
      sourceRepoPath: selectedSource.instance.repoPath,
      targetHostId: targetMachine.hostId,
      targetRepoPath: targetPath.trim(),
      mode: strategy === "code_only" ? "files" : "commits",
      destination: "isolated_ref",
      ...(selectedSource.instance.fingerprint.currentBranch
        ? { sourceBranch: selectedSource.instance.fingerprint.currentBranch }
        : {}),
      migrationStrategy: strategy,
      ...(approvalRequestId ? { approvalRequestId } : {}),
    });
    if (res.requiresApproval && res.approval) {
      setPendingApproval(res.approval.summary);
      setApprovalError(null);
      return;
    }
    setPendingApproval(null);
    onStarted?.(
      res.requiresApproval
        ? `${res.message}（预估 ${formatBytes(res.estimatedWireBytes)}，请在确认提示中核对）`
        : res.message,
    );
    onOpenChange(false);
  }

  async function handleSubmit() {
    if (!selectedSource || !targetMachine || !targetPath.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitMigration();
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
        setError(resolved.message || "确认记录已失效，请重新发起迁移。");
        return;
      }
      await submitMigration(resolved.requestId);
    } catch (err) {
      setApprovalError(err);
    } finally {
      setApprovalBusy(false);
    }
  }

  const canSubmit =
    Boolean(selectedSource && targetMachine) &&
    !sameHostSelected &&
    rootCheckValid &&
    !submitting;

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] max-w-xl flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle>零 GitHub 跨机迁移仓库</DialogTitle>
          <DialogDescription>
            直接经加密通道在你的已注册设备之间迁移仓库，无需先推送到外部代码托管平台。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5">
          <div className="space-y-1.5">
            <Label htmlFor="gangway-migrate-source">源仓库</Label>
            <Select
              value={selectedSourceKey}
              onValueChange={(nextKey) => {
                setSelectedSourceKey(nextKey);
                const next = sourceOptions.find((opt) => opt.key === nextKey);
                if (next && targetMachine && next.instance.hostId === targetMachine.hostId) {
                  const other = machines.find(
                    (m) => m.hostId !== next.instance.hostId,
                  );
                  if (other) {
                    setTargetHostId(other.hostId);
                    const leaf = next.instance.displayName.replace(/[^\w.-]+/g, "-");
                    const root = effectiveRootsFor(other)[0] ?? "";
                    targetPathTouchedRef.current = false;
                    setTargetPath(root ? `${root.replace(/\/+$/, "")}/${leaf}` : "");
                  }
                }
              }}
            >
              <SelectTrigger id="gangway-migrate-source">
                <SelectValue placeholder="选择源仓库" />
              </SelectTrigger>
              <SelectContent>
                {sourceOptions.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gangway-migrate-target">目标设备</Label>
            <Select
              value={targetHostId}
              onValueChange={(nextHost) => {
                setTargetHostId(nextHost);
                const machine = machines.find((m) => m.hostId === nextHost);
                const root = effectiveRootsFor(machine)[0] ?? "";
                if (machine && selectedSource && root) {
                  const leaf = selectedSource.instance.displayName.replace(
                    /[^\w.-]+/g,
                    "-",
                  );
                  targetPathTouchedRef.current = false;
                  setTargetPath(`${root.replace(/\/+$/, "")}/${leaf}`);
                }
              }}
            >
              <SelectTrigger id="gangway-migrate-target">
                <SelectValue placeholder="选择目标设备" />
              </SelectTrigger>
              <SelectContent>
                {machines.map((machine) => (
                  <SelectItem
                    key={machine.hostId}
                    value={machine.hostId}
                    disabled={selectedSource?.instance.hostId === machine.hostId}
                  >
                    {machine.label}
                    {!machine.online ? "（离线）" : ""}
                    {machine.metered ? " · 计量网络" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gangway-migrate-path">目标目录</Label>
            <Input
              id="gangway-migrate-path"
              value={targetPath}
              onChange={(event) => {
                targetPathTouchedRef.current = true;
                setTargetPath(event.target.value);
              }}
              placeholder="/path/to/repo"
              className="font-mono"
            />
            {effectiveAllowedRoots.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">
                  点击根目录快速填充：
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {effectiveAllowedRoots.map((root) => {
                    const leaf =
                      selectedSource?.instance.displayName.replace(
                        /[^\w.-]+/g,
                        "-",
                      ) ?? "repo";
                    const candidate = `${root.replace(/\/+$/, "")}/${leaf}`;
                    return (
                      <Button
                        key={root}
                        type="button"
                        variant={targetPath === candidate ? "secondary" : "outline"}
                        size="sm"
                        className="font-mono"
                        onClick={() => {
                          targetPathTouchedRef.current = true;
                          setTargetPath(candidate);
                        }}
                      >
                        {root}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-xs text-amber-600 dark:text-amber-400">
                <span>
                  尚未为该设备或全局设置配置允许的克隆根目录。
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    navigate.experimental_toSettings();
                  }}
                >
                  打开 Gangway 设置
                </Button>
              </div>
            )}
            {targetPath.trim() &&
            effectiveAllowedRoots.length > 0 &&
            !rootCheckValid ? (
              <p className="text-xs text-destructive">
                目标路径不在该设备允许的克隆根目录内。
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label>迁移策略</Label>
            <RadioGroup
              value={strategy}
              onValueChange={(value) => setStrategy(value as MigrationStrategy)}
              className="gap-2"
            >
              <div className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
                <RadioGroupItem
                  id="gangway-strategy-shallow"
                  value="shallow"
                  className="mt-0.5"
                />
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor="gangway-strategy-shallow" className="cursor-pointer">
                    浅克隆（推荐）
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    保留最新提交与 Git 结构，显著减少带宽占用。
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
                <RadioGroupItem
                  id="gangway-strategy-code-only"
                  value="code_only"
                  className="mt-0.5"
                />
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor="gangway-strategy-code-only" className="cursor-pointer">
                    仅代码快照
                  </Label>
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    注意：该模式为非完整历史快照，不会迁移历史提交记录。
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
                <RadioGroupItem
                  id="gangway-strategy-full"
                  value="full"
                  className="mt-0.5"
                />
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor="gangway-strategy-full" className="cursor-pointer">
                    完整历史
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    迁移完整提交图，适合主力机归档或需要完整变更历史的场景。
                  </p>
                </div>
              </div>
            </RadioGroup>
          </div>

          {error ? <ErrorRecoveryCard error={error} compact /> : null}

          {/* Consent & scope disclosure strictly above the submit button (AI-UX Iron Law #3) */}
          <Alert>
            <Icon name={GANGWAY_SWAP_ICON} className="size-4" aria-hidden="true" />
            <AlertDescription className="space-y-1 text-xs">
              <p className="font-medium text-foreground">
                预估线上流量：
                {dryRunLoading
                  ? "正在测算…"
                  : dryRunBytes !== null
                    ? formatBytes(dryRunBytes)
                    : "选择有效源/目标路径后自动测算"}
                {targetMachine?.metered ? " · 目标设备为计量网络" : ""}
              </p>
              <p className="text-muted-foreground">
                默认排除项：仅代码快照模式不迁历史提交与 .git 目录；所有模式均默认排除依赖目录、构建缓存及环境变量或私钥等凭据文件。
              </p>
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
            {submitting ? "正在启动…" : "开始迁移"}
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
