import { useEffect, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SETTINGS_INLINE_SELECT_CLASS,
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import type { MachineRole } from "../../shared/types.ts";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import { formatBytes, formatMachineRoleLabel } from "../format.ts";
import {
  useGangwayMachineConfig,
  useGangwayRpc,
  useGangwayTrafficLedger,
} from "../hooks/use-gangway-rpc.ts";

const MACHINE_ROLES: readonly MachineRole[] = [
  "primary",
  "worker",
  "archive",
  "mobile-edge",
  "peer",
];

function parseRootsInput(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * Custom settings section strictly built with `@bb-ui/settings-section`.
 * Scalar settings live in `bb.settings.define`; this renders:
 * 1) Per-machine role, metered toggle, and allowed clone roots
 * 2) 30-day traffic ledger summary & host-pair breakdown
 */
export function SettingsSection() {
  const rpc = useGangwayRpc();
  const isCompact = useIsCompactViewport();
  const ledger = useGangwayTrafficLedger(30);
  const machineConfig = useGangwayMachineConfig({ enabled: true });

  const machines = machineConfig.machines;
  const machinesLoading = machineConfig.isLoading;
  const machinesError = machineConfig.error;
  const [rootsDraft, setRootsDraft] = useState<Record<string, string>>({});
  const [savingHostId, setSavingHostId] = useState<string | null>(null);
  const [savedNoticeHostId, setSavedNoticeHostId] = useState<string | null>(null);

  useEffect(() => {
    if (machines.length === 0) return;
    setRootsDraft((prev) => {
      let changed = false;
      const next: Record<string, string> = { ...prev };
      for (const m of machines) {
        if (next[m.hostId] === undefined) {
          next[m.hostId] = m.allowedCloneRoots.join(", ");
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [machines]);

  async function updateMachine(
    hostId: string,
    patch: {
      readonly role?: MachineRole;
      readonly metered?: boolean;
      readonly allowedCloneRoots?: readonly string[];
    },
  ) {
    setSavingHostId(hostId);
    setSavedNoticeHostId(null);
    try {
      const res = await rpc.call("machineConfigSet", {
        hostId,
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.metered !== undefined ? { metered: patch.metered } : {}),
        ...(patch.allowedCloneRoots !== undefined
          ? { allowedCloneRoots: [...patch.allowedCloneRoots] }
          : {}),
      });
      setRootsDraft((prev) => ({
        ...prev,
        [hostId]: res.machine.allowedCloneRoots.join(", "),
      }));
      setSavedNoticeHostId(hostId);
      await machineConfig.refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "保存设备配置失败",
      });
    } finally {
      setSavingHostId(null);
    }
  }

  const hostLabel = (hostId: string) =>
    machines.find((m) => m.hostId === hostId)?.label ?? hostId;

  return (
    <div className="space-y-6">
      {/* Per-machine configuration matrix */}
      <SettingsList
        title="设备角色与允许目录"
        description="按设备设置角色、计量网络保护（默认开启 5 MiB 软确认）以及迁移允许的克隆根目录。"
      >
        {machinesLoading ? (
          <SettingsListMessage>正在加载设备配置…</SettingsListMessage>
        ) : machinesError ? (
          <div className="py-2">
            <ErrorRecoveryCard
              error={machinesError}
              onRecover={() => void machineConfig.refresh()}
              compact
            />
          </div>
        ) : machines.length === 0 ? (
          <SettingsListMessage>
            暂未检测到已注册设备。接入设备并打开仓库拓扑页扫描后将自动出现在此处。
          </SettingsListMessage>
        ) : (
          machines.map((machine) => {
            const saving = savingHostId === machine.hostId;
            const draftRoots =
              rootsDraft[machine.hostId] ??
              machine.allowedCloneRoots.join(", ");
            return (
              <SettingsListItem
                key={machine.hostId}
                title={machine.label}
                meta={[machine.online ? "在线" : "离线"]}
                badge={
                  savedNoticeHostId === machine.hostId ? "已保存" : undefined
                }
                control={
                  <Select
                    value={machine.role}
                    disabled={saving}
                    onValueChange={(value) =>
                      void updateMachine(machine.hostId, {
                        role: value as MachineRole,
                      })
                    }
                  >
                    <SelectTrigger
                      className={SETTINGS_INLINE_SELECT_CLASS}
                      aria-label={`${machine.label} 角色`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MACHINE_ROLES.map((role) => (
                        <SelectItem key={role} value={role}>
                          {formatMachineRoleLabel(role)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                }
                description={
                  <div className="mt-2 space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <Label
                        htmlFor={`gangway-metered-${machine.hostId}`}
                        className="text-xs font-normal text-foreground"
                      >
                        计量网络（启用更严格的流量确认阈值）
                      </Label>
                      <Switch
                        id={`gangway-metered-${machine.hostId}`}
                        checked={machine.metered}
                        disabled={saving}
                        onCheckedChange={(checked) =>
                          void updateMachine(machine.hostId, {
                            metered: checked,
                          })
                        }
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        value={draftRoots}
                        disabled={saving}
                        aria-label={`${machine.label} 允许克隆根目录`}
                        placeholder="允许克隆根目录，逗号或换行分隔（如 /repos）"
                        className="min-w-0 flex-1 font-mono"
                        onChange={(event) => {
                          const val = event.target.value;
                          setRootsDraft((prev) => ({
                            ...prev,
                            [machine.hostId]: val,
                          }));
                          setSavedNoticeHostId(null);
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        disabled={saving}
                        onClick={() =>
                          void updateMachine(machine.hostId, {
                            allowedCloneRoots: parseRootsInput(draftRoots),
                          })
                        }
                      >
                        {saving ? "保存中…" : "保存"}
                      </Button>
                    </div>
                  </div>
                }
              />
            );
          })
        )}
      </SettingsList>

      {/* 30-day traffic ledger */}
      <SettingsList
        title="30 天流量账本"
        description="汇总跨机传输的原始体积、实际线上字节与压缩去重节省量。"
      >
        {ledger.isLoading ? (
          <SettingsListMessage>正在统计流量账本…</SettingsListMessage>
        ) : ledger.error ? (
          <div className="py-2">
            <ErrorRecoveryCard
              error={ledger.error}
              onRecover={() => void ledger.refresh()}
              compact
            />
          </div>
        ) : !ledger.data || ledger.data.totalJobs === 0 ? (
          <SettingsListMessage>
            近 30 天暂无跨机传输记录。
          </SettingsListMessage>
        ) : (
          <div className="space-y-3 py-1">
            <SettingsListItem
              title={`总任务 ${ledger.data.totalJobs} 次`}
              meta={[
                `原始 ${formatBytes(ledger.data.totalRawBytes)}`,
                ...(ledger.data.totalPayloadBytes && ledger.data.totalPayloadBytes > 0
                  ? [`包体 ${formatBytes(ledger.data.totalPayloadBytes)}`]
                  : []),
                `线上 ${formatBytes(ledger.data.totalWireBytes)}`,
                ...(ledger.data.totalControlBytes && ledger.data.totalControlBytes > 0
                  ? [`控制面 ${formatBytes(ledger.data.totalControlBytes)}`]
                  : []),
                `压缩节省 ${formatBytes(Math.max(0, ledger.data.savedBytes))}`,
              ]}
              control={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void ledger.refresh()}
                >
                  刷新
                </Button>
              }
            />

            {ledger.data.byHostPair.length > 0 ? (
              isCompact ? (
                <div className="space-y-2">
                  {ledger.data.byHostPair.map((pair) => (
                    <div
                      key={`${pair.sourceHostId}:${pair.targetHostId}`}
                      className="rounded-md border border-border px-3 py-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {hostLabel(pair.sourceHostId)} →{" "}
                          {hostLabel(pair.targetHostId)}
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {pair.jobCount} 次
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 tabular-nums text-muted-foreground">
                        <span>原始 {formatBytes(pair.rawBytes)}</span>
                        <span>线上 {formatBytes(pair.wireBytes)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>主机对</TableHead>
                        <TableHead className="text-right">任务数</TableHead>
                        <TableHead className="text-right">原始字节</TableHead>
                        <TableHead className="text-right">线上字节</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledger.data.byHostPair.map((pair) => (
                        <TableRow
                          key={`${pair.sourceHostId}:${pair.targetHostId}`}
                        >
                          <TableCell className="text-xs">
                            {hostLabel(pair.sourceHostId)} →{" "}
                            {hostLabel(pair.targetHostId)}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {pair.jobCount}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {formatBytes(pair.rawBytes)}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {formatBytes(pair.wireBytes)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )
            ) : null}
          </div>
        )}
      </SettingsList>
    </div>
  );
}
