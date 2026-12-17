import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { DelayedLoading } from "@bb-ui/delayed-loading";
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
  SettingsRow,
  SettingsRowList,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { useProjectWorkspaceInfo } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  type BbProjectOption,
  DEFAULT_EFFICIENCY_CONFIG,
  EFFICIENCY_PRESETS,
  EFFICIENCY_PRESET_IDS,
  type EfficiencyPatch,
  type EfficiencyPresetId,
  type EntryMode,
  type GateCommand,
  type GlobalSettings,
  type HoldoutSlot,
  type ModelHealthRecord,
  PARALLEL_ISOLATION_MODES,
  type ParallelIsolationMode,
  type ProjectConfig,
  REVIEW_ARBITRATION_MODES,
  type ReviewArbitrationMode,
  REVIEW_DIFF_MODES,
  type ReviewDiffMode,
  REVIEW_REUSE_MODES,
  type ReviewReuseMode,
  REVIEW_REVERIFY_PANEL_MODES,
  type ReviewReverifyPanelMode,
  SIMPLIFY_POLICIES,
  type SimplifyPolicy,
  TRACKS,
  type Track,
  WARM_WORKER_FIX_MODES,
  type WarmWorkerFixMode,
  detectEfficiencyPreset,
  resolveEffectiveEfficiency,
} from "../../lib/schemas.ts";
import { HorizontalFadeStrip } from "./horizontal-fade-strip.tsx";
import { ModelCascadeEditor } from "./model-cascade-editor.tsx";
import { PipelineFlowPreview } from "./pipeline-flow-preview.tsx";
import { ResponsiveModal } from "./responsive-modal.tsx";
import { StageSkillsEditor } from "./stage-skills-editor.tsx";
import {
  EFFICIENCY_PRESET_META,
  REVIEW_ARBITRATION_MODE_LABELS,
  TRACK_LABELS,
} from "./status-badges.tsx";

export type ProjectConfigDrawerTab =
  | "gates"
  | "holdouts"
  | "models"
  | "skills"
  | "basics";

export interface ProjectConfigDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: readonly ProjectConfig[];
  readonly bbProjects?: readonly BbProjectOption[];
  readonly modelHealth: readonly ModelHealthRecord[];
  readonly globalSettings?: GlobalSettings | null;
  readonly initialBbProjectId?: string | null;
  readonly initialTab?: ProjectConfigDrawerTab;
  readonly onChanged?: () => void;
}

export function ProjectConfigDrawer({
  open,
  onOpenChange,
  projects,
  bbProjects = [],
  modelHealth,
  globalSettings = null,
  initialBbProjectId = null,
  initialTab = "gates",
  onChanged,
}: ProjectConfigDrawerProps) {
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

  const wasOpenRef = useRef(false);
  const projectChoicesRef = useRef(projectChoices);
  projectChoicesRef.current = projectChoices;

  const [selectedBbId, setSelectedBbId] = useState(
    initialBbProjectId ?? projectChoices[0]?.id ?? "",
  );
  const [activeTab, setActiveTab] = useState<ProjectConfigDrawerTab>(initialTab);
  // Avoid fetching stale selectedBbId on the opening render before effect syncs initialBbProjectId.
  const effectiveBbId =
    open && !wasOpenRef.current
      ? (initialBbProjectId ?? projectChoices[0]?.id ?? "")
      : selectedBbId;
  const {
    data: info,
    loading,
    error: loadError,
    refresh: refreshWorkspace,
  } = useProjectWorkspaceInfo(effectiveBbId || null, open);
  const [busy, setBusy] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const error = mutationError ?? loadError;

  // Add custom gate state
  const [gateKind, setGateKind] = useState<"fast" | "milestone">("fast");
  const [gateName, setGateName] = useState("");
  const [gateCmd, setGateCmd] = useState("");

  // Add holdout state
  const [holdoutName, setHoldoutName] = useState("");
  const [holdoutDesc, setHoldoutDesc] = useState("");
  const [holdoutCmd, setHoldoutCmd] = useState('sh "$HOLDOUT_SCRIPT"');
  const [holdoutScript, setHoldoutScript] = useState("#!/usr/bin/env sh\nset -e\n");

  // Project basics draft
  const [openspecRoot, setOpenspecRoot] = useState("");

  // Confirm delete target
  const [deleteConfirm, setDeleteConfirm] = useState<
    | { readonly type: "gate"; readonly kind: "fast" | "milestone"; readonly gate: GateCommand }
    | { readonly type: "holdout"; readonly slot: HoldoutSlot }
    | null
  >(null);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const next = initialBbProjectId ?? projectChoicesRef.current[0]?.id ?? "";
    setSelectedBbId(next);
    setActiveTab(initialTab);
    setMutationError(null);
    setDeleteConfirm(null);
    setGateName("");
    setGateCmd("");
    setHoldoutName("");
    setHoldoutDesc("");
  }, [initialBbProjectId, initialTab, open]);

  // If the drawer opened before dashboard projects finished loading, auto-select the first
  // available project once projectChoices arrives (without ever overriding a user selection).
  useEffect(() => {
    if (!open || selectedBbId || projectChoices.length === 0) return;
    const fallback = initialBbProjectId ?? projectChoices[0]?.id ?? "";
    if (fallback) {
      setSelectedBbId(fallback);
    }
  }, [initialBbProjectId, open, projectChoices, selectedBbId]);

  // Clear project-scoped transient inputs & dialogs when user switches project.
  const handleSelectProject = (nextBbId: string) => {
    setSelectedBbId(nextBbId);
    setMutationError(null);
    setDeleteConfirm(null);
    setGateName("");
    setGateCmd("");
    setHoldoutName("");
    setHoldoutDesc("");
  };

  useEffect(() => {
    if (info && (!effectiveBbId || info.project.bbProjectId === effectiveBbId)) {
      setOpenspecRoot(info.project.openspecRoot ?? "");
    }
  }, [effectiveBbId, info]);

  const activeInfoMatchesSelection = Boolean(
    info && (!effectiveBbId || info.project.bbProjectId === effectiveBbId),
  );

  const runMutation = async (
    key: string,
    fn: () => Promise<unknown>,
  ): Promise<boolean> => {
    if (!activeInfoMatchesSelection) return false;
    setBusy(key);
    setMutationError(null);
    try {
      await fn();
      await refreshWorkspace();
      onChanged?.();
      return true;
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const addGateCommand = async (
    kind: "fast" | "milestone",
    name: string,
    command: string,
  ) => {
    if (!info || !name.trim() || !command.trim()) return;
    const nextGate: GateCommand = {
      id: `gate_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name: name.trim(),
      command: command.trim(),
      timeoutSec: 180,
      required: true,
      enabled: true,
    };
    await runMutation(`add-gate-${name}`, () =>
      rpc.call("updateProjectConfig", {
        projectKey: info.project.projectKey,
        fastGates:
          kind === "fast"
            ? [...info.project.fastGates, nextGate]
            : info.project.fastGates,
        milestoneGates:
          kind === "milestone"
            ? [...info.project.milestoneGates, nextGate]
            : info.project.milestoneGates,
      }),
    );
  };

  const toggleGateEnabled = async (
    kind: "fast" | "milestone",
    gateId: string,
    enabled: boolean,
  ) => {
    if (!info) return;
    await runMutation(`toggle-${gateId}`, () =>
      rpc.call("updateProjectConfig", {
        projectKey: info.project.projectKey,
        fastGates:
          kind === "fast"
            ? info.project.fastGates.map((g) =>
                g.id === gateId ? { ...g, enabled } : g,
              )
            : info.project.fastGates,
        milestoneGates:
          kind === "milestone"
            ? info.project.milestoneGates.map((g) =>
                g.id === gateId ? { ...g, enabled } : g,
              )
            : info.project.milestoneGates,
      }),
    );
  };

  const handleConfirmDelete = async () => {
    if (!info || !deleteConfirm) return;
    let ok = false;
    if (deleteConfirm.type === "gate") {
      const { kind, gate } = deleteConfirm;
      ok = await runMutation(`del-gate-${gate.id}`, () =>
        rpc.call("updateProjectConfig", {
          projectKey: info.project.projectKey,
          fastGates:
            kind === "fast"
              ? info.project.fastGates.filter((g) => g.id !== gate.id)
              : info.project.fastGates,
          milestoneGates:
            kind === "milestone"
              ? info.project.milestoneGates.filter((g) => g.id !== gate.id)
              : info.project.milestoneGates,
        }),
      );
    } else {
      ok = await runMutation(`del-ho-${deleteConfirm.slot.id}`, () =>
        rpc.call("deleteHoldout", {
          projectKey: info.project.projectKey,
          holdoutId: deleteConfirm.slot.id,
        }),
      );
    }
    if (ok) {
      setDeleteConfirm(null);
    }
  };

  const existingCommands = useMemo(() => {
    const set = new Set<string>();
    for (const g of info?.project.fastGates ?? []) set.add(g.command);
    for (const g of info?.project.milestoneGates ?? []) set.add(g.command);
    return set;
  }, [info]);

  return (
    <>
      <ResponsiveModal
        open={open}
        onOpenChange={onOpenChange}
        title="项目级配置（外置 0 侵入）"
        description="无需先启动 Run，即可预先配置项目的 Host 门禁命令、自动探测脚本、外置 Holdout 槽与项目模型池覆盖。"
        desktopMaxWidthClass="sm:max-w-2xl"
        footer={
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        }
      >
        <div className="space-y-4">
          {projectChoices.length > 0 ? (
            <div className="space-y-1.5">
              <Label>选择项目</Label>
              <Select value={effectiveBbId} onValueChange={handleSelectProject}>
                <SelectTrigger>
                  <SelectValue placeholder="选择一个 BB 项目" />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {projectChoices.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <EmptyStatePanel>暂无可配置的 BB 项目。</EmptyStatePanel>
          )}

          {error ? (
            <Alert variant="destructive">
              <Icon name="AlertCircle" className="size-4" />
              <AlertDescription className="sh-wrap-safe">{error}</AlertDescription>
            </Alert>
          ) : null}

          {loading && !info ? (
            <DelayedLoading>
              <div className="space-y-3">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-32 w-full rounded-lg" />
              </div>
            </DelayedLoading>
          ) : info ? (
            <>
              {/* Workspace Readiness Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill
                  variant="secondary"
                  size="sm"
                  className={
                    info.openspecDetected ? "sh-badge-success" : "sh-badge-warning"
                  }
                >
                  {info.specLocation === "external_managed"
                    ? `外置托管 · 0 侵入 (${info.changes.length} 变更)`
                    : info.specLocation === "external_custom"
                      ? `自定义外置目录 (${info.changes.length} 变更)`
                      : info.openspecDetected
                        ? `仓库内 openspec/ (${info.changes.length} 变更)`
                        : "未检测到 openspec/"}
                </Pill>
                <Pill
                  variant="secondary"
                  size="sm"
                  className={
                    info.openspecCliAvailable ? "sh-badge-info" : undefined
                  }
                >
                  {info.openspecCliAvailable
                    ? "openspec CLI 可用"
                    : "内置原生校验/归档"}
                </Pill>
                <Pill variant="outline" size="sm">
                  Fast {info.project.fastGates.length} · Milestone{" "}
                  {info.project.milestoneGates.length} · Holdout{" "}
                  {info.holdouts.length}
                </Pill>
              </div>
              {info.openspecRoot ? (
                <div className="sh-wrap-safe rounded-md border border-border bg-muted/20 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                  当前解析路径：{info.openspecRoot}
                </div>
              ) : null}

              <Tabs
                value={activeTab}
                onValueChange={(v) => setActiveTab(v as ProjectConfigDrawerTab)}
                className="space-y-3"
              >
                <HorizontalFadeStrip>
                  <TabsList className="inline-flex w-max min-w-full justify-start sm:w-fit sm:min-w-0">
                    <TabsTrigger value="gates" className="shrink-0">
                      Host 门禁命令
                    </TabsTrigger>
                    <TabsTrigger value="holdouts" className="shrink-0">
                      外置 Holdout ({info.holdouts.length})
                    </TabsTrigger>
                    <TabsTrigger value="models" className="shrink-0">
                      项目模型覆盖
                    </TabsTrigger>
                    <TabsTrigger value="skills" className="shrink-0">
                      阶段 Skill 覆盖
                    </TabsTrigger>
                    <TabsTrigger value="basics" className="shrink-0">
                      默认轨与路径
                    </TabsTrigger>
                  </TabsList>
                </HorizontalFadeStrip>

                {/* Tab 1: Auto-Detected & Configured Gates */}
                <TabsContent value="gates" className="space-y-4">
                  {info.detectedGates.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-muted-foreground">
                        自动探测到的推荐检查命令（一键添加）
                      </div>
                      <div className={SETTINGS_CARD_CLASS}>
                        <SettingsListRows label="推荐门禁命令">
                          {info.detectedGates.map((s) => {
                            const added = existingCommands.has(s.command);
                            return (
                              <SettingsListItem
                                key={`${s.kind}-${s.command}`}
                                title={s.name}
                                badge={s.kind === "fast" ? "Fast" : "Milestone"}
                                meta={[s.source]}
                                description={
                                  <span className="sh-wrap-safe font-mono">
                                    $ {s.command}
                                  </span>
                                }
                                control={
                                  added ? (
                                    <Pill
                                      variant="secondary"
                                      size="sm"
                                      className="sh-badge-success"
                                    >
                                      已添加
                                    </Pill>
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={busy !== null}
                                      onClick={() =>
                                        void addGateCommand(
                                          s.kind,
                                          s.name,
                                          s.command,
                                        )
                                      }
                                    >
                                      <Icon name="Plus" />
                                      添加
                                    </Button>
                                  )
                                }
                              />
                            );
                          })}
                        </SettingsListRows>
                      </div>
                    </div>
                  ) : null}

                  {(["fast", "milestone"] as const).map((kind) => {
                    const list =
                      kind === "fast"
                        ? info.project.fastGates
                        : info.project.milestoneGates;
                    return (
                      <div key={kind} className="space-y-2">
                        <div className="text-xs font-medium text-muted-foreground">
                          {kind === "fast"
                            ? "已配置 Fast 门禁（每波次后执行）"
                            : "已配置 Milestone 门禁（审查收敛后执行）"}{" "}
                          ({list.length})
                        </div>
                        {list.length === 0 ? (
                          <EmptyStatePanel className="py-4">
                            尚未配置此阶段检查命令。
                          </EmptyStatePanel>
                        ) : (
                          <div className={SETTINGS_CARD_CLASS}>
                            <SettingsListRows label={`${kind} 门禁列表`}>
                              {list.map((g) => (
                                <SettingsListItem
                                  key={g.id}
                                  title={g.name}
                                  description={
                                    <span className="sh-wrap-safe font-mono">
                                      $ {g.command}
                                    </span>
                                  }
                                  control={
                                    <div className="flex items-center gap-2">
                                      <Switch
                                        checked={g.enabled}
                                        disabled={busy !== null}
                                        aria-label={`启用 ${g.name}`}
                                        onCheckedChange={(checked) =>
                                          void toggleGateEnabled(kind, g.id, checked)
                                        }
                                      />
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="ghost"
                                        aria-label={`删除 ${g.name}`}
                                        disabled={busy !== null}
                                        onClick={() =>
                                          setDeleteConfirm({
                                            type: "gate",
                                            kind,
                                            gate: g,
                                          })
                                        }
                                        className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                                      >
                                        <Icon name="Trash2" />
                                      </Button>
                                    </div>
                                  }
                                />
                              ))}
                            </SettingsListRows>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Quick inline add custom gate */}
                  <div className="space-y-3 rounded-lg border border-border p-3.5">
                    <div className="text-sm font-medium text-foreground">
                      添加自定义 Host 检查命令
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label>阶段</Label>
                        <Select
                          value={gateKind}
                          onValueChange={(v) =>
                            setGateKind(v as "fast" | "milestone")
                          }
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent data-bb-plugin="spec-harness">
                            <SelectItem value="fast">Fast 门禁</SelectItem>
                            <SelectItem value="milestone">Milestone 门禁</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label>名称</Label>
                        <Input
                          value={gateName}
                          onChange={(e) => setGateName(e.target.value)}
                          placeholder="例如: Typecheck"
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Shell 命令</Label>
                      <Input
                        value={gateCmd}
                        onChange={(e) => setGateCmd(e.target.value)}
                        placeholder="例如: npm run typecheck"
                        className="font-mono"
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          busy !== null || !gateName.trim() || !gateCmd.trim()
                        }
                        onClick={async () => {
                          await addGateCommand(gateKind, gateName, gateCmd);
                          setGateName("");
                          setGateCmd("");
                        }}
                      >
                        <Icon name="Plus" />
                        保存检查命令
                      </Button>
                    </div>
                  </div>
                </TabsContent>

                {/* Tab 2: External Holdout Slots */}
                <TabsContent value="holdouts" className="space-y-4">
                  {info.holdouts.length === 0 ? (
                    <EmptyStatePanel className="py-5">
                      尚未配置外置 Holdout 验收场景槽（仅保存在插件私有目录，Worker 不可见）。
                    </EmptyStatePanel>
                  ) : (
                    <div className={SETTINGS_CARD_CLASS}>
                      <SettingsListRows label="外置 Holdout 列表">
                        {info.holdouts.map((slot) => (
                          <SettingsListItem
                            key={slot.id}
                            title={slot.name}
                            description={
                              <div className="space-y-0.5">
                                {slot.description ? (
                                  <div className="sh-wrap-safe">
                                    {slot.description}
                                  </div>
                                ) : null}
                                <div className="sh-wrap-safe font-mono">
                                  $ {slot.command}
                                </div>
                              </div>
                            }
                            control={
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                aria-label={`删除 ${slot.name}`}
                                disabled={busy !== null}
                                onClick={() =>
                                  setDeleteConfirm({ type: "holdout", slot })
                                }
                                className={`${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} text-muted-foreground hover:text-destructive`}
                              >
                                <Icon name="Trash2" />
                              </Button>
                            }
                          />
                        ))}
                      </SettingsListRows>
                    </div>
                  )}

                  <div className="space-y-3 rounded-lg border border-border p-3.5">
                    <div className="text-sm font-medium text-foreground">
                      新增外置 Holdout 场景槽
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label>名称</Label>
                        <Input
                          value={holdoutName}
                          onChange={(e) => setHoldoutName(e.target.value)}
                          placeholder="例如: Contract Smoke"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>说明 (可选)</Label>
                        <Input
                          value={holdoutDesc}
                          onChange={(e) => setHoldoutDesc(e.target.value)}
                          placeholder="验证关键外部行为"
                        />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>执行命令</Label>
                      <Input
                        value={holdoutCmd}
                        onChange={(e) => setHoldoutCmd(e.target.value)}
                        className="font-mono"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>脚本内容 ($HOLDOUT_SCRIPT)</Label>
                      <Textarea
                        value={holdoutScript}
                        onChange={(e) => setHoldoutScript(e.target.value)}
                        rows={4}
                        className="font-mono"
                      />
                    </div>
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          busy !== null ||
                          !holdoutName.trim() ||
                          !holdoutCmd.trim()
                        }
                        onClick={() =>
                          void runMutation("save-holdout", async () => {
                            await rpc.call("saveHoldout", {
                              projectKey: info.project.projectKey,
                              slot: {
                                id: `ho_${Date.now().toString(36)}`,
                                name: holdoutName.trim(),
                                description: holdoutDesc.trim(),
                                command: holdoutCmd.trim(),
                                scriptContent: holdoutScript,
                                timeoutSec: 180,
                                enabled: true,
                              },
                            });
                            setHoldoutName("");
                            setHoldoutDesc("");
                          })
                        }
                      >
                        <Icon name="Plus" />
                        保存 Holdout 槽
                      </Button>
                    </div>
                  </div>
                </TabsContent>

                {/* Tab 3: Project-Level Model Cascade Overrides */}
                <TabsContent value="models">
                  <ModelCascadeEditor
                    key={`models-${info.project.projectKey}`}
                    cascades={info.effectiveCascades}
                    modelHealth={modelHealth}
                    projectKey={info.project.projectKey}
                    projectOverrides={info.project.cascadeOverrides}
                    hostId={info.project.hostId}
                    onChanged={() => {
                      void refreshWorkspace();
                      onChanged?.();
                    }}
                  />
                </TabsContent>

                {/* Tab 3b: Project-Level Stage Skills Overrides */}
                <TabsContent value="skills">
                  <StageSkillsEditor
                    key={`skills-${info.project.projectKey}`}
                    value={info.effectiveStageSkills}
                    projectOverrides={info.project.stageSkillsOverrides}
                    bbProjectId={info.project.bbProjectId}
                    disabled={busy !== null || loading || !activeInfoMatchesSelection}
                    onChangeStageSkills={async (st, skills) => {
                      await runMutation(`proj-skills-${st}`, () =>
                        rpc.call("updateProjectConfig", {
                          projectKey: info.project.projectKey,
                          stageSkillsOverrides: {
                            ...info.project.stageSkillsOverrides,
                            [st]: skills,
                          },
                        }),
                      );
                    }}
                    onResetStageOverride={async (st) => {
                      const next = { ...info.project.stageSkillsOverrides };
                      delete next[st];
                      await runMutation(`proj-skills-reset-${st}`, () =>
                        rpc.call("updateProjectConfig", {
                          projectKey: info.project.projectKey,
                          stageSkillsOverrides: next,
                        }),
                      );
                    }}
                  />
                </TabsContent>

                {/* Tab 4: Project Track, Inheritance & Efficiency Overrides */}
                <TabsContent value="basics" className="space-y-4">
                  {(() => {
                    const effectiveProjectEff = resolveEffectiveEfficiency(
                      globalSettings?.efficiency ?? DEFAULT_EFFICIENCY_CONFIG,
                      info.project.efficiencyOverride,
                      null,
                    );
                    const matchedOverridePreset = info.project.efficiencyOverride
                      ? detectEfficiencyPreset(effectiveProjectEff)
                      : null;
                    const effectiveTrack =
                      info.project.defaultTrack ??
                      globalSettings?.defaultTrack ??
                      "standard";
                    const effectiveIsolation =
                      info.project.parallelIsolationOverride ??
                      globalSettings?.failover.parallelIsolation ??
                      "auto";
                    return (
                      <>
                        <PipelineFlowPreview
                          efficiency={effectiveProjectEff}
                          p0WaiverPolicy={
                            globalSettings?.p0WaiverPolicy ?? "human_ui_only"
                          }
                          defaultTrack={effectiveTrack}
                          parallelReviewers={
                            globalSettings?.failover.parallelReviewers ?? 1
                          }
                          parallelIsolation={effectiveIsolation}
                          autoApprovePlan={globalSettings?.autoApprovePlan ?? false}
                          compact
                        />

                        <div className={SETTINGS_CARD_CLASS}>
                          <SettingsRowList>
                            <SettingsRow>
                              <SettingsWithControl
                                label="本项目默认启动入口模式"
                                labelBadge={
                                  info.project.defaultEntryMode
                                    ? "本项目已覆盖"
                                    : "继承全局"
                                }
                                description="选择「智能动态 (auto)」由强模型按真实代码难度动态定级；选继承全局则跟随设置页"
                              >
                                <Select
                                  value={
                                    info.project.defaultEntryMode ?? "__inherit__"
                                  }
                                  onValueChange={(v) =>
                                    void runMutation("proj-entry-mode", () =>
                                      rpc.call("updateProjectConfig", {
                                        projectKey: info.project.projectKey,
                                        defaultEntryMode:
                                          v === "__inherit__"
                                            ? null
                                            : (v as EntryMode),
                                      }),
                                    )
                                  }
                                >
                                  <SelectTrigger className="w-full sm:w-60">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent data-bb-plugin="spec-harness">
                                    <SelectItem value="__inherit__">
                                      继承全局（
                                      {(globalSettings?.defaultEntryMode ?? "auto") ===
                                      "auto"
                                        ? "智能动态 auto"
                                        : "显式固定轨"}
                                      ）
                                    </SelectItem>
                                    <SelectItem value="auto">
                                      智能动态 (auto · 推荐)
                                    </SelectItem>
                                    <SelectItem value="explicit">
                                      显式固定交付轨
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </SettingsWithControl>
                            </SettingsRow>
                            <SettingsRow>
                              <SettingsWithControl
                                label="本项目默认交付轨"
                                labelBadge={
                                  info.project.defaultTrack ? "本项目已覆盖" : "继承全局"
                                }
                                description="选择继承全局时将跟随全局设置页中的默认交付轨"
                              >
                                <Select
                                  value={info.project.defaultTrack ?? "__inherit__"}
                                  onValueChange={(v) =>
                                    void runMutation("proj-track", () =>
                                      rpc.call("updateProjectConfig", {
                                        projectKey: info.project.projectKey,
                                        defaultTrack:
                                          v === "__inherit__" ? null : (v as Track),
                                      }),
                                    )
                                  }
                                >
                                  <SelectTrigger className="w-full sm:w-52">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent data-bb-plugin="spec-harness">
                                    <SelectItem value="__inherit__">
                                      继承全局（
                                      {
                                        TRACK_LABELS[
                                          globalSettings?.defaultTrack ?? "standard"
                                        ]
                                      }
                                      ）
                                    </SelectItem>
                                    {TRACKS.map((t) => (
                                      <SelectItem key={t} value={t}>
                                        {TRACK_LABELS[t]}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </SettingsWithControl>
                            </SettingsRow>
                            <SettingsRow>
                              <SettingsWithControl
                                label="本项目并行波次隔离策略"
                                labelBadge={
                                  info.project.parallelIsolationOverride
                                    ? "本项目已覆盖"
                                    : "继承全局"
                                }
                                description="重型依赖仓库或跨目录重构可按项目单独覆写为同目录无重叠并行"
                              >
                                <Select
                                  value={
                                    info.project.parallelIsolationOverride ??
                                    "__inherit__"
                                  }
                                  onValueChange={(v) =>
                                    void runMutation("proj-isolation", () =>
                                      rpc.call("updateProjectConfig", {
                                        projectKey: info.project.projectKey,
                                        parallelIsolationOverride:
                                          v === "__inherit__"
                                            ? null
                                            : (v as ParallelIsolationMode),
                                      }),
                                    )
                                  }
                                >
                                  <SelectTrigger className="w-full sm:w-52">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent data-bb-plugin="spec-harness">
                                    <SelectItem value="__inherit__">
                                      继承全局默认
                                    </SelectItem>
                                    {PARALLEL_ISOLATION_MODES.map((m) => (
                                      <SelectItem key={m} value={m}>
                                        {m === "auto"
                                          ? "智能按需选择"
                                          : m === "in_place"
                                            ? "始终同目录无重叠并行"
                                            : "始终隔离 Worktree"}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </SettingsWithControl>
                            </SettingsRow>
                            <SettingsRow>
                              <SettingsWithControl
                                label="本项目效率与仲裁策略覆盖"
                                labelBadge={
                                  info.project.efficiencyOverride
                                    ? matchedOverridePreset &&
                                      matchedOverridePreset !== "custom"
                                      ? `已覆盖：${EFFICIENCY_PRESET_META[matchedOverridePreset].title}`
                                      : `已自定义覆盖 ${Object.keys(info.project.efficiencyOverride).length} 项`
                                    : "继承全局"
                                }
                                description="可一键为本项目套用预设，或展开下方按需微调单项；修改实时生效"
                                controlPlacement="below"
                              >
                                <div className="space-y-3">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={
                                        !info.project.efficiencyOverride
                                          ? "default"
                                          : "outline"
                                      }
                                      disabled={busy !== null}
                                      onClick={() =>
                                        void runMutation("proj-eff-inherit", () =>
                                          rpc.call("updateProjectConfig", {
                                            projectKey: info.project.projectKey,
                                            efficiencyOverride: null,
                                          }),
                                        )
                                      }
                                    >
                                      继承全局默认
                                    </Button>
                                    {EFFICIENCY_PRESET_IDS.map(
                                      (presetId: EfficiencyPresetId) => (
                                        <Button
                                          key={presetId}
                                          type="button"
                                          size="sm"
                                          variant={
                                            matchedOverridePreset === presetId
                                              ? "default"
                                              : "outline"
                                          }
                                          disabled={busy !== null}
                                          onClick={() =>
                                            void runMutation(`proj-eff-${presetId}`, () =>
                                              rpc.call("updateProjectConfig", {
                                                projectKey: info.project.projectKey,
                                                efficiencyOverride:
                                                  EFFICIENCY_PRESETS[presetId],
                                              }),
                                            )
                                          }
                                        >
                                          {EFFICIENCY_PRESET_META[presetId].title}
                                        </Button>
                                      ),
                                    )}
                                  </div>

                            <Collapsible>
                              <CollapsibleTrigger asChild>
                                <Button type="button" variant="ghost" size="sm">
                                  <Icon name="SlidersHorizontal" />
                                  {info.project.efficiencyOverride
                                    ? `展开 / 调整单项覆盖（已覆盖 ${Object.keys(info.project.efficiencyOverride).length} 项）`
                                    : "展开项目级单项覆盖"}
                                </Button>
                              </CollapsibleTrigger>
                              <CollapsibleContent className="mt-2 space-y-2.5 rounded-md border border-border p-3">
                                {(() => {
                                  const ov = info.project.efficiencyOverride ?? {};
                                  const updateOv = (
                                    key: keyof EfficiencyPatch,
                                    raw: string,
                                  ) => {
                                    const next: EfficiencyPatch = { ...ov };
                                    if (raw === "__inherit__") {
                                      delete next[key];
                                    } else if (key === "strictSeparatePreflight") {
                                      next.strictSeparatePreflight = raw === "true";
                                    } else {
                                      (next as Record<string, unknown>)[key] = raw;
                                    }
                                    void runMutation(`proj-eff-${key}`, () =>
                                      rpc.call("updateProjectConfig", {
                                        projectKey: info.project.projectKey,
                                        efficiencyOverride:
                                          Object.keys(next).length > 0 ? next : null,
                                      }),
                                    );
                                  };
                                  return (
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                      <div className="space-y-1">
                                        <Label>Review 复用策略</Label>
                                        <Select
                                          value={ov.reviewReuseMode ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "reviewReuseMode",
                                              v as ReviewReuseMode | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {REVIEW_REUSE_MODES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {m === "incremental_reuse"
                                                  ? "复用增量复验"
                                                  : "每轮新开冷审"}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>Round 2+ 复验面板</Label>
                                        <Select
                                          value={ov.reviewReverifyPanelMode ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "reviewReverifyPanelMode",
                                              v as ReviewReverifyPanelMode | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {REVIEW_REVERIFY_PANEL_MODES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {m === "full_panel"
                                                  ? "全员复验"
                                                  : m === "raising_plus_one"
                                                    ? "提错者 + 1 复核"
                                                    : "单主审复验"}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>波次首次失败热修</Label>
                                        <Select
                                          value={ov.warmWorkerFixMode ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "warmWorkerFixMode",
                                              v as WarmWorkerFixMode | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {WARM_WORKER_FIX_MODES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {m === "first_failure"
                                                  ? "唤醒原 Worker 热修"
                                                  : "始终新开 Remediation"}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>Review Diff 投喂</Label>
                                        <Select
                                          value={ov.reviewDiffMode ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "reviewDiffMode",
                                              v as ReviewDiffMode | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {REVIEW_DIFF_MODES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {m === "auto"
                                                  ? "按阈值自动切换"
                                                  : m === "inline_full"
                                                    ? "始终全量内联"
                                                    : "始终波次索引按需读"}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>Review 误报/分歧仲裁时机</Label>
                                        <Select
                                          value={ov.reviewArbitrationMode ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "reviewArbitrationMode",
                                              v as ReviewArbitrationMode | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {REVIEW_ARBITRATION_MODES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {REVIEW_ARBITRATION_MODE_LABELS[m]}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>Simplify 策略</Label>
                                        <Select
                                          value={ov.simplifyPolicy ?? "__inherit__"}
                                          onValueChange={(v) =>
                                            updateOv(
                                              "simplifyPolicy",
                                              v as SimplifyPolicy | "__inherit__",
                                            )
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            {SIMPLIFY_POLICIES.map((m) => (
                                              <SelectItem key={m} value={m}>
                                                {m === "conditional"
                                                  ? "按体量条件触发"
                                                  : m === "always"
                                                    ? "始终执行"
                                                    : "关闭跳过"}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>

                                      <div className="space-y-1">
                                        <Label>Strict 独立 Preflight</Label>
                                        <Select
                                          value={
                                            ov.strictSeparatePreflight === undefined
                                              ? "__inherit__"
                                              : ov.strictSeparatePreflight
                                                ? "true"
                                                : "false"
                                          }
                                          onValueChange={(v) =>
                                            updateOv("strictSeparatePreflight", v)
                                          }
                                        >
                                          <SelectTrigger>
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent data-bb-plugin="spec-harness">
                                            <SelectItem value="__inherit__">继承全局</SelectItem>
                                            <SelectItem value="false">合并进 Plan（推荐）</SelectItem>
                                            <SelectItem value="true">运行独立 Preflight</SelectItem>
                                          </SelectContent>
                                        </Select>
                                      </div>
                                    </div>
                                  );
                                })()}
                              </CollapsibleContent>
                            </Collapsible>
                          </div>
                        </SettingsWithControl>
                      </SettingsRow>
                      <SettingsRow>
                        <SettingsWithControl
                          label="OpenSpec 根目录覆盖"
                          labelBadge={
                            info.project.openspecRoot ? "本项目已覆盖" : "继承全局"
                          }
                          description="留空按全局策略自动解析（外置托管优先，自动兼容已有仓库 openspec/）；可填外部绝对路径，或填 external / repo"
                          controlPlacement="below"
                        >
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <Input
                              value={openspecRoot}
                              onChange={(e) => setOpenspecRoot(e.target.value)}
                              placeholder="留空自动；或填 ~/specs/project/openspec、external、repo"
                              className="flex-1 font-mono"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() =>
                                void runMutation("proj-openspec", () =>
                                  rpc.call("updateProjectConfig", {
                                    projectKey: info.project.projectKey,
                                    openspecRoot: openspecRoot.trim() || null,
                                  }),
                                )
                              }
                            >
                              保存路径
                            </Button>
                          </div>
                        </SettingsWithControl>
                      </SettingsRow>
                    </SettingsRowList>
                  </div>
                      </>
                    );
                  })()}
                </TabsContent>
              </Tabs>
            </>
          ) : null}
        </div>
      </ResponsiveModal>

      <ConfirmDeleteDialog
        open={deleteConfirm !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && busy === null) setDeleteConfirm(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={
            deleteConfirm?.type === "gate"
              ? "删除 Host 检查命令"
              : "删除外置 Holdout 槽"
          }
          description={
            <div className="space-y-2">
              <div>
                {deleteConfirm?.type === "gate"
                  ? `确认删除检查命令“${deleteConfirm.gate.name}”？后续门禁执行将不再包含此命令。`
                  : deleteConfirm?.type === "holdout"
                    ? `确认永久删除外置 Holdout 场景槽“${deleteConfirm.slot.name}”及其私有脚本？`
                    : ""}
              </div>
              {mutationError ? (
                <div className="sh-wrap-safe rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                  {mutationError}
                </div>
              ) : null}
            </div>
          }
          confirmLabel={busy ? "删除中..." : "确认删除"}
          pending={busy !== null}
          onCancel={() => setDeleteConfirm(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      </ConfirmDeleteDialog>
    </>
  );
}
