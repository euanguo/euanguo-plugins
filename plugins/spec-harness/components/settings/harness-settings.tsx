import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SettingsRow,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { useHarnessDashboard } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  ANTI_GOODHART_ENFORCEMENT_MODES,
  ANTI_GOODHART_RULE_IDS,
  type AntiGoodhartEnforcementMode,
  type AntiGoodhartRuleId,
  DEFAULT_EFFICIENCY_CONFIG,
  EFFICIENCY_PRESETS,
  EFFICIENCY_PRESET_IDS,
  type EfficiencyConfig,
  type EntryMode,
  type GlobalSettings,
  OUT_OF_SCOPE_REVIEW_MODES,
  type OutOfScopeReviewMode,
  P0_WAIVER_POLICIES,
  type P0WaiverPolicy,
  PARALLEL_ISOLATION_MODES,
  type ParallelIsolationMode,
  PARENT_DELIVERY_SIGNOFF_MODES,
  type ParentDeliverySignOffMode,
  PARENT_LEAD_AUTONOMY_MODES,
  type ParentLeadAutonomyMode,
  PARENT_MILESTONE_REVIEW_MODES,
  type ParentMilestoneReviewMode,
  PARENT_NOTIFICATION_MODES,
  type ParentNotificationMode,
  REVIEW_ARBITRATION_MODES,
  type ReviewArbitrationMode,
  REVIEW_DIFF_MODES,
  type ReviewDiffMode,
  REVIEW_REUSE_MODES,
  type ReviewReuseMode,
  REVIEW_REVERIFY_PANEL_MODES,
  type ReviewReverifyPanelMode,
  SCOPE_ENFORCEMENT_MODES,
  type ScopeEnforcementMode,
  SIMPLIFY_POLICIES,
  type SimplifyPolicy,
  SPEC_STORAGE_MODES,
  type SpecStorageMode,
  TRACKS,
  type Track,
  WARM_WORKER_FIX_MODES,
  type WarmWorkerFixMode,
  detectEfficiencyPreset,
} from "../../lib/schemas.ts";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { PipelineFlowPreview } from "../shared/pipeline-flow-preview.tsx";
import { ProjectConfigDrawer } from "../shared/project-config-drawer.tsx";
import { StageSkillsEditor } from "../shared/stage-skills-editor.tsx";
import {
  EFFICIENCY_PRESET_META,
  P0_WAIVER_POLICY_LABELS,
  REVIEW_ARBITRATION_MODE_LABELS,
  TRACK_LABELS,
} from "../shared/status-badges.tsx";

const RULE_LABELS: Record<AntiGoodhartRuleId, string> = {
  "test-skip-added": "拦截新增 .skip / .only / pytest.skip",
  "test-file-deleted": "拦截删除测试文件",
  "assertion-drop": "拦截测试断言净减少",
  "threshold-downgrade": "拦截清零门槛与 lint/类型禁用注释暴增",
  "protected-path": "拦截受保护路径改动（Tier 1 硬红线）",
  "out-of-scope": "范围治理：柔性模式下拦截未申报越界，严格模式下拦截全部越界",
  "type-escape-added": "标记生产代码新增 as unknown as / as any 类型逃逸（仅告警供审）",
};

export function HarnessSettingsSection() {
  const rpc = useRpc<SpecHarnessRpcContract>();
  const { data, loading, refresh } = useHarnessDashboard();
  const [draft, setDraft] = useState<GlobalSettings | null>(null);
  const [protectedText, setProtectedText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [projectConfigOpen, setProjectConfigOpen] = useState(false);

  const patchDraft = (next: GlobalSettings) => {
    setDraft(next);
    setDirty(true);
    setMessage(null);
  };

  useEffect(() => {
    if (!data?.settings) return;
    if (!dirty) {
      setDraft(data.settings);
      setProtectedText(
        (data.settings.antiGoodhart?.protectedGlobs ?? []).join("\n"),
      );
    } else {
      setDraft((prev) =>
        prev ? { ...prev, cascades: data.settings.cascades } : data.settings,
      );
    }
  }, [data?.settings, dirty]);

  if (loading && !draft) {
    return (
      <DelayedLoading>
        <div className="space-y-6 pb-8" data-bb-plugin="spec-harness">
          <div className="space-y-3">
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-44 w-full rounded-lg" />
          </div>
          <div className="space-y-3">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-36 w-full rounded-lg" />
          </div>
        </div>
      </DelayedLoading>
    );
  }
  if (!draft) return null;

  const resetDraft = () => {
    if (!data?.settings) return;
    setDraft(data.settings);
    setProtectedText(data.settings.antiGoodhart.protectedGlobs.join("\n"));
    setDirty(false);
    setError(null);
    setMessage(null);
  };

  const saveDraft = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const protectedGlobs = protectedText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const next: GlobalSettings = {
        ...draft,
        antiGoodhart: {
          ...draft.antiGoodhart,
          protectedGlobs,
        },
      };
      await rpc.call("updateSettings", { settings: next });
      setDraft(next);
      setDirty(false);
      setMessage("全局策略已保存，下一次派发与门禁立即生效。");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleBuiltinRule = (ruleId: AntiGoodhartRuleId, enabled: boolean) => {
    const current = new Set(draft.antiGoodhart.disabledBuiltins);
    if (enabled) current.delete(ruleId);
    else current.add(ruleId);
    patchDraft({
      ...draft,
      antiGoodhart: {
        ...draft.antiGoodhart,
        disabledBuiltins: Array.from(current),
      },
    });
  };

  const eff: EfficiencyConfig = {
    ...DEFAULT_EFFICIENCY_CONFIG,
    ...(draft.efficiency ?? {}),
  };
  const activePreset = detectEfficiencyPreset(eff);
  const patchEfficiency = (partial: Partial<EfficiencyConfig>) =>
    patchDraft({
      ...draft,
      efficiency: { ...eff, ...partial },
    });

  const customizedEffCount = (
    Object.keys(DEFAULT_EFFICIENCY_CONFIG) as Array<keyof EfficiencyConfig>
  ).filter((k) => eff[k] !== DEFAULT_EFFICIENCY_CONFIG[k]).length;

  const mountedSkillTotal = Object.values(draft.stageSkills).reduce(
    (sum, list) => sum + list.length,
    0,
  );

  return (
    <div className="space-y-6 pb-12" data-bb-plugin="spec-harness">
      {error ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertDescription className="sh-wrap-safe">{error}</AlertDescription>
        </Alert>
      ) : null}
      {message ? (
        <Alert className="sh-surface-success">
          <Icon name="Info" className="size-4" />
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Concise 3-Step Onboarding Strip */}
      <Collapsible defaultOpen={false}>
        <div className="rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Icon name="Info" className="size-4 shrink-0 text-primary" />
              <span className="font-medium text-foreground">日常用法</span>
              <span>1. 主对话敲定方案</span>
              <span>→</span>
              <span>2. 输入 @Spec Harness 交给状态机</span>
              <span>→</span>
              <span>3. 仅在关键审批 / 仲裁 / 完成时收通知</span>
            </div>
            <CollapsibleTrigger asChild>
              <Button type="button" size="sm" variant="ghost">
                快捷入口
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className="mt-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
            任意对话支持 <span className="font-mono">@Spec Harness</span>、
            <span className="font-mono">/spec-harness</span> 或快捷键{" "}
            <span className="font-mono">⌘⇧H</span> 直接建档、启动与审批；大需求交给
            Worker 子线程并发实现，1–3 文件小改建议直接在主对话完成。
          </CollapsibleContent>
        </div>
      </Collapsible>

      {/* Section 1: Execution Strategy, Presets & Live Pipeline Simulator */}
      <SettingsSection
        title="执行策略、默认入口与动态流程预览"
        description="默认启用「智能动态 (auto)」入口：强模型读完代码后按 4 档难度生成本次临时预设；下方三套效率预设作为起始默认基线，所有策略均可在项目或单次交付中覆盖。"
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setProjectConfigOpen(true)}
          >
            <Icon name="SlidersHorizontal" />
            项目级覆盖配置
          </Button>
        }
      >
        <div className="space-y-4">
          <SettingsRowList>
            <SettingsRow>
              <SettingsWithControl
                label="默认启动入口模式"
                labelBadge={
                  (draft.defaultEntryMode ?? "auto") === "auto"
                    ? "智能动态 (推荐)"
                    : "显式固定轨道"
                }
                description={
                  (draft.defaultEntryMode ?? "auto") === "auto"
                    ? "推荐：由强模型读完代码后动态定级并生成本次临时工作流预设（随 Plan 一次确认），受 7 项 Host 安全底线与 E3 运行期棘轮自动兜底。"
                    : "固定模式：每次启动按下方「默认交付轨」直接进入对应轨道，不启用动态临时预设与 E3 自动升档。"
                }
              >
                <Select
                  value={draft.defaultEntryMode ?? "auto"}
                  onValueChange={(v) =>
                    patchDraft({ ...draft, defaultEntryMode: v as EntryMode })
                  }
                >
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    <SelectItem value="auto">智能动态 (auto · 推荐)</SelectItem>
                    <SelectItem value="explicit">显式固定交付轨</SelectItem>
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>
          </SettingsRowList>

          {/* 3 Visual Preset Cards */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {EFFICIENCY_PRESET_IDS.map((presetId) => {
              const meta = EFFICIENCY_PRESET_META[presetId];
              const isSelected = activePreset === presetId;
              return (
                <Card
                  key={presetId}
                  className={`flex flex-col justify-between gap-2.5 p-3 transition-colors ${
                    isSelected ? "border-primary bg-accent/45" : "bg-card"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {meta.title}
                      </span>
                      {isSelected ? (
                        <Badge variant="default">当前</Badge>
                      ) : presetId === "balanced" ? (
                        <Badge variant="secondary">推荐</Badge>
                      ) : null}
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {meta.subtitle}
                    </p>
                  </div>
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1">
                      {meta.highlights.map((tag) => (
                        <Pill key={tag} variant="outline" size="sm">
                          {tag}
                        </Pill>
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={isSelected ? "secondary" : "outline"}
                      className="w-full"
                      onClick={() => patchEfficiency(EFFICIENCY_PRESETS[presetId])}
                    >
                      {isSelected ? "当前已选中" : "应用此预设"}
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Interactive Live Pipeline Mock Simulator */}
          <PipelineFlowPreview
            efficiency={eff}
            p0WaiverPolicy={draft.p0WaiverPolicy ?? "human_ui_only"}
            defaultTrack={draft.defaultTrack}
            parallelReviewers={draft.failover.parallelReviewers ?? 1}
            parallelIsolation={draft.failover.parallelIsolation ?? "auto"}
            autoApprovePlan={draft.autoApprovePlan}
          />

          {/* High-Leverage Arbitration & P0 Guardrail Controls */}
          <SettingsRowList>
            <SettingsRow>
              <SettingsWithControl
                label="Review 误报 / 分歧单轮仲裁时机"
                description="遇到疑似误报或异构双审打架时唤醒主线程高级模型一锤定音（每条缺陷最多申诉 1 次，绝不扯皮）"
              >
                <Select
                  value={eff.reviewArbitrationMode}
                  onValueChange={(v) =>
                    patchEfficiency({
                      reviewArbitrationMode: v as ReviewArbitrationMode,
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {REVIEW_ARBITRATION_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {REVIEW_ARBITRATION_MODE_LABELS[mode]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="P0 高危缺陷豁免护栏"
                description="默认物理拦截所有 AI 线程直接豁免 P0 级安全/数据破坏缺陷，必须由你本人在工作台或侧栏二次确认"
              >
                <Select
                  value={draft.p0WaiverPolicy ?? "human_ui_only"}
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      p0WaiverPolicy: v as P0WaiverPolicy,
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {P0_WAIVER_POLICIES.map((policy) => (
                      <SelectItem key={policy} value={policy}>
                        {P0_WAIVER_POLICY_LABELS[policy]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>
          </SettingsRowList>

          {/* Collapsible Fine-Grained Efficiency Knobs */}
          <Collapsible defaultOpen={false}>
            <div className="rounded-lg border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    微调效率细节参数
                  </span>
                  <Pill variant="secondary" size="sm">
                    {activePreset === "custom"
                      ? `已自定义 ${customizedEffCount} 项`
                      : `已匹配「${EFFICIENCY_PRESET_META[activePreset].title}」`}
                  </Pill>
                </div>
                <CollapsibleTrigger asChild>
                  <Button type="button" size="sm" variant="ghost">
                    <Icon name="SlidersHorizontal" />
                    展开 / 收起
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent className="border-t border-border p-3.5">
                <SettingsRowList>
                  <SettingsRow>
                    <SettingsWithControl
                      label="复验轮次线程复用"
                      description="Round 2+ 复用原审查线程并只投喂增量差异，超限自动回退全新冷审"
                    >
                      <Select
                        value={eff.reviewReuseMode}
                        onValueChange={(v) =>
                          patchEfficiency({ reviewReuseMode: v as ReviewReuseMode })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {REVIEW_REUSE_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "incremental_reuse"
                                ? "复用原线程增量复验（推荐）"
                                : "每轮新开冷上下文盲审"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  <SettingsRow>
                    <SettingsWithControl
                      label="复验轮次参与范围"
                      description="首轮始终全员异构盲审；此处控制第 2 轮起的复验阵容"
                    >
                      <Select
                        value={eff.reviewReverifyPanelMode}
                        onValueChange={(v) =>
                          patchEfficiency({
                            reviewReverifyPanelMode: v as ReviewReverifyPanelMode,
                          })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {REVIEW_REVERIFY_PANEL_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "full_panel"
                                ? "全员复验（最稳）"
                                : mode === "raising_plus_one"
                                  ? "提错者 + 1 名异构复核"
                                  : "仅主审单人复验"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  {eff.reviewReuseMode === "incremental_reuse" ? (
                    <>
                      <SettingsRow>
                        <SettingsWithControl
                          label="单审查线程最大连续复用轮次"
                          description="超过后自动切换全新冷审线程防止上下文腐烂（0–10，默认 3）"
                        >
                          <Input
                            type="number"
                            min={0}
                            max={10}
                            className="w-full sm:w-28"
                            value={eff.reviewMaxReuseRounds}
                            onChange={(e) =>
                              patchEfficiency({
                                reviewMaxReuseRounds: Math.max(
                                  0,
                                  Math.min(10, Number(e.target.value) || 0),
                                ),
                              })
                            }
                          />
                        </SettingsWithControl>
                      </SettingsRow>
                      <SettingsRow>
                        <SettingsWithControl
                          label="增量复用改动体积上限 (KB)"
                          description="本轮修复 Diff 超过此上限自动切回全量冷审（0 表示不限，默认 40 KB）"
                        >
                          <Input
                            type="number"
                            min={0}
                            max={200}
                            className="w-full sm:w-28"
                            value={Math.round(eff.reviewReuseMaxDeltaBytes / 1000)}
                            onChange={(e) =>
                              patchEfficiency({
                                reviewReuseMaxDeltaBytes:
                                  Math.max(
                                    0,
                                    Math.min(200, Number(e.target.value) || 0),
                                  ) * 1000,
                              })
                            }
                          />
                        </SettingsWithControl>
                      </SettingsRow>
                    </>
                  ) : null}

                  <SettingsRow>
                    <SettingsWithControl
                      label="波次门禁首次失败修复方式"
                      description="首次未过快速门禁或防作弊扫描时，优先唤醒原 Worker 热修还是新开冷修复线程"
                    >
                      <Select
                        value={eff.warmWorkerFixMode}
                        onValueChange={(v) =>
                          patchEfficiency({
                            warmWorkerFixMode: v as WarmWorkerFixMode,
                          })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {WARM_WORKER_FIX_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "first_failure"
                                ? "唤醒原 Worker 就地热修（推荐）"
                                : "每次失败新开冷修复线程"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  {eff.warmWorkerFixMode === "first_failure" ? (
                    <SettingsRow>
                      <SettingsWithControl
                        label="单波次热修尝试上限"
                        description="超出后强制切换全新修复线程防上下文惯性（0–3，默认 2；重复同因仍受 2-Strike 熔断约束）"
                      >
                        <Input
                          type="number"
                          min={0}
                          max={3}
                          className="w-full sm:w-28"
                          value={eff.warmWorkerFixMaxAttempts}
                          onChange={(e) =>
                            patchEfficiency({
                              warmWorkerFixMaxAttempts: Math.max(
                                0,
                                Math.min(3, Number(e.target.value) || 0),
                              ),
                            })
                          }
                        />
                      </SettingsWithControl>
                    </SettingsRow>
                  ) : null}

                  <SettingsRow>
                    <SettingsWithControl
                      label="跨范围架构改动审查策略"
                      description="在三层柔性边界下，Worker 申报了范围外底层改动时的把关方式"
                    >
                      <Select
                        value={eff.outOfScopeReviewMode}
                        onValueChange={(v) =>
                          patchEfficiency({
                            outOfScopeReviewMode: v as OutOfScopeReviewMode,
                          })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {OUT_OF_SCOPE_REVIEW_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "review_panel"
                                ? "汇入终审 Review 面板集中审计（推荐）"
                                : "合入前轻量只读 Judge 快审"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  <SettingsRow>
                    <SettingsWithControl
                      label="Host 独立复跑波次 verifyCommands"
                      description="合入验证时由 Host 独立执行去重后的切片验证命令（先构建/单测再跑只读静态门禁），不盲信自报"
                    >
                      <Switch
                        checked={eff.runWaveVerifyCommands}
                        onCheckedChange={(checked) =>
                          patchEfficiency({ runWaveVerifyCommands: checked })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>

                  <SettingsRow>
                    <SettingsWithControl
                      label="盲审 Diff 投喂策略"
                      description="小改动直接内联全量 Diff，大改动自动改投按波次分组的文件索引供审查者按需读取"
                    >
                      <Select
                        value={eff.reviewDiffMode}
                        onValueChange={(v) =>
                          patchEfficiency({ reviewDiffMode: v as ReviewDiffMode })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {REVIEW_DIFF_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "auto"
                                ? "按体积阈值自动切换（推荐）"
                                : mode === "inline_full"
                                  ? "始终内联全量 Diff"
                                  : "始终按波次索引按需读"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  {eff.reviewDiffMode === "auto" ? (
                    <SettingsRow>
                      <SettingsWithControl
                        label="Diff 全量内联上限 (KB)"
                        description="小于等于此大小内联完整 Diff，超过自动转索引（4–120 KB，默认 20 KB）"
                      >
                        <Input
                          type="number"
                          min={4}
                          max={120}
                          className="w-full sm:w-28"
                          value={Math.round(eff.reviewDiffInlineMaxBytes / 1000)}
                          onChange={(e) =>
                            patchEfficiency({
                              reviewDiffInlineMaxBytes:
                                Math.max(
                                  4,
                                  Math.min(120, Number(e.target.value) || 20),
                                ) * 1000,
                            })
                          }
                        />
                      </SettingsWithControl>
                    </SettingsRow>
                  ) : null}

                  <SettingsRow>
                    <SettingsWithControl
                      label="Strict 轨独立运行预检探路"
                      description="关闭时将探路并入单轮 Plan 省 1 次全仓冷读；开启后先单独跑只读探路线程"
                    >
                      <Switch
                        checked={eff.strictSeparatePreflight}
                        onCheckedChange={(checked) =>
                          patchEfficiency({ strictSeparatePreflight: checked })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>

                  <SettingsRow>
                    <SettingsWithControl
                      label="盲审通过后 Simplify 精简策略"
                      description="控制是否对本次 Diff 额外跑一轮行为等价化简"
                    >
                      <Select
                        value={eff.simplifyPolicy}
                        onValueChange={(v) =>
                          patchEfficiency({ simplifyPolicy: v as SimplifyPolicy })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {SIMPLIFY_POLICIES.map((policy) => (
                            <SelectItem key={policy} value={policy}>
                              {policy === "off"
                                ? "跳过精简阶段（默认）"
                                : policy === "conditional"
                                  ? "按改动体量条件触发"
                                  : "Standard / Strict 始终执行"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  {eff.simplifyPolicy === "conditional" ? (
                    <>
                      <SettingsRow>
                        <SettingsWithControl
                          label="触发精简的最小改动行数"
                          description="增删总行数达到此值触发精简（默认 200 行）"
                        >
                          <Input
                            type="number"
                            min={0}
                            max={20000}
                            className="w-full sm:w-28"
                            value={eff.simplifyMinChangedLines}
                            onChange={(e) =>
                              patchEfficiency({
                                simplifyMinChangedLines: Math.max(
                                  0,
                                  Math.min(20000, Number(e.target.value) || 0),
                                ),
                              })
                            }
                          />
                        </SettingsWithControl>
                      </SettingsRow>
                      <SettingsRow>
                        <SettingsWithControl
                          label="触发精简的最小改动文件数"
                          description="与行数阈值满足其一即触发（默认 5 个文件）"
                        >
                          <Input
                            type="number"
                            min={0}
                            max={500}
                            className="w-full sm:w-28"
                            value={eff.simplifyMinChangedFiles}
                            onChange={(e) =>
                              patchEfficiency({
                                simplifyMinChangedFiles: Math.max(
                                  0,
                                  Math.min(500, Number(e.target.value) || 0),
                                ),
                              })
                            }
                          />
                        </SettingsWithControl>
                      </SettingsRow>
                    </>
                  ) : null}

                  <SettingsRow>
                    <SettingsWithControl
                      label="主线程里程碑架构复核"
                      description="按风险信号轻量巡检大方向与越界质量（顺畅执行零风险时全程静默，仅在越界申报、警告或重规划时唤醒）"
                    >
                      <Select
                        value={eff.parentMilestoneReviewMode ?? "advisory"}
                        onValueChange={(v) =>
                          patchEfficiency({
                            parentMilestoneReviewMode: v as ParentMilestoneReviewMode,
                          })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {PARENT_MILESTONE_REVIEW_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "advisory"
                                ? "零阻塞按风险巡检（推荐）"
                                : mode === "checkpoint"
                                  ? "盲审前硬暂停复核闸口"
                                  : "关闭中段巡检"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>

                  <SettingsRow>
                    <SettingsWithControl
                      label="主线程最终交付终验签收"
                      description="盲审与门禁通过后、归档提交前，自动唤醒主线程对照原始需求总验收（发现伪修复可一键打回整改）"
                    >
                      <Select
                        value={eff.parentDeliverySignOff ?? "non_lite"}
                        onValueChange={(v) =>
                          patchEfficiency({
                            parentDeliverySignOff: v as ParentDeliverySignOffMode,
                          })
                        }
                      >
                        <SelectTrigger className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent data-bb-plugin="spec-harness">
                          {PARENT_DELIVERY_SIGNOFF_MODES.map((mode) => (
                            <SelectItem key={mode} value={mode}>
                              {mode === "non_lite"
                                ? "Standard / Strict 启用（推荐）"
                                : mode === "always"
                                  ? "全部轨道均启用"
                                  : "关闭交付终验"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsWithControl>
                  </SettingsRow>
                </SettingsRowList>
              </CollapsibleContent>
            </div>
          </Collapsible>
        </div>
      </SettingsSection>

      {/* Section 2: Per-Stage Model Cascades (Instant Save) & Stage Skills */}
      <SettingsSection
        title="每阶段模型池与容灾顺序"
        description="按阶段配置的模型顺序实时保存生效，无需点击底部保存按钮。同供应商原线程无缝切换，跨供应商自动交接上下文。"
      >
        <div className="space-y-4">
          <ModelCascadeEditor
            cascades={draft.cascades}
            modelHealth={data?.modelHealth ?? []}
            onChanged={refresh}
          />

          <Collapsible defaultOpen={false}>
            <div className="rounded-lg border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    内置阶段方法论与自定义阶段技能
                  </span>
                  <Pill variant="secondary" size="sm">
                    内置 Playbook：{draft.enableBuiltInStagePlaybooks ? "已开启" : "已关闭"}
                  </Pill>
                  {mountedSkillTotal > 0 ? (
                    <Pill variant="outline" size="sm">
                      已额外挂载 {mountedSkillTotal} 个技能
                    </Pill>
                  ) : null}
                </div>
                <CollapsibleTrigger asChild>
                  <Button type="button" size="sm" variant="ghost">
                    展开配置
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent className="space-y-4 border-t border-border p-3.5">
                <SettingsRowList>
                  <SettingsRow>
                    <SettingsWithControl
                      label="启用内置阶段方法论（推荐）"
                      description="按阶段精准注入拆波、行为优先测试、多维盲审与根因修复规范，不污染普通对话斜杠菜单"
                    >
                      <Switch
                        checked={draft.enableBuiltInStagePlaybooks}
                        onCheckedChange={(checked) =>
                          patchDraft({
                            ...draft,
                            enableBuiltInStagePlaybooks: checked,
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                </SettingsRowList>
                <StageSkillsEditor
                  value={draft.stageSkills}
                  onChangeStageSkills={(st, skills) =>
                    patchDraft({
                      ...draft,
                      stageSkills: {
                        ...draft.stageSkills,
                        [st]: skills,
                      },
                    })
                  }
                />
              </CollapsibleContent>
            </div>
          </Collapsible>
        </div>
      </SettingsSection>

      {/* Section 3: Track, Parent Thread Binding & External Spec Storage */}
      <SettingsSection
        title="交付轨、主对话联动与计划文档存储"
        description="Host 仅执行本地提交，绝不自动 git push；计划文档默认存放在外置托管目录，零侵入业务仓库。"
      >
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl
              label="默认交付轨"
              description={
                (draft.defaultEntryMode ?? "auto") === "auto"
                  ? "智能动态 (auto) 模式下的兜底基线 / 显式模式默认轨（实际按真实代码难度动态落档）"
                  : "显式固定模式下启动新交付时的默认严格程度，可按项目或按次覆写"
              }
            >
              <Select
                value={draft.defaultTrack}
                onValueChange={(v) =>
                  patchDraft({ ...draft, defaultTrack: v as Track })
                }
              >
                <SelectTrigger className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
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
              label="Plan 拆波后默认自动放行"
              description="默认关闭：拆出波次计划后暂停一次等你审阅依赖和改动范围"
            >
              <Switch
                checked={draft.autoApprovePlan}
                onCheckedChange={(checked) =>
                  patchDraft({ ...draft, autoApprovePlan: checked })
                }
              />
            </SettingsWithControl>
          </SettingsRow>

          <SettingsRow>
            <SettingsWithControl
              label="子线程绑定到发起主对话（推荐）"
              description="保留侧边栏父子树层级，并在关键节点通过原生线程通信唤醒主对话"
            >
              <Switch
                checked={draft.bindOriginParentThread}
                onCheckedChange={(checked) =>
                  patchDraft({ ...draft, bindOriginParentThread: checked })
                }
              />
            </SettingsWithControl>
          </SettingsRow>

          {draft.bindOriginParentThread ? (
            <>
              <SettingsRow>
                <SettingsWithControl
                  label="主对话通知策略"
                  description="推荐精准里程碑模式：仅在待审批、单轮仲裁、P0 确认、阻塞与完成时通知主对话"
                >
                  <Select
                    value={draft.parentMilestoneNotifications}
                    onValueChange={(value) =>
                      patchDraft({
                        ...draft,
                        parentMilestoneNotifications:
                          value as ParentNotificationMode,
                      })
                    }
                  >
                    <SelectTrigger className="w-full sm:w-64">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="spec-harness">
                      {PARENT_NOTIFICATION_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {mode === "milestones"
                            ? "精准里程碑通知（推荐）"
                            : mode === "off"
                              ? "仅保留父子层级，不打扰主对话"
                              : "透传全部子线程原生通知"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>
              <SettingsRow>
                <SettingsWithControl
                  label="执行期主线程自主度"
                  description="推荐自主消化：已定澄清自动答、机械范围补漏直接批、技术阻塞先一线自愈；P0 豁免/契约变更/连续失败仍严守人类红线"
                >
                  <Select
                    value={draft.parentLeadAutonomy ?? "autonomous"}
                    onValueChange={(value) =>
                      patchDraft({
                        ...draft,
                        parentLeadAutonomy: value as ParentLeadAutonomyMode,
                      })
                    }
                  >
                    <SelectTrigger className="w-full sm:w-64">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="spec-harness">
                      {PARENT_LEAD_AUTONOMY_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {mode === "autonomous"
                            ? "强主线程自主消化（推荐）"
                            : "保守模式（所有修订均问我）"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>
              {draft.parentMilestoneNotifications === "milestones" ? (
                <SettingsRow>
                  <SettingsWithControl
                    label="长任务进度心跳间隔 (分钟)"
                    description="默认 0 关闭（顺畅执行全程安静）；需要定时报平安时可设为 15–60 分钟"
                  >
                    <Input
                      type="number"
                      min={0}
                      max={240}
                      className="w-full sm:w-28"
                      value={draft.parentProgressHeartbeatMin ?? 0}
                      onChange={(e) =>
                        patchDraft({
                          ...draft,
                          parentProgressHeartbeatMin: Math.max(
                            0,
                            Math.min(240, Number(e.target.value) || 0),
                          ),
                        })
                      }
                    />
                  </SettingsWithControl>
                </SettingsRow>
              ) : null}
            </>
          ) : null}

          <SettingsRow>
            <SettingsWithControl
              label="计划文档存储方式"
              description="默认外置目录托管（业务仓库零残留），已含 openspec/ 的老仓库自动兼容"
            >
              <Select
                value={draft.specStorageMode ?? "external"}
                onValueChange={(v) =>
                  patchDraft({
                    ...draft,
                    specStorageMode: v as SpecStorageMode,
                  })
                }
              >
                <SelectTrigger className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {SPEC_STORAGE_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {mode === "external"
                        ? "外置目录优先（零侵入仓库，推荐）"
                        : "存放在业务仓库 openspec/"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </SettingsRow>

          {(draft.specStorageMode ?? "external") === "external" ? (
            <SettingsRow>
              <SettingsWithControl
                label="自定义外置文档根目录（可选）"
                description="留空自动托管在 BB 数据目录；也可指定本机目录如 ~/specs"
                controlPlacement="below"
              >
                <Input
                  value={draft.externalSpecsBaseDir ?? ""}
                  onChange={(e) =>
                    patchDraft({
                      ...draft,
                      externalSpecsBaseDir: e.target.value || null,
                    })
                  }
                  placeholder="留空默认由 BB Host 数据目录按项目隔离托管"
                  className="font-mono"
                />
              </SettingsWithControl>
            </SettingsRow>
          ) : null}
        </SettingsRowList>
      </SettingsSection>

      {/* Section 4: Parallelism, Budgets & Safety Guardrails */}
      <SettingsSection
        title="并行隔离、预算上限与防作弊底线"
        description="核心并行度与防失控预算常驻可见；低频容灾秒数与逐条防作弊细则收在下方高级抽屉。"
      >
        <div className="space-y-4">
          <SettingsRowList>
            <SettingsRow>
              <SettingsWithControl
                label="并行波次隔离策略"
                description="控制无重叠并行切片优先使用隔离 Worktree 还是同目录零拷贝并行"
              >
                <Select
                  value={draft.failover.parallelIsolation ?? "auto"}
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      failover: {
                        ...draft.failover,
                        parallelIsolation: v as ParallelIsolationMode,
                      },
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {PARALLEL_ISOLATION_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {mode === "auto"
                          ? "智能按需选择（推荐）"
                          : mode === "in_place"
                            ? "始终同目录无重叠并行"
                            : "始终隔离 Worktree（自动压缩 WIP）"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="并行异构盲审人数（显式覆写）"
                description="并发派发不同模型家族的审查者按全票聚合（Lite/Standard 默认 1 位，Strict 默认至少 2 位；显式设置优先）"
              >
                <Select
                  value={String(draft.failover.parallelReviewers ?? 1)}
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      failover: {
                        ...draft.failover,
                        parallelReviewers: Math.max(
                          1,
                          Math.min(3, Number(v) || 1),
                        ),
                      },
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    <SelectItem value="1">1 位（单盲审）</SelectItem>
                    <SelectItem value="2">2 位（异构双审，推荐）</SelectItem>
                    <SelectItem value="3">3 位（全视角三审）</SelectItem>
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="并行波次最大写并发数"
                description="遇 429 限流会自动动态退避（4 → 2 → 1）"
              >
                <Select
                  value={String(draft.failover.maxWaveConcurrency ?? 4)}
                  disabled={
                    (draft.failover.parallelIsolation ?? "auto") === "worktree" &&
                    !(draft.failover.enableParallelWorktrees ?? true)
                  }
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      failover: {
                        ...draft.failover,
                        maxWaveConcurrency: Math.max(
                          1,
                          Math.min(4, Number(v) || 1),
                        ),
                      },
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    <SelectItem value="1">1 路（串行）</SelectItem>
                    <SelectItem value="2">2 路并发</SelectItem>
                    <SelectItem value="3">3 路并发</SelectItem>
                    <SelectItem value="4">4 路并发（上限）</SelectItem>
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="最大审查修复轮次"
                description="单次交付最多允许的审查与修复循环数（1–20，推荐 3）"
              >
                <Input
                  type="number"
                  min={1}
                  max={20}
                  className="w-full sm:w-28"
                  value={draft.budget.maxReviewRounds}
                  onChange={(e) =>
                    patchDraft({
                      ...draft,
                      budget: {
                        ...draft.budget,
                        maxReviewRounds: Math.max(
                          1,
                          Math.min(20, Number(e.target.value) || 3),
                        ),
                      },
                    })
                  }
                />
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="同根因连败熔断阈值"
                description="同一门禁报错连续失败达到此次数立刻暂停上报（1–10，默认 2）"
              >
                <Input
                  type="number"
                  min={1}
                  max={10}
                  className="w-full sm:w-28"
                  value={draft.budget.maxPremiseStrikes}
                  onChange={(e) =>
                    patchDraft({
                      ...draft,
                      budget: {
                        ...draft.budget,
                        maxPremiseStrikes: Math.max(
                          1,
                          Math.min(10, Number(e.target.value) || 2),
                        ),
                      },
                    })
                  }
                />
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="单次交付最长活跃耗时 (分钟)"
                description="仅计入运行与等待 Agent 时长，不含人工审批停等（5–1440）"
              >
                <Input
                  type="number"
                  min={5}
                  max={1440}
                  className="w-full sm:w-28"
                  value={draft.budget.maxDurationMin}
                  onChange={(e) =>
                    patchDraft({
                      ...draft,
                      budget: {
                        ...draft.budget,
                        maxDurationMin: Math.max(
                          5,
                          Math.min(1440, Number(e.target.value) || 120),
                        ),
                      },
                    })
                  }
                />
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="单次交付最大 Token 预算"
                description="基于 BB 实时上下文统计，超限自动暂停保护额度"
              >
                <Input
                  type="number"
                  min={10000}
                  max={100000000}
                  className="w-full sm:w-36"
                  value={draft.budget.maxTokens}
                  onChange={(e) =>
                    patchDraft({
                      ...draft,
                      budget: {
                        ...draft.budget,
                        maxTokens: Math.max(
                          10_000,
                          Number(e.target.value) || 1_500_000,
                        ),
                      },
                    })
                  }
                />
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="启用 Anti-Goodhart 静态 Diff 审计守卫"
                description="默认审计信号模式（audit_warn）：Tier-1 受保护路径与 in-place 兄弟越界硬拦截，其余规则作为信号置顶注入强模型盲审；可选严格阻断模式"
              >
                <Switch
                  checked={draft.antiGoodhart.enabled}
                  onCheckedChange={(checked) =>
                    patchDraft({
                      ...draft,
                      antiGoodhart: { ...draft.antiGoodhart, enabled: checked },
                    })
                  }
                />
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="Anti-Goodhart 执行模式"
                description="审计信号模式仅保留 Tier-1 受保护路径与同目录并发防踩踏硬拦截，其余信号交由盲审语义判别"
              >
                <Select
                  value={draft.antiGoodhart.enforcementMode ?? "audit_warn"}
                  disabled={!draft.antiGoodhart.enabled}
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      antiGoodhart: {
                        ...draft.antiGoodhart,
                        enforcementMode: v as AntiGoodhartEnforcementMode,
                      },
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {ANTI_GOODHART_ENFORCEMENT_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {mode === "audit_warn"
                          ? "审计信号模式：warn 注入盲审（推荐）"
                          : "严格硬拦截模式：静态规则直接阻断"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>

            <SettingsRow>
              <SettingsWithControl
                label="文件范围执行策略（三层边界）"
                description="柔性边界允许为保持架构洁净修改非受保护共享层，但必须结构化申报并接受把关；严格模式一律阻断越界"
              >
                <Select
                  value={draft.antiGoodhart.scopeEnforcementMode ?? "flexible"}
                  disabled={!draft.antiGoodhart.enabled}
                  onValueChange={(v) =>
                    patchDraft({
                      ...draft,
                      antiGoodhart: {
                        ...draft.antiGoodhart,
                        scopeEnforcementMode: v as ScopeEnforcementMode,
                      },
                    })
                  }
                >
                  <SelectTrigger className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="spec-harness">
                    {SCOPE_ENFORCEMENT_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {mode === "flexible"
                          ? "三层柔性边界：架构优先 + 必申报（推荐）"
                          : "严格硬边界：禁止一切范围外改动"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingsWithControl>
            </SettingsRow>
          </SettingsRowList>

          {/* Collapsible Low-Frequency Failover, Automation & Anti-Goodhart Details */}
          <Collapsible defaultOpen={false}>
            <div className="rounded-lg border border-border bg-card">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    高级自动化、容灾与防作弊细则
                  </span>
                  <Pill variant="outline" size="sm">
                    已启用{" "}
                    {ANTI_GOODHART_RULE_IDS.length -
                      draft.antiGoodhart.disabledBuiltins.length}
                    /{ANTI_GOODHART_RULE_IDS.length} 条守卫规则
                  </Pill>
                </div>
                <CollapsibleTrigger asChild>
                  <Button type="button" size="sm" variant="ghost">
                    展开细则
                  </Button>
                </CollapsibleTrigger>
              </div>
              <CollapsibleContent className="border-t border-border p-3.5">
                <SettingsRowList>
                  <SettingsRow>
                    <SettingsWithControl
                      label="阶段推进后自动派发子线程"
                      description="关闭后每次进入新阶段会停下等待手动点击推进"
                    >
                      <Switch
                        checked={draft.autoDispatch}
                        onCheckedChange={(checked) =>
                          patchDraft({ ...draft, autoDispatch: checked })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="子线程空闲时自动回收并运行门禁"
                      description="盲审线程未提交合法结构化结论仍会严格拦截"
                    >
                      <Switch
                        checked={draft.autoAdvanceOnIdle}
                        onCheckedChange={(checked) =>
                          patchDraft({ ...draft, autoAdvanceOnIdle: checked })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="OpenSpec 归档后自动本地 Git Commit"
                      description="仅提交到本地分支，绝不自动推送"
                    >
                      <Switch
                        checked={draft.autoCommitOnArchive}
                        onCheckedChange={(checked) =>
                          patchDraft({ ...draft, autoCommitOnArchive: checked })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="允许创建隔离 Git Worktree 执行并行波次"
                      description="关闭后智能模式将回落到同目录并行或串行"
                    >
                      <Switch
                        checked={draft.failover.enableParallelWorktrees ?? true}
                        onCheckedChange={(checked) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              enableParallelWorktrees: checked,
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="盲审自动避开主实现模型家族（异构防碰撞）"
                      description="优先挑选不同模型家族（如 Anthropic / OpenAI / Google / DeepSeek）独立交叉审查"
                    >
                      <Switch
                        checked={draft.failover.heterogeneousReview}
                        onCheckedChange={(checked) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              heterogeneousReview: checked,
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="同供应商切换模型前默认执行 Compact"
                      description="在长对话切换至较小上下文模型时降低截断风险"
                    >
                      <Switch
                        checked={draft.failover.compactOnSameProviderSwitch}
                        onCheckedChange={(checked) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              compactOnSameProviderSwitch: checked,
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="半程写入崩盘时先暂停等待人工检视"
                      description="默认自动携带实时 git diff 快照跨供应商接力"
                    >
                      <Switch
                        checked={draft.failover.pauseOnMidTurnDirtyFailover}
                        onCheckedChange={(checked) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              pauseOnMidTurnDirtyFailover: checked,
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="波次无副作用停滞判定超时 (秒)"
                      description="连续无 Git/文件变化超过该时长标记为疑似停滞（60–3600）"
                    >
                      <Input
                        type="number"
                        min={60}
                        max={3600}
                        className="w-full sm:w-28"
                        value={draft.failover.waveStuckTimeoutSec ?? 600}
                        onChange={(e) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              waveStuckTimeoutSec: Math.max(
                                60,
                                Math.min(3600, Number(e.target.value) || 600),
                              ),
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="瞬时错误原地重试次数"
                      description="网络抖动或 5xx 切换候选前在原线程重试上限（0–5）"
                    >
                      <Input
                        type="number"
                        min={0}
                        max={5}
                        className="w-full sm:w-28"
                        value={draft.failover.defaultMaxRetries}
                        onChange={(e) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              defaultMaxRetries: Math.max(
                                0,
                                Math.min(5, Number(e.target.value) || 0),
                              ),
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  <SettingsRow>
                    <SettingsWithControl
                      label="故障候选默认冷却时长 (秒)"
                      description="触发 401/403/429 或连败后的跳过冷却时长（10–3600）"
                    >
                      <Input
                        type="number"
                        min={10}
                        max={3600}
                        className="w-full sm:w-28"
                        value={Math.round(draft.failover.defaultCooldownMs / 1000)}
                        onChange={(e) =>
                          patchDraft({
                            ...draft,
                            failover: {
                              ...draft.failover,
                              defaultCooldownMs:
                                Math.max(
                                  10,
                                  Math.min(3600, Number(e.target.value) || 300),
                                ) * 1000,
                            },
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                  {ANTI_GOODHART_RULE_IDS.map((ruleId) => {
                    const enabled =
                      !draft.antiGoodhart.disabledBuiltins.includes(ruleId);
                    return (
                      <SettingsRow key={ruleId}>
                        <SettingsWithControl label={RULE_LABELS[ruleId]}>
                          <Switch
                            checked={enabled}
                            disabled={!draft.antiGoodhart.enabled}
                            onCheckedChange={(checked) =>
                              toggleBuiltinRule(ruleId, checked)
                            }
                          />
                        </SettingsWithControl>
                      </SettingsRow>
                    );
                  })}
                  <SettingsRow>
                    <SettingsWithControl
                      label="全局受保护路径（每行一条 Glob）"
                      description="命中这些路径的改动将被 Host 直接拦截（如 CI 或密钥模板）"
                      controlPlacement="below"
                    >
                      <Textarea
                        value={protectedText}
                        onChange={(e) => {
                          setProtectedText(e.target.value);
                          setDirty(true);
                          setMessage(null);
                        }}
                        placeholder="例如: .github/workflows/**"
                        rows={3}
                        className="font-mono"
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                </SettingsRowList>
              </CollapsibleContent>
            </div>
          </Collapsible>
        </div>
      </SettingsSection>

      {/* Unified Sticky Unsaved-Changes Bar */}
      {dirty ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card/95 px-4 py-3 shadow-md backdrop-blur">
          <span className="text-sm font-medium text-foreground">
            有尚未保存的全局策略与预算更改（模型池调整已实时生效）
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={resetDraft}
            >
              放弃更改
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void saveDraft()}
            >
              {saving ? "保存中..." : "保存更改"}
            </Button>
          </div>
        </div>
      ) : null}

      <ProjectConfigDrawer
        open={projectConfigOpen}
        onOpenChange={setProjectConfigOpen}
        projects={data?.projects ?? []}
        bbProjects={data?.bbProjects ?? []}
        modelHealth={data?.modelHealth ?? []}
        globalSettings={draft}
        onChanged={refresh}
      />
    </div>
  );
}
