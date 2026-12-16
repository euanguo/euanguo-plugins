import { useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SETTINGS_CARD_CLASS,
  SettingsListItem,
  SettingsListRows,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { useProviderCatalog } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  MODEL_STAGES,
  type ModelCandidate,
  type ModelHealthRecord,
  type ModelStage,
  type PermissionMode,
  type ProjectConfig,
  type StageModelCascades,
} from "../../lib/schemas.ts";
import { inferVendorFamily } from "../../lib/vendor-family.ts";
import { HorizontalFadeStrip } from "./horizontal-fade-strip.tsx";
import { ResponsiveModal } from "./responsive-modal.tsx";
import {
  MODEL_STAGE_LABELS,
  formatCooldownRemaining,
} from "./status-badges.tsx";

export interface ModelCascadeEditorProps {
  readonly cascades: StageModelCascades;
  readonly modelHealth: readonly ModelHealthRecord[];
  readonly projectKey?: string | null;
  readonly projectOverrides?: ProjectConfig["cascadeOverrides"] | null;
  readonly hostId?: string | null;
  readonly compact?: boolean;
  readonly surfaceTone?: "background" | "surface-raised";
  readonly onChanged?: () => void;
}

const CORE_MODEL_STAGES: readonly ModelStage[] = [
  "worker",
  "diff_review",
  "plan",
];

const ADVANCED_MODEL_STAGES: readonly ModelStage[] = [
  "worker_strong",
  "spec_review",
  "preflight",
  "simplify",
  "remediation",
];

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
  projectOverrides = null,
  hostId = null,
  compact = false,
  surfaceTone = "background",
  onChanged,
}: ModelCascadeEditorProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const { providers, loading: catalogLoading, refresh: refreshCatalog } =
    useProviderCatalog(hostId);
  const [stage, setStage] = useState<ModelStage>("worker");
  const [showAdvancedStages, setShowAdvancedStages] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add / Edit candidate modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [manualInputMode, setManualInputMode] = useState(false);
  const [providerId, setProviderId] = useState("");
  const [modelName, setModelName] = useState("");
  const [reasoningLevel, setReasoningLevel] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode | "inherit">(
    "inherit",
  );
  const [quotaPoolKey, setQuotaPoolKey] = useState("");
  const [compactOnSwitch, setCompactOnSwitch] = useState(false);

  // Confirm delete candidate dialog
  const [deleteTarget, setDeleteTarget] = useState<ModelCandidate | null>(null);

  const activeList = cascades[stage] ?? [];
  const advancedConfiguredCount = useMemo(
    () =>
      ADVANCED_MODEL_STAGES.filter(
        (st) =>
          (cascades[st] ?? []).some((c) => c.enabled) ||
          Boolean(projectKey && projectOverrides && projectOverrides[st] !== undefined),
      ).length,
    [cascades, projectKey, projectOverrides],
  );
  const visibleStages = useMemo(
    () =>
      showAdvancedStages || ADVANCED_MODEL_STAGES.includes(stage)
        ? [...CORE_MODEL_STAGES, ...ADVANCED_MODEL_STAGES]
        : CORE_MODEL_STAGES,
    [showAdvancedStages, stage],
  );
  const totalConfigured = useMemo(
    () =>
      MODEL_STAGES.reduce(
        (sum, st) => sum + (cascades[st] ?? []).filter((c) => c.enabled).length,
        0,
      ),
    [cascades],
  );
  const activeCooldownCount = useMemo(
    () =>
      modelHealth.filter((h) => h.cooldownUntil && h.cooldownUntil > Date.now())
        .length,
    [modelHealth],
  );
  const hasStageOverride = Boolean(
    projectKey && projectOverrides && projectOverrides[stage] !== undefined,
  );

  // Detect potential heterogeneous Vendor Family review collision
  const reviewCollisionWarning = useMemo(() => {
    if (stage !== "diff_review" && stage !== "spec_review") return null;
    const workerEnabled = (cascades.worker ?? []).filter((c) => c.enabled);
    const workerPrimary = workerEnabled[0];
    if (!workerPrimary) return null;
    const reviewEnabled = activeList.filter((c) => c.enabled);
    if (reviewEnabled.length === 0) return null;
    const workerFamily = inferVendorFamily(workerPrimary.providerId, workerPrimary.model);
    const distinctFamilyCount = reviewEnabled.filter(
      (c) => inferVendorFamily(c.providerId, c.model) !== workerFamily,
    ).length;
    if (distinctFamilyCount === 0) {
      return `当前审查队列均与主实现首选属于同一模型家族 (${workerFamily}: ${workerPrimary.providerId}/${workerPrimary.model})，建议追加其他家族模型以启用真正的异构盲审防碰撞与并行盲审。`;
    }
    return null;
  }, [activeList, cascades.worker, stage]);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.providerId === providerId) ?? null,
    [providerId, providers],
  );
  const selectedModelMeta = useMemo(
    () => selectedProvider?.models.find((m) => m.model === modelName) ?? null,
    [modelName, selectedProvider],
  );

  const copyableStages = useMemo(
    () =>
      MODEL_STAGES.filter(
        (st) => st !== stage && (cascades[st] ?? []).length > 0,
      ),
    [cascades, stage],
  );

  const openAddDialog = () => {
    setError(null);
    setNotice(null);
    setEditingCandidateId(null);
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
    setManualInputMode(providers.length === 0);
    setEditorOpen(true);
  };

  const openEditDialog = (cand: ModelCandidate) => {
    setError(null);
    setNotice(null);
    setEditingCandidateId(cand.id);
    setProviderId(cand.providerId);
    setModelName(cand.model);
    setReasoningLevel(cand.reasoningLevel ?? "");
    setPermissionMode(cand.permissionMode ?? "inherit");
    setQuotaPoolKey(cand.quotaPoolKey ?? "");
    setCompactOnSwitch(Boolean(cand.compactOnSwitch));
    const providerInCatalog = providers.find(
      (p) => p.providerId === cand.providerId,
    );
    const modelInCatalog = providerInCatalog?.models.some(
      (m) => m.model === cand.model,
    );
    setManualInputMode(!providerInCatalog || !modelInCatalog);
    setEditorOpen(true);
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

  const handleConfirmRemove = async () => {
    if (!deleteTarget) return;
    const candidateId = deleteTarget.id;
    setBusyId(candidateId);
    setError(null);
    try {
      await rpc.call("removeModelCandidate", {
        stage,
        candidateId,
        projectKey,
      });
      setDeleteTarget(null);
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

  const handleSeedRecommended = async (overwrite = false) => {
    setBusyId("seed");
    setError(null);
    setNotice(null);
    try {
      const res = await rpc.call("seedRecommendedCascades", {
        hostId,
        projectKey,
        overwrite,
      });
      setNotice(res.summary);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyFromStage = async (fromStage: ModelStage) => {
    setBusyId("copy");
    setError(null);
    setNotice(null);
    try {
      await rpc.call("copyModelCascade", {
        fromStage,
        toStage: stage,
        projectKey,
      });
      setNotice(
        `已从“${MODEL_STAGE_LABELS[fromStage]}”复制队列到“${MODEL_STAGE_LABELS[stage]}”。`,
      );
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleResetProjectOverride = async () => {
    if (!projectKey) return;
    setBusyId("reset-override");
    setError(null);
    setNotice(null);
    try {
      await rpc.call("resetProjectCascadeOverride", {
        projectKey,
        stage,
      });
      setNotice(`“${MODEL_STAGE_LABELS[stage]}”已恢复继承全局模型池。`);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveCandidate = async () => {
    if (!providerId.trim() || !modelName.trim()) {
      setError("请选择或填写 Provider 与模型名称。");
      return;
    }
    setBusyId("save");
    setError(null);
    try {
      const existing = editingCandidateId
        ? activeList.find((c) => c.id === editingCandidateId)
        : null;
      const candidate: ModelCandidate = {
        id:
          editingCandidateId ??
          `mc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        providerId: providerId.trim(),
        model: modelName.trim(),
        ...(reasoningLevel.trim()
          ? { reasoningLevel: reasoningLevel.trim() }
          : {}),
        ...(permissionMode !== "inherit" ? { permissionMode } : {}),
        ...(quotaPoolKey.trim() ? { quotaPoolKey: quotaPoolKey.trim() } : {}),
        ...(compactOnSwitch ? { compactOnSwitch: true } : {}),
        enabled: existing ? existing.enabled : true,
      };
      await rpc.call("upsertModelCandidate", {
        stage,
        candidate,
        projectKey,
      });
      setEditorOpen(false);
      setEditingCandidateId(null);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <TooltipProvider>
      <div className="space-y-3" data-bb-plugin="spec-harness">
        {/* Core 3 stages by default; toggle expands 4 advanced stages on demand */}
        <HorizontalFadeStrip tone={surfaceTone}>
          <div className="flex w-max items-center gap-1.5 pb-1">
            {visibleStages.map((st) => {
              const count = (cascades[st] ?? []).filter((c) => c.enabled).length;
              const active = st === stage;
              const overridden = Boolean(
                projectKey && projectOverrides && projectOverrides[st] !== undefined,
              );
              return (
                <Button
                  key={st}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "ghost"}
                  onClick={() => {
                    setStage(st);
                    setNotice(null);
                  }}
                  className="shrink-0 gap-1.5"
                >
                  <span>{MODEL_STAGE_LABELS[st]}</span>
                  <Badge
                    variant={active ? "default" : "outline"}
                    className="sh-tabular px-1.5 py-0"
                  >
                    {count}
                  </Badge>
                  {overridden ? (
                    <span
                      className="size-1.5 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  ) : null}
                </Button>
              );
            })}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setShowAdvancedStages((prev) => {
                  const next = !prev;
                  if (!next && ADVANCED_MODEL_STAGES.includes(stage)) {
                    setStage("worker");
                  }
                  return next;
                });
              }}
              className="shrink-0 text-muted-foreground"
            >
              <Icon name={showAdvancedStages ? "ChevronLeft" : "SlidersHorizontal"} />
              {showAdvancedStages
                ? "收起高级阶段"
                : `高级阶段 (${advancedConfiguredCount}/${ADVANCED_MODEL_STAGES.length})`}
            </Button>
          </div>
        </HorizontalFadeStrip>

        {/* Stage toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {projectKey ? (
              <Pill
                variant={hasStageOverride ? "emphasis" : "outline"}
                size="sm"
              >
                {hasStageOverride ? "项目独立覆盖" : "继承全局模型池"}
              </Pill>
            ) : null}
            <span>
              {stage === "worker_strong"
                ? "仅供高复杂度形态切片按波调用；留空自动回退「定向修复 -> 主实现 Worker」，普通切片自动回落标准档。"
                : "按序从 #1 回退；同供应商复用原线程，跨供应商携带 Handoff 接力。"}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {activeCooldownCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyId === "reset"}
                onClick={() => void handleResetCooldowns(null)}
              >
                <Icon name="RotateCcw" />
                解冻全部 ({activeCooldownCount})
              </Button>
            ) : null}
            <Button type="button" size="sm" onClick={openAddDialog}>
              <Icon name="Plus" />
              添加候选模型
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label="队列快捷操作"
                  className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                >
                  <Icon name="MoreHorizontal" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" data-bb-plugin="spec-harness">
                <DropdownMenuItem
                  disabled={busyId === "seed"}
                  onSelect={() => void handleSeedRecommended(false)}
                >
                  <Icon name="Play" className="mr-2 size-4" />
                  一键初始化空阶段推荐队列
                </DropdownMenuItem>
                {totalConfigured > 0 ? (
                  <DropdownMenuItem
                    disabled={busyId === "seed"}
                    onSelect={() => void handleSeedRecommended(true)}
                  >
                    <Icon name="RotateCcw" className="mr-2 size-4" />
                    按在线 Provider 重新生成推荐队列
                  </DropdownMenuItem>
                ) : null}
                {copyableStages.length > 0 ? (
                  <>
                    <DropdownMenuSeparator />
                    {copyableStages.map((fromSt) => (
                      <DropdownMenuItem
                        key={fromSt}
                        disabled={busyId === "copy"}
                        onSelect={() => void handleCopyFromStage(fromSt)}
                      >
                        <Icon name="Copy" className="mr-2 size-4" />
                        复制自“{MODEL_STAGE_LABELS[fromSt]}”
                      </DropdownMenuItem>
                    ))}
                  </>
                ) : null}
                {hasStageOverride ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={busyId === "reset-override"}
                      onSelect={() => void handleResetProjectOverride()}
                    >
                      <Icon name="RotateCcw" className="mr-2 size-4" />
                      本阶段恢复继承全局
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {error ? (
          <Alert variant="destructive">
            <Icon name="AlertCircle" className="size-4" />
            <AlertDescription className="sh-wrap-safe">{error}</AlertDescription>
          </Alert>
        ) : null}

        {notice ? (
          <Alert className="sh-surface-success">
            <Icon name="Info" className="size-4" />
            <AlertDescription className="sh-wrap-safe">{notice}</AlertDescription>
          </Alert>
        ) : null}

        {reviewCollisionWarning ? (
          <Alert className="sh-surface-warning">
            <Icon name="AlertTriangle" className="size-4" />
            <AlertTitle>盲审异构防碰撞提醒</AlertTitle>
            <AlertDescription className="sh-wrap-safe">
              {reviewCollisionWarning}
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Ordered candidate list (native SettingsListRows + SettingsListItem) */}
        {activeList.length === 0 ? (
          <EmptyStatePanel className="space-y-3 py-6">
            <p className="text-sm text-muted-foreground">
              {stage !== "worker" && (cascades.worker ?? []).length > 0
                ? `“${MODEL_STAGE_LABELS[stage]}”暂未单独配置，运行时自动回退使用“主实现 Worker”队列。`
                : `“${MODEL_STAGE_LABELS[stage]}”尚无模型候选。可按本机已在线 Provider 一键初始化，或手动编排顺序。`}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {totalConfigured === 0 ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busyId === "seed"}
                  onClick={() => void handleSeedRecommended(false)}
                >
                  <Icon name="Play" />
                  {busyId === "seed" ? "初始化中..." : "一键按在线模型初始化"}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant={totalConfigured === 0 ? "outline" : "default"}
                onClick={openAddDialog}
              >
                <Icon name="Plus" />
                手动添加候选模型
              </Button>
            </div>
          </EmptyStatePanel>
        ) : (
          <div className={SETTINGS_CARD_CLASS}>
            <SettingsListRows label={`${MODEL_STAGE_LABELS[stage]} 模型队列`}>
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
                  <SettingsListItem
                    key={cand.id}
                    title={
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <Pill
                          variant={idx === 0 ? "emphasis" : "secondary"}
                          size="sm"
                          className="sh-tabular font-semibold"
                        >
                          #{idx + 1}
                        </Pill>
                        <span className="sh-wrap-safe">
                          {cand.providerId} / {cand.model}
                        </span>
                      </span>
                    }
                    badge={
                      cooldownText ? (
                        <Pill
                          variant="secondary"
                          size="sm"
                          className="sh-badge-warning"
                        >
                          {cooldownText}
                        </Pill>
                      ) : undefined
                    }
                    meta={[
                      cand.reasoningLevel ?? null,
                      cand.permissionMode ?? null,
                    ]}
                    description={
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                        <span>{transitionHint}</span>
                        {cand.quotaPoolKey ? (
                          <span>共享额度池: {cand.quotaPoolKey}</span>
                        ) : null}
                        {cand.compactOnSwitch ? (
                          <span>切换前自动 Compact</span>
                        ) : null}
                      </div>
                    }
                    error={
                      cooldownRec?.lastError
                        ? `最近错误: ${cooldownRec.lastError}`
                        : undefined
                    }
                    control={
                      <div className="flex flex-wrap items-center gap-1">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              disabled={idx === 0 || busyId === cand.id}
                              onClick={() => void handleMove(cand.id, "up")}
                              aria-label={`上移 ${cand.model}`}
                              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            >
                              <Icon name="ChevronUp" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>上移优先级</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              disabled={
                                idx === activeList.length - 1 || busyId === cand.id
                              }
                              onClick={() => void handleMove(cand.id, "down")}
                              aria-label={`下移 ${cand.model}`}
                              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            >
                              <Icon name="ChevronDown" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>下移优先级</TooltipContent>
                        </Tooltip>
                        {!compact && idx > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busyId === cand.id}
                            onClick={() => void handleMove(cand.id, "top")}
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
                            onClick={() =>
                              void handleResetCooldowns(cooldownRec.key)
                            }
                          >
                            解冻
                          </Button>
                        ) : null}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              disabled={busyId === cand.id}
                              onClick={() => openEditDialog(cand)}
                              aria-label={`编辑 ${cand.model}`}
                              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            >
                              <Icon name="Edit" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>编辑模型参数</TooltipContent>
                        </Tooltip>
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
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              disabled={busyId === cand.id}
                              onClick={() => setDeleteTarget(cand)}
                              aria-label={`移除 ${cand.model}`}
                              className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                            >
                              <Icon name="Trash2" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>从队列移除</TooltipContent>
                        </Tooltip>
                      </div>
                    }
                  />
                );
              })}
            </SettingsListRows>
          </div>
        )}

        {/* Confirm Remove Candidate Dialog */}
        <ConfirmDeleteDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
        >
          <ConfirmDeleteDialogContent
            title="移除候选模型"
            description={
              deleteTarget
                ? `确认从“${MODEL_STAGE_LABELS[stage]}”队列移除 ${deleteTarget.providerId} / ${deleteTarget.model}？该操作不会影响已运行的线程。`
                : ""
            }
            confirmLabel={busyId ? "移除中..." : "确认移除"}
            pending={busyId !== null}
            onCancel={() => setDeleteTarget(null)}
            onConfirm={() => void handleConfirmRemove()}
          />
        </ConfirmDeleteDialog>

        {/* Streamlined Add / Edit Candidate Modal */}
        <ResponsiveModal
          open={editorOpen}
          onOpenChange={setEditorOpen}
          title={
            editingCandidateId
              ? `编辑候选模型 · ${MODEL_STAGE_LABELS[stage]}`
              : `添加候选模型 · ${MODEL_STAGE_LABELS[stage]}`
          }
          description="优先从 BB 实时 Provider 目录选取；需要自定义模型 ID 时可按需切换手输模式。"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditorOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={busyId === "save"}
                onClick={() => void handleSaveCandidate()}
              >
                {busyId === "save"
                  ? "保存中..."
                  : editingCandidateId
                    ? "保存修改"
                    : "加入队列"}
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={catalogLoading}
                onClick={() => void refreshCatalog()}
              >
                <Icon
                  name={catalogLoading ? "Loading" : "RotateCcw"}
                  className={catalogLoading ? "animate-spin" : undefined}
                />
                {catalogLoading ? "刷新目录中..." : "刷新实时目录"}
              </Button>
              {providers.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setManualInputMode((v) => !v)}
                >
                  {manualInputMode ? "切回目录选择" : "手动输入自定义 ID"}
                </Button>
              ) : null}
            </div>

            {!manualInputMode && providers.length > 0 ? (
              <>
                <div className="space-y-1.5">
                  <Label>供应商 (Provider)</Label>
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
                    <SelectTrigger>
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
                </div>

                <div className="space-y-1.5">
                  <Label>模型 (Model)</Label>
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
                      <SelectTrigger>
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
                  ) : (
                    <Input
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="该 Provider 暂无返回目录，请直接输入模型 ID"
                    />
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label>供应商 ID (Provider)</Label>
                  <Input
                    value={providerId}
                    onChange={(e) => setProviderId(e.target.value)}
                    placeholder="例如: pi / antigravity-pro / codex / claude-code"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>模型 ID (Model)</Label>
                  <Input
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                    placeholder="例如: magpie/group/deepseek-v4.1-flash-free"
                  />
                </div>
              </>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>推理强度 (Reasoning)</Label>
                {selectedModelMeta && selectedModelMeta.reasoningLevels.length > 0 ? (
                  <Select
                    value={reasoningLevel || "__none__"}
                    onValueChange={(v) =>
                      setReasoningLevel(v === "__none__" ? "" : v)
                    }
                  >
                    <SelectTrigger>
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
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <Label>权限模式 (自动协商兼容)</Label>
                <Select
                  value={permissionMode}
                  onValueChange={(v) =>
                    setPermissionMode(v as PermissionMode | "inherit")
                  }
                >
                  <SelectTrigger>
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
              <Label>共享额度池标签 (可选 Quota Pool Key)</Label>
              <Input
                value={quotaPoolKey}
                onChange={(e) => setQuotaPoolKey(e.target.value)}
                placeholder="例如: pool-claude-a（同池模型 429 时一起冷却，跳过连撞）"
              />
            </div>

            <div className="rounded-lg border border-border px-3.5 py-2.5">
              <SettingsWithControl
                label="同供应商切入前先 Compact"
                description="防止上下文窗口小于前任模型时触发截断报错"
              >
                <Switch
                  checked={compactOnSwitch}
                  onCheckedChange={setCompactOnSwitch}
                />
              </SettingsWithControl>
            </div>
          </div>
        </ResponsiveModal>
      </div>
    </TooltipProvider>
  );
}
