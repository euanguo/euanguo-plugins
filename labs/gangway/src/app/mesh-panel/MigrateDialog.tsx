import { useEffect, useMemo, useState } from "react";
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
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import { formatBytes } from "../format.ts";
import { useGangwayRpc } from "../hooks/use-gangway-rpc.ts";

interface MigrateDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly machines: readonly MachineInfo[];
  readonly repos: readonly PeerRepoMatch[];
  readonly initialRepoKey?: string | null;
  readonly initialTargetHostId?: string | null;
  readonly onStarted?: (message: string) => void;
}

export function MigrateDialog({
  open,
  onOpenChange,
  machines,
  repos,
  initialRepoKey = null,
  initialTargetHostId = null,
  onStarted,
}: MigrateDialogProps) {
  const rpc = useGangwayRpc();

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

  useEffect(() => {
    if (!open) return;
    setError(null);
    const defaultSource =
      (initialRepoKey
        ? sourceOptions.find((opt) => opt.repoKey === initialRepoKey)
        : undefined) ?? sourceOptions[0];
    setSelectedSourceKey(defaultSource?.key ?? "");

    const candidateTarget =
      (initialTargetHostId
        ? machines.find((m) => m.hostId === initialTargetHostId)
        : undefined) ??
      machines.find(
        (m) => m.hostId !== defaultSource?.instance.hostId && m.online,
      ) ??
      machines.find((m) => m.hostId !== defaultSource?.instance.hostId) ??
      machines[0];
    setTargetHostId(candidateTarget?.hostId ?? "");

    if (candidateTarget && defaultSource) {
      const root = candidateTarget.allowedCloneRoots[0] ?? "";
      const repoLeaf = defaultSource.instance.displayName.replace(/[^\w.-]+/g, "-");
      setTargetPath(root ? `${root.replace(/\/+$/, "")}/${repoLeaf}` : "");
    }
    setStrategy("shallow");
  }, [initialRepoKey, initialTargetHostId, machines, open, sourceOptions]);

  const selectedSource = useMemo(
    () => sourceOptions.find((opt) => opt.key === selectedSourceKey) ?? null,
    [selectedSourceKey, sourceOptions],
  );
  const targetMachine = useMemo(
    () => machines.find((m) => m.hostId === targetHostId) ?? null,
    [machines, targetHostId],
  );

  const rootCheckValid = useMemo(() => {
    if (!targetPath.trim()) return false;
    if (!targetMachine || targetMachine.allowedCloneRoots.length === 0) {
      return false;
    }
    return isPathWithinAllowedRoots(
      targetPath.trim(),
      targetMachine.allowedCloneRoots,
    );
  }, [targetMachine, targetPath]);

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

  async function handleSubmit() {
    if (!selectedSource || !targetMachine || !targetPath.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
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
      });
      onStarted?.(
        res.requiresApproval
          ? `${res.message}（预估 ${formatBytes(res.estimatedWireBytes)}，请在确认提示中核对）`
          : res.message,
      );
      onOpenChange(false);
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit =
    Boolean(selectedSource && targetMachine) &&
    !sameHostSelected &&
    rootCheckValid &&
    !submitting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>零 GitHub 跨机迁移仓库</DialogTitle>
          <DialogDescription>
            直接经加密通道在你的已注册设备之间迁移仓库，无需先推送到外部代码托管平台。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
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
                    setTargetPath(
                      other.allowedCloneRoots[0]
                        ? `${other.allowedCloneRoots[0].replace(/\/+$/, "")}/${leaf}`
                        : "",
                    );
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
                if (machine && selectedSource && machine.allowedCloneRoots[0]) {
                  const leaf = selectedSource.instance.displayName.replace(
                    /[^\w.-]+/g,
                    "-",
                  );
                  setTargetPath(
                    `${machine.allowedCloneRoots[0].replace(/\/+$/, "")}/${leaf}`,
                  );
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
              onChange={(event) => setTargetPath(event.target.value)}
              placeholder="/repos/acme-app"
              className="font-mono"
            />
            {targetMachine && targetMachine.allowedCloneRoots.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                允许的克隆根目录：{targetMachine.allowedCloneRoots.join("，")}
              </p>
            ) : (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                该设备尚未配置允许的克隆根目录，请先在 Gangway 设置中登记至少一个目录。
              </p>
            )}
            {targetPath.trim() &&
            targetMachine &&
            targetMachine.allowedCloneRoots.length > 0 &&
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
                    浅克隆 (shallow · 推荐)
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
                    仅代码快照 (code_only)
                  </Label>
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    注意：该模式为非完整 Git 历史快照，不会迁移历史提交记录。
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
                    完整历史 (full)
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    迁移完整提交图，适合主力机归档或需要全量 `git log`/`blame` 的场景。
                  </p>
                </div>
              </div>
            </RadioGroup>
          </div>

          {error ? <ErrorRecoveryCard error={error} compact /> : null}

          {/* Consent & scope disclosure strictly above the submit button (AI-UX Iron Law #3) */}
          <Alert>
            <Icon name="ArrowRightLeft" className="size-4" aria-hidden="true" />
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
                默认排除项：不传 <code>.git</code>（<code>code_only</code>{" "}
                模式）、<code>node_modules</code>、构建缓存及 <code>.env</code>{" "}
                / 私钥等凭据文件。
              </p>
            </AlertDescription>
          </Alert>
        </div>

        <DialogFooter>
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
  );
}
