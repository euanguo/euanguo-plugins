import { useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { useProviderCatalog } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  MODEL_STAGES,
  type ModelCandidate,
  type ModelHealthRecord,
  type ModelStage,
  type PermissionMode,
  type StageModelCascades,
} from "../../lib/schemas.ts";
import { ResponsiveModal } from "./responsive-modal.tsx";
import {
  MODEL_STAGE_LABELS,
  formatCooldownRemaining,
} from "./status-badges.tsx";

export interface ModelCascadeEditorProps {
  readonly cascades: StageModelCascades;
  readonly modelHealth: readonly ModelHealthRecord[];
  readonly projectKey?: string | null;
  readonly hostId?: string | null;
  readonly compact?: boolean;
  readonly onChanged?: () => void;
}

function findCandidateCooldown(
  candidate: ModelCandidate,
  health: readonly ModelHealthRecord[],
): ModelHealthRecord | null {
  const now = Date.now();
  for (const record of health) {
    if (!record.cooldownUntil || record.cooldownUntil <= now) continue;
    if (
      record.providerId === candidate.providerId &&
      record.model === candidate.model
    ) {
      return record;
    }
    if (
      candidate.quotaPoolKey &&
      record.quotaPoolKey &&
      record.quotaPoolKey === candidate.quotaPoolKey
    ) {
      return record;
    }
  }
  return null;
}

export function ModelCascadeEditor({
  cascades,
  modelHealth,
  projectKey = null,
  hostId = null,
  compact = false,
  onChanged,
}: ModelCascadeEditorProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const { providers, loading: catalogLoading, refresh: refreshCatalog } =
    useProviderCatalog(hostId);
  const [stage, setStage] = useState<ModelStage>("worker");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  // Add candidate form state
  const [providerId, setProviderId] = useState("");
  const [modelName, setModelName] = useState("");
  const [reasoningLevel, setReasoningLevel] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode | "inherit">(
    "inherit",
  );
  const [quotaPoolKey, setQuotaPoolKey] = useState("");
  const [compactOnSwitch, setCompactOnSwitch] = useState(false);

  const activeList = cascades[stage] ?? [];
  const activeCooldownCount = useMemo(
    () =>
      modelHealth.filter((h) => h.cooldownUntil && h.cooldownUntil > Date.now())
        .length,
    [modelHealth],
  );

  const selectedProvider = useMemo(
    () => providers.find((p) => p.providerId === providerId) ?? null,
    [providerId, providers],
  );
  const selectedModelMeta = useMemo(
    () => selectedProvider?.models.find((m) => m.model === modelName) ?? null,
    [modelName, selectedProvider],
  );

  const openAddDialog = () => {
    setError(null);
    const firstAvail =
      providers.find((p) => p.available && p.models.length > 0) ??
      providers[0] ??
      null;
    const nextProvider = firstAvail?.providerId ?? "";
    const firstModel =
      firstAvail?.models.find((m) => m.isDefault)?.model ??
      firstAvail?.models[0]?.model ??
      "";
    const firstReasoning =
      firstAvail?.models.find((m) => m.model === firstModel)
        ?.defaultReasoningLevel ?? "";
    setProviderId(nextProvider);
    setModelName(firstModel);
    setReasoningLevel(firstReasoning);
    setPermissionMode("inherit");
    setQuotaPoolKey("");
    setCompactOnSwitch(false);
    setAddOpen(true);
  };

  const handleMove = async (
    candidateId: string,
    direction: "up" | "down" | "top",
  ) => {
    const ids = activeList.map((c) => c.id);
    const idx = ids.indexOf(candidateId);
    if (idx < 0) return;
    if (direction === "top") {
      if (idx === 0) return;
      ids.splice(idx, 1);
      ids.unshift(candidateId);
    } else {
      const target = direction === "up" ? idx - 1 : idx + 1;
      if (target < 0 || target >= ids.length) return;
      const cur = ids[idx];
      const swp = ids[target];
      if (!cur || !swp) return;
      ids[idx] = swp;
      ids[target] = cur;
    }

    setBusyId(candidateId);
    setError(null);
    try {
      await rpc.call("reorderModelCascade", {
        stage,
        orderedIds: ids,
        projectKey,
      });
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (candidateId: string, enabled: boolean) => {
    setBusyId(candidateId);
    setError(null);
    try {
      await rpc.call("toggleModelCandidate", {
        stage,
        candidateId,
        enabled,
        projectKey,
      });
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (candidateId: string) => {
    setBusyId(candidateId);
    setError(null);
    try {
      await rpc.call("removeModelCandidate", {
        stage,
        candidateId,
        projectKey,
      });
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleResetCooldowns = async (key?: string | null) => {
    setBusyId("reset");
    setError(null);
    try {
      await rpc.call("resetModelCooldown", { key: key ?? null });
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveNewCandidate = async () => {
    if (!providerId.trim() || !modelName.trim()) {
      setError("请选择或填写 Provider 与模型名称。");
      return;
    }
    setBusyId("add");
    setError(null);
    try {
      const candidate: ModelCandidate = {
        id: `mc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        providerId: providerId.trim(),
        model: modelName.trim(),
        ...(reasoningLevel.trim()
          ? { reasoningLevel: reasoningLevel.trim() }
          : {}),
        ...(permissionMode !== "inherit" ? { permissionMode } : {}),
        ...(quotaPoolKey.trim() ? { quotaPoolKey: quotaPoolKey.trim() } : {}),
        ...(compactOnSwitch ? { compactOnSwitch: true } : {}),
        enabled: true,
      };
      await rpc.call("upsertModelCandidate", {
        stage,
        candidate,
        projectKey,
      });
      setAddOpen(false);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3" data-bb-plugin="spec-harness">
      {/* Single-row touch-scrollable stage selector */}
      <div className="sh-no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
        {MODEL_STAGES.map((st) => {
          const count = (cascades[st] ?? []).filter((c) => c.enabled).length;
          const active = st === stage;
          return (
            <Button
              key={st}
              type="button"
              size="sm"
              variant={active ? "secondary" : "ghost"}
              onClick={() => setStage(st)}
              className="sh-touch-btn h-8 shrink-0 gap-1.5 px-2.5 text-xs"
            >
              <span>{MODEL_STAGE_LABELS[st]}</span>
              <Badge
                variant={active ? "default" : "outline"}
                className="sh-tabular px-1 py-0 text-[10px]"
              >
                {count}
              </Badge>
            </Button>
          );
        })}
      </div>

      {/* Stage toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-xs text-muted-foreground">
          {projectKey
            ? "当前正在热调此项目的有序模型池；同供应商将复用同一线程无缝切换，跨供应商自动携带 Handoff Capsule 切换。"
            : "按序从 #1 依次回退；同供应商复用原线程无缝切换，跨供应商同工作区接力。"}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {activeCooldownCount > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyId === "reset"}
              onClick={() => void handleResetCooldowns(null)}
              className="sh-touch-btn h-8 px-2.5 text-xs"
            >
              重置全部冷却 ({activeCooldownCount})
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            onClick={openAddDialog}
            className="sh-touch-btn h-8 gap-1 px-2.5 text-xs"
          >
            <Icon name="Plus" className="size-3.5" />
            添加候选模型
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="sh-wrap-safe text-xs">
            {error}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Ordered candidate cards (stacked, zero horizontal overflow on mobile) */}
      {activeList.length === 0 ? (
        <EmptyStatePanel className="py-5 text-xs">
          {stage !== "worker" && (cascades.worker ?? []).length > 0
            ? `“${MODEL_STAGE_LABELS[stage]}”暂未单独配置，运行时将自动回退使用“主实现 Worker”模型池。点击“添加候选模型”可为此阶段定制独立异构队列。`
            : `“${MODEL_STAGE_LABELS[stage]}”尚无模型候选。点击“添加候选模型”按优先顺序编排多个模型。`}
        </EmptyStatePanel>
      ) : (
        <div className="space-y-2">
          {activeList.map((cand, idx) => {
            const cooldownRec = findCandidateCooldown(cand, modelHealth);
            const cooldownText = formatCooldownRemaining(
              cooldownRec?.cooldownUntil ?? null,
            );
            const prevCand = idx > 0 ? activeList[idx - 1] : null;
            const transitionHint = prevCand
              ? prevCand.providerId === cand.providerId
                ? "同供应商 · 复用原线程"
                : "跨供应商 · Handoff 新线程"
              : "首选模型";

            return (
              <div
                key={cand.id}
                className="min-w-0 rounded-lg border border-border bg-card p-3 transition-colors"
              >
                <div
                  className={
                    compact
                      ? "flex flex-col gap-2"
                      : "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                  }
                >
                  {/* Left: rank + model info */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={idx === 0 ? "default" : "secondary"}
                        className="sh-tabular px-1.5 py-0 text-[11px] font-semibold"
                      >
                        #{idx + 1}
                      </Badge>
                      <span className="sh-wrap-safe text-xs font-semibold text-foreground">
                        {cand.providerId} / {cand.model}
                      </span>
                      {cand.reasoningLevel ? (
                        <Badge
                          variant="outline"
                          className="px-1.5 py-0 text-[10px]"
                        >
                          {cand.reasoningLevel}
                        </Badge>
                      ) : null}
                      {cand.permissionMode ? (
                        <Badge
                          variant="outline"
                          className="px-1.5 py-0 text-[10px]"
                        >
                          {cand.permissionMode}
                        </Badge>
                      ) : null}
                      {cooldownText ? (
                        <Badge
                          variant="secondary"
                          className="sh-badge-warning border-0 px-1.5 py-0 text-[10px]"
                        >
                          {cooldownText}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{transitionHint}</span>
                      {cand.quotaPoolKey ? (
                        <span>共享额度池: {cand.quotaPoolKey}</span>
                      ) : null}
                      {cand.compactOnSwitch ? <span>切换前自动 Compact</span> : null}
                      {cooldownRec?.lastError ? (
                        <span className="sh-wrap-safe text-destructive">
                          最近错误: {cooldownRec.lastError}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Right: touch-friendly reorder & toggle controls */}
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={idx === 0 || busyId === cand.id}
                      onClick={() => void handleMove(cand.id, "up")}
                      aria-label={`上移 ${cand.model}`}
                      className="sh-touch-btn h-8 min-w-8 px-2 text-xs"
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={idx === activeList.length - 1 || busyId === cand.id}
                      onClick={() => void handleMove(cand.id, "down")}
                      aria-label={`下移 ${cand.model}`}
                      className="sh-touch-btn h-8 min-w-8 px-2 text-xs"
                    >
                      ↓
                    </Button>
                    {!compact && idx > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busyId === cand.id}
                        onClick={() => void handleMove(cand.id, "top")}
                        className="sh-touch-btn h-8 px-2 text-xs"
                      >
                        置顶
                      </Button>
                    ) : null}
                    {cooldownRec ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busyId === "reset"}
                        onClick={() => void handleResetCooldowns(cooldownRec.key)}
                        className="sh-touch-btn h-8 px-2 text-xs"
                      >
                        解冻
                      </Button>
                    ) : null}
                    <div className="flex items-center px-1">
                      <Switch
                        checked={cand.enabled}
                        disabled={busyId === cand.id}
                        aria-label={`启用 ${cand.providerId}/${cand.model}`}
                        onCheckedChange={(checked) =>
                          void handleToggle(cand.id, checked)
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyId === cand.id}
                      onClick={() => void handleRemove(cand.id)}
                      aria-label={`移除 ${cand.model}`}
                      className="sh-touch-btn h-8 min-w-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                    >
                      <Icon name="Trash2" className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add Candidate Modal (Dialog on desktop, bottom-sheet Drawer on mobile) */}
      <ResponsiveModal
        open={addOpen}
        onOpenChange={setAddOpen}
        title={`添加候选模型 · ${MODEL_STAGE_LABELS[stage]}`}
        description="从 BB 实时 Provider 目录选取，或手动输入模型标识；新模型将追加到当前队列末尾并支持随时热调顺序。"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAddOpen(false)}
              className="sh-touch-btn h-9 flex-1 sm:flex-none px-3 text-xs"
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busyId === "add"}
              onClick={() => void handleSaveNewCandidate()}
              className="sh-touch-btn h-9 flex-1 sm:flex-none px-3 text-xs"
            >
              {busyId === "add" ? "保存中..." : "加入队列"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs">供应商 (Provider)</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={catalogLoading}
                  onClick={() => void refreshCatalog()}
                  className="h-6 px-1.5 text-[11px]"
                >
                  {catalogLoading ? "加载目录..." : "刷新实时目录"}
                </Button>
              </div>
              {providers.length > 0 ? (
                <Select
                  value={providerId}
                  onValueChange={(val) => {
                    setProviderId(val);
                    const found = providers.find((p) => p.providerId === val);
                    const nextModel =
                      found?.models.find((m) => m.isDefault)?.model ??
                      found?.models[0]?.model ??
                      "";
                    setModelName(nextModel);
                    const nextReason =
                      found?.models.find((m) => m.model === nextModel)
                        ?.defaultReasoningLevel ?? "";
                    setReasoningLevel(nextReason);
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="选择 Provider" />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {providers.map((p) => (
                      <SelectItem key={p.providerId} value={p.providerId}>
                        {p.name} ({p.providerId})
                        {p.available ? "" : " [不可用]"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <Input
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                placeholder="例如: pi / antigravity-pro / codex / claude-code"
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">模型 (Model)</Label>
              {selectedProvider && selectedProvider.models.length > 0 ? (
                <Select
                  value={
                    selectedProvider.models.some((m) => m.model === modelName)
                      ? modelName
                      : ""
                  }
                  onValueChange={(val) => {
                    setModelName(val);
                    const meta = selectedProvider.models.find(
                      (m) => m.model === val,
                    );
                    if (meta?.defaultReasoningLevel) {
                      setReasoningLevel(meta.defaultReasoningLevel);
                    }
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="从实时目录选择模型" />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {selectedProvider.models.map((m) => (
                      <SelectItem key={m.model} value={m.model}>
                        {m.displayName} ({m.model})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <Input
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="手动输入或微调模型 ID"
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">推理强度 (Reasoning)</Label>
                {selectedModelMeta && selectedModelMeta.reasoningLevels.length > 0 ? (
                  <Select
                    value={reasoningLevel || "__none__"}
                    onValueChange={(v) =>
                      setReasoningLevel(v === "__none__" ? "" : v)
                    }
                  >
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="默认" />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="spec-harness">
                      <SelectItem value="__none__">默认</SelectItem>
                      {selectedModelMeta.reasoningLevels.map((lvl) => (
                        <SelectItem key={lvl} value={lvl}>
                          {lvl}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    value={reasoningLevel}
                    onChange={(e) => setReasoningLevel(e.target.value)}
                    placeholder="可选: low / medium / high / xhigh / max"
                    className="h-9 text-xs"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">权限模式 (自动协商兼容)</Label>
                <Select
                  value={permissionMode}
                  onValueChange={(v) =>
                    setPermissionMode(v as PermissionMode | "inherit")
                  }
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    <SelectItem value="inherit">自动按 Provider 能力协商</SelectItem>
                    <SelectItem value="auto">auto</SelectItem>
                    <SelectItem value="accept-edits">accept-edits</SelectItem>
                    <SelectItem value="full">full</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">共享额度池标签 (可选 Quota Pool Key)</Label>
              <Input
                value={quotaPoolKey}
                onChange={(e) => setQuotaPoolKey(e.target.value)}
                placeholder="例如: pool-claude-a（同池模型 429 时一起冷却，跳过连撞）"
                className="h-9 text-xs"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-medium">同供应商切入前先 Compact</div>
                <div className="text-[11px] text-muted-foreground">
                  防止上下文窗口小于前任模型时触发截断报错
                </div>
              </div>
              <Switch
                checked={compactOnSwitch}
                onCheckedChange={setCompactOnSwitch}
              />
            </div>
        </div>
      </ResponsiveModal>
    </div>
  );
}
