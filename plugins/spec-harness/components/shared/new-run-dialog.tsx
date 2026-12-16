import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import { RadioGroup, RadioGroupItem } from "@bb-ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { useProjectChanges } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  type BbProjectOption,
  DEFAULT_EFFICIENCY_CONFIG,
  EFFICIENCY_PRESETS,
  EFFICIENCY_PRESET_IDS,
  type EfficiencyConfig,
  type EfficiencyPresetId,
  type EntryMode,
  type P0WaiverPolicy,
  type ProjectConfig,
  type StageModelCascades,
  TRACKS,
  type Track,
  detectEfficiencyPreset,
  resolveEffectiveEfficiency,
} from "../../lib/schemas.ts";
import { PipelineFlowPreview } from "./pipeline-flow-preview.tsx";
import { ResponsiveModal } from "./responsive-modal.tsx";
import { EFFICIENCY_PRESET_META, TRACK_LABELS } from "./status-badges.tsx";

export interface NewRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: readonly ProjectConfig[];
  readonly bbProjects?: readonly BbProjectOption[];
  readonly globalCascades?: StageModelCascades | null;
  readonly globalEfficiency?: EfficiencyConfig | null;
  readonly p0WaiverPolicy?: P0WaiverPolicy;
  readonly defaultBbProjectId?: string | null;
  readonly defaultEntryMode?: EntryMode;
  readonly defaultTrack?: Track;
  readonly defaultAutoApprovePlan?: boolean;
  readonly defaultOriginThreadId?: string | null;
  readonly onCreated?: (runId: string) => void;
  readonly onSettingsChanged?: () => void;
  readonly onOpenProjectConfig?: (bbProjectId: string) => void;
}

const TRACK_HINTS: Record<Track, string> = {
  lite: "中小改快跑(2–5文件 / 2步零审批)：单波实现 -> 快速门禁 / Diff 守卫 -> 异构单盲审 -> 归档提交",
  standard:
    "中大型并行(5–15文件)：单轮 Plan 拆波(含探路) -> 并行 Worktree 波次 -> 并行异构盲审 -> 里程碑验收 -> 归档提交",
  strict:
    "高危/过夜大工程(15+文件)：规格前置审 -> 独立预检 -> Plan 拆波 -> 并行波次 -> 外置 Holdout -> 多盲审 -> 精简 -> 里程碑",
};

export function NewRunDialog({
  open,
  onOpenChange,
  projects,
  bbProjects = [],
  globalCascades = null,
  globalEfficiency = null,
  p0WaiverPolicy = "human_ui_only",
  defaultBbProjectId = null,
  defaultEntryMode = "auto",
  defaultTrack = "standard",
  defaultAutoApprovePlan = false,
  defaultOriginThreadId = null,
  onCreated,
  onSettingsChanged,
  onOpenProjectConfig,
}: NewRunDialogProps) {
  const rpc = useRpc<SpecHarnessRpcContract>();

  const projectChoices = useMemo(() => {
    const map = new Map<string, { readonly id: string; readonly name: string }>();
    for (const bp of bbProjects) {
      map.set(bp.id, { id: bp.id, name: bp.name });
    }
    for (const p of projects) {
      if (p.bbProjectId && !map.has(p.bbProjectId)) {
        map.set(p.bbProjectId, { id: p.bbProjectId, name: p.displayName });
      }
    }
    return Array.from(map.values());
  }, [bbProjects, projects]);

  const [bbProjectId, setBbProjectId] = useState(
    defaultBbProjectId ?? projectChoices[0]?.id ?? "",
  );
  const {
    data: changesData,
    loading: loadingChanges,
    error: changesError,
    refresh: refreshChanges,
  } = useProjectChanges(bbProjectId || null, open);
  const changes = changesData?.changes ?? [];
  const openspecDetected = changesData ? changesData.openspecDetected : null;
  const [changeId, setChangeId] = useState("");
  const [manualChangeInput, setManualChangeInput] = useState(false);
  const [title, setTitle] = useState("");
  const [trackChoice, setTrackChoice] = useState<"auto" | Track>(
    defaultEntryMode === "auto" ? "auto" : defaultTrack,
  );
  const [efficiencyChoice, setEfficiencyChoice] = useState<
    "inherit" | EfficiencyPresetId
  >("inherit");
  const [autoApprovePlan, setAutoApprovePlan] = useState(defaultAutoApprovePlan);
  const [scopeText, setScopeText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const choicesRef = useRef(projectChoices);
  choicesRef.current = projectChoices;
  const wasOpenRef = useRef(false);
  const userEditedChangeRef = useRef(false);
  const userEditedTitleRef = useRef(false);
  const defaultsRef = useRef({
    defaultBbProjectId,
    defaultEntryMode,
    defaultTrack,
    defaultAutoApprovePlan,
    projects,
  });
  defaultsRef.current = {
    defaultBbProjectId,
    defaultEntryMode,
    defaultTrack,
    defaultAutoApprovePlan,
    projects,
  };

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const {
      defaultBbProjectId: initProj,
      defaultEntryMode: initEntryMode,
      defaultTrack: initTrack,
      defaultAutoApprovePlan: initAuto,
      projects: initProjects,
    } = defaultsRef.current;
    const nextProj = initProj ?? choicesRef.current[0]?.id ?? "";
    const matchedProj = initProjects.find((p) => p.bbProjectId === nextProj) ?? null;
    const resolvedEntryMode = matchedProj?.defaultEntryMode ?? initEntryMode;
    const resolvedTrack = matchedProj?.defaultTrack ?? initTrack;
    userEditedChangeRef.current = false;
    userEditedTitleRef.current = false;
    setBbProjectId(nextProj);
    setChangeId("");
    setManualChangeInput(false);
    setTitle("");
    setScopeText("");
    setTrackChoice(resolvedEntryMode === "auto" ? "auto" : resolvedTrack);
    setEfficiencyChoice("inherit");
    setAutoApprovePlan(initAuto);
    setError(null);
    setNotice(null);
  }, [open]);

  const prevProjectRef = useRef(bbProjectId);
  useEffect(() => {
    if (!open || !bbProjectId) return;
    const projectSwitched = prevProjectRef.current !== bbProjectId;
    prevProjectRef.current = bbProjectId;
    const firstChange = changesData?.changes[0];
    if (projectSwitched) {
      userEditedChangeRef.current = false;
      userEditedTitleRef.current = false;
      setManualChangeInput(false);
      setChangeId(firstChange?.id ?? "");
      setTitle(firstChange?.title ?? "");
      return;
    }
    if (firstChange) {
      if (!userEditedChangeRef.current) {
        setChangeId((prev) => prev || firstChange.id);
      }
      if (!userEditedTitleRef.current) {
        setTitle((prev) => prev || firstChange.title);
      }
    }
  }, [bbProjectId, changesData, open]);

  const selectedProjectConfig = useMemo(
    () => projects.find((p) => p.bbProjectId === bbProjectId) ?? null,
    [bbProjectId, projects],
  );

  const inheritedEfficiency = useMemo(
    () =>
      resolveEffectiveEfficiency(
        globalEfficiency ?? DEFAULT_EFFICIENCY_CONFIG,
        selectedProjectConfig?.efficiencyOverride,
        null,
      ),
    [globalEfficiency, selectedProjectConfig?.efficiencyOverride],
  );

  const previewEfficiency = useMemo(
    () =>
      efficiencyChoice === "inherit"
        ? inheritedEfficiency
        : EFFICIENCY_PRESETS[efficiencyChoice],
    [efficiencyChoice, inheritedEfficiency],
  );

  const inheritedPresetId = useMemo(
    () => detectEfficiencyPreset(inheritedEfficiency),
    [inheritedEfficiency],
  );

  const workerModelCount = useMemo(() => {
    const override = selectedProjectConfig?.cascadeOverrides.worker;
    const list = override !== undefined ? override : (globalCascades?.worker ?? []);
    return list.filter((c) => c.enabled).length;
  }, [globalCascades, selectedProjectConfig]);

  const reviewModelCount = useMemo(() => {
    const override = selectedProjectConfig?.cascadeOverrides.diff_review;
    const list =
      override !== undefined
        ? override
        : (globalCascades?.diff_review ?? globalCascades?.worker ?? []);
    return list.filter((c) => c.enabled).length;
  }, [globalCascades, selectedProjectConfig]);

  const gateCount =
    (selectedProjectConfig?.fastGates.filter((g) => g.enabled).length ?? 0) +
    (selectedProjectConfig?.milestoneGates.filter((g) => g.enabled).length ?? 0);

  const handleQuickSeedModels = async () => {
    setSeeding(true);
    setError(null);
    setNotice(null);
    try {
      const res = await rpc.call("seedRecommendedCascades", {
        overwrite: false,
      });
      setNotice(res.summary);
      onSettingsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  };

  const handleSubmit = async () => {
    if (!bbProjectId.trim()) {
      setError("请先选择一个 BB 项目。");
      return;
    }
    if (!changeId.trim()) {
      setError("请选择或输入 OpenSpec Change ID。");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const allowedScope = scopeText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const selectedChange = changes.find((c) => c.id === changeId.trim());
      const detail = await rpc.call("startRun", {
        bbProjectId: bbProjectId.trim(),
        changeId: changeId.trim(),
        title: title.trim() || selectedChange?.title || changeId.trim(),
        ...(trackChoice === "auto"
          ? { entryMode: "auto" as const }
          : { entryMode: "explicit" as const, track: trackChoice }),
        autoApprovePlan,
        ...(efficiencyChoice !== "inherit"
          ? {
              optionsOverride: {
                efficiency: EFFICIENCY_PRESETS[efficiencyChoice],
              },
            }
          : {}),
        ...(defaultOriginThreadId ? { originThreadId: defaultOriginThreadId } : {}),
        ...(allowedScope.length > 0
          ? {
              waves: [
                {
                  waveKey: "w1",
                  title: title.trim() || selectedChange?.title || changeId.trim(),
                  dependsOn: [],
                  executionMode: "serial" as const,
                  maxConcurrency: 1,
                  taskItems: selectedChange?.taskItems ?? [],
                  allowedScope,
                  exemplars: [],
                  negativeCases: [],
                  verifyCommands: [],
                },
              ],
            }
          : {}),
      });
      onOpenChange(false);
      onCreated?.(detail.run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="启动 Spec Harness 硬闸门交付"
      description="绑定一个 OpenSpec 变更并由 Host 确定性状态机推进（仅本地提交，绝不执行 git push）。"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? "启动中..." : "启动硬闸门交付"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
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

        {/* Preflight Readiness Summary */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
          <div className="text-xs font-medium text-foreground">启动前就绪预检</div>
          <div className="flex flex-wrap items-center gap-1.5">
            {workerModelCount > 0 ? (
              <Pill variant="secondary" size="sm" className="sh-badge-success">
                模型池就绪 (Worker {workerModelCount} · 审查 {reviewModelCount})
              </Pill>
            ) : (
              <Pill variant="secondary" size="sm" className="sh-badge-danger">
                模型池为空（将阻塞派发）
              </Pill>
            )}
            {loadingChanges ? (
              <Pill variant="outline" size="sm">
                扫描 OpenSpec...
              </Pill>
            ) : changesError ? (
              <Pill variant="secondary" size="sm" className="sh-badge-danger">
                OpenSpec 扫描失败
              </Pill>
            ) : openspecDetected ? (
              <Pill variant="secondary" size="sm" className="sh-badge-info">
                {changesData?.specLocation === "external_managed"
                  ? `外置托管就绪 · 0 侵入 (${changes.length} 活跃变更)`
                  : changesData?.specLocation === "external_custom"
                    ? `自定义外置目录 (${changes.length} 活跃变更)`
                    : `仓库内 openspec/ (${changes.length} 活跃变更)`}
              </Pill>
            ) : openspecDetected === false ? (
              <Pill variant="secondary" size="sm" className="sh-badge-warning">
                未检测到 openspec/ 目录
              </Pill>
            ) : null}
            {gateCount > 0 ? (
              <Pill variant="secondary" size="sm" className="sh-badge-success">
                已配置 {gateCount} 条 Host 门禁
              </Pill>
            ) : (
              <Pill variant="outline" size="sm">
                未配置项目门禁 (可选)
              </Pill>
            )}
          </div>
          {workerModelCount === 0 || (onOpenProjectConfig && bbProjectId) ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {workerModelCount === 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={seeding}
                  onClick={() => void handleQuickSeedModels()}
                >
                  <Icon name="Play" />
                  {seeding ? "初始化中..." : "一键初始化推荐模型池"}
                </Button>
              ) : null}
              {onOpenProjectConfig && bbProjectId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenProjectConfig(bbProjectId);
                  }}
                >
                  <Icon name="SlidersHorizontal" />
                  配置项目门禁与 Holdout
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label>目标项目</Label>
          {projectChoices.length > 0 ? (
            <Select value={bbProjectId} onValueChange={setBbProjectId}>
              <SelectTrigger>
                <SelectValue placeholder="选择 BB 项目" />
              </SelectTrigger>
              <SelectContent data-bb-plugin="spec-harness">
                {projectChoices.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              value={bbProjectId}
              onChange={(e) => setBbProjectId(e.target.value)}
              placeholder="输入 BB Project ID（或在项目线程内打开 Spec Harness 标签页启动）"
            />
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label>OpenSpec 变更 (Change ID)</Label>
            {changes.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setManualChangeInput((prev) => !prev)}
              >
                {manualChangeInput
                  ? `返回列表 (${changes.length})`
                  : "手动输入其他 ID"}
              </Button>
            ) : null}
          </div>
          {changesError ? (
            <Alert variant="destructive">
              <Icon name="AlertCircle" className="size-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span className="sh-wrap-safe">
                  OpenSpec 变更扫描失败：{changesError}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void refreshChanges()}
                >
                  重试扫描
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {loadingChanges ? (
            <Skeleton className="h-9 w-full" />
          ) : changes.length > 0 && !manualChangeInput ? (
            <Select
              value={changes.some((c) => c.id === changeId) ? changeId : ""}
              onValueChange={(val) => {
                userEditedChangeRef.current = true;
                setChangeId(val);
                const found = changes.find((c) => c.id === val);
                if (found && !userEditedTitleRef.current) setTitle(found.title);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="选择一个活跃 OpenSpec 变更" />
              </SelectTrigger>
              <SelectContent data-bb-plugin="spec-harness">
                {changes.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.id} ({c.tasksCompleted}/{c.tasksTotal} 任务)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              value={changeId}
              onChange={(e) => {
                userEditedChangeRef.current = true;
                setChangeId(e.target.value);
              }}
              placeholder="例如: add-payment-retry"
            />
          )}
        </div>

        <div className="space-y-1.5">
          <Label>交付标题 (可选)</Label>
          <Input
            value={title}
            onChange={(e) => {
              userEditedTitleRef.current = true;
              setTitle(e.target.value);
            }}
            placeholder="简短可读名称"
          />
        </div>

        <div className="space-y-1.5">
          <Label>工作流入口与交付轨</Label>
          <RadioGroup
            value={trackChoice}
            onValueChange={(v) => setTrackChoice(v as "auto" | Track)}
            className="space-y-2"
          >
            <label
              htmlFor="sh-track-auto"
              className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3 transition-colors hover:bg-accent/30 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent/45"
            >
              <RadioGroupItem
                id="sh-track-auto"
                value="auto"
                className="mt-0.5 shrink-0"
              />
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                  <span>智能动态规划 (Auto)</span>
                  <Pill variant="secondary" size="sm" className="sh-badge-info">
                    推荐单一入口
                  </Pill>
                </div>
                <div className="text-xs text-muted-foreground">
                  由强模型读仓后动态合成「临时工作流预设 + 按波分档 DAG」，随 Plan 一次确认；全程受 Host 安全底线钳制与 E3 运行期自动升档保护。
                </div>
              </div>
            </label>
            {TRACKS.map((t) => {
              const radioId = `sh-track-${t}`;
              return (
                <label
                  key={t}
                  htmlFor={radioId}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3 transition-colors hover:bg-accent/30 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent/45"
                >
                  <RadioGroupItem
                    id={radioId}
                    value={t}
                    className="mt-0.5 shrink-0"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-medium text-foreground">
                      {TRACK_LABELS[t]}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {TRACK_HINTS[t]}
                    </div>
                  </div>
                </label>
              );
            })}
          </RadioGroup>
        </div>

        {trackChoice !== "lite" ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-sm font-medium text-foreground">
                Plan 拆波后自动放行（跳过 DAG 审阅暂停）
              </div>
              <div className="text-xs text-muted-foreground">
                默认关闭：Plan 生成无环 Wave DAG{trackChoice === "auto" ? "与临时工作流预设" : ""}后暂停，等你确认依赖与范围后再开始消耗写 Token。
              </div>
            </div>
            <Switch
              checked={autoApprovePlan}
              onCheckedChange={setAutoApprovePlan}
              aria-label="Plan 拆波后自动放行"
            />
          </div>
        ) : null}

        {/* Per-Run Efficiency Preset Selector + Live Route Summary */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>本次执行效率策略</Label>
            <Pill variant="outline" size="sm">
              {efficiencyChoice === "inherit"
                ? selectedProjectConfig?.efficiencyOverride
                  ? "当前：继承项目覆盖"
                  : `当前：继承全局 (${
                      inheritedPresetId === "custom"
                        ? "自定义"
                        : EFFICIENCY_PRESET_META[inheritedPresetId].title
                    })`
                : `本次覆盖：${EFFICIENCY_PRESET_META[efficiencyChoice].title}`}
            </Pill>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={efficiencyChoice === "inherit" ? "default" : "outline"}
              onClick={() => setEfficiencyChoice("inherit")}
            >
              继承默认
            </Button>
            {EFFICIENCY_PRESET_IDS.map((pid) => (
              <Button
                key={pid}
                type="button"
                size="sm"
                variant={efficiencyChoice === pid ? "default" : "outline"}
                onClick={() => setEfficiencyChoice(pid)}
              >
                {EFFICIENCY_PRESET_META[pid].title}
              </Button>
            ))}
          </div>
          <PipelineFlowPreview
            efficiency={previewEfficiency}
            p0WaiverPolicy={p0WaiverPolicy}
            defaultTrack={trackChoice === "auto" ? "standard" : trackChoice}
            autoApprovePlan={autoApprovePlan}
            compact
            lockTrack
          />
        </div>

        <Collapsible defaultOpen={false}>
          <div className="rounded-lg border border-border bg-muted/15 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                高级启动选项（可选限定单波允许修改路径）
              </span>
              <CollapsibleTrigger asChild>
                <Button type="button" size="sm" variant="ghost">
                  展开
                </Button>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent className="space-y-1.5 pt-2">
              <Label>波次允许改动路径（逗号或换行分隔，留空由 Plan 自动拆波）</Label>
              <Textarea
                value={scopeText}
                onChange={(e) => setScopeText(e.target.value)}
                placeholder="例如: src/billing/**, test/billing/**"
                rows={2}
              />
            </CollapsibleContent>
          </div>
        </Collapsible>
      </div>
    </ResponsiveModal>
  );
}
