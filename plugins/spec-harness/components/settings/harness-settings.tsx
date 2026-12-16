import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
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
  ANTI_GOODHART_RULE_IDS,
  type AntiGoodhartRuleId,
  DEFAULT_EFFICIENCY_CONFIG,
  EFFICIENCY_PRESETS,
  EFFICIENCY_PRESET_IDS,
  type EfficiencyConfig,
  type EfficiencyPresetId,
  type GlobalSettings,
  PARALLEL_ISOLATION_MODES,
  type ParallelIsolationMode,
  PARENT_NOTIFICATION_MODES,
  type ParentNotificationMode,
  REVIEW_DIFF_MODES,
  type ReviewDiffMode,
  REVIEW_REUSE_MODES,
  type ReviewReuseMode,
  REVIEW_REVERIFY_PANEL_MODES,
  type ReviewReverifyPanelMode,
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
import { ProjectConfigDrawer } from "../shared/project-config-drawer.tsx";
import { StageSkillsEditor } from "../shared/stage-skills-editor.tsx";
import { TRACK_LABELS } from "../shared/status-badges.tsx";

const RULE_LABELS: Record<AntiGoodhartRuleId, string> = {
  "test-skip-added": "拦截新增 .skip / .only / xit / pytest.skip",
  "test-file-deleted": "拦截删除测试文件",
  "assertion-drop": "拦截测试断言净减少",
  "threshold-downgrade": "拦截清零门槛与 @ts-ignore / eslint-disable 暴增",
  "protected-path": "拦截保护路径改动",
  "out-of-scope": "拦截超出波次声明范围的文件改动",
};

const EFFICIENCY_PRESET_LABELS: Record<EfficiencyPresetId, string> = {
  balanced: "平衡提效（默认）",
  fast: "极速省 Token",
  strict_audit: "极致零妥协",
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
      // Keep live cascades (saved immediately via ModelCascadeEditor RPCs) fresh
      // without clobbering unsaved form edits elsewhere in Settings.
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
      setMessage("全局配置已保存，下一次派发与门禁立即生效。");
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

      <Alert>
        <Icon name="Info" className="size-4" />
        <AlertDescription className="sh-wrap-safe">
          支持在任意 BB 对话中输入 <span className="font-mono">@Spec Harness</span>、
          <span className="font-mono">#</span>、<span className="font-mono">/spec-harness</span>{" "}
          或快捷键 <span className="font-mono">⌘⇧H</span> 直接驱动交付、审批与全量配置；日常对话默认以{" "}
          <span className="font-mono">bb spec-harness</span> CLI 为主 + 单个按需加载万能入口{" "}
          <span className="font-mono">spec_harness_call</span> 兜底，默认紧凑返回零上下文膨胀。
        </AlertDescription>
      </Alert>

      {/* Section 1: Ordered Per-Stage Model Cascades (auto-saved on each change) */}
      <SettingsSection
        title="每阶段有序模型池与自动容灾 (Model Cascades)"
        description="队列变更实时生效，无需点击保存。同供应商直接复用原线程无缝切换，跨供应商自动携带 Handoff Capsule 在同一工作区接力。"
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setProjectConfigOpen(true)}
          >
            <Icon name="SlidersHorizontal" />
            项目级门禁与覆盖
          </Button>
        }
      >
        <ModelCascadeEditor
          cascades={draft.cascades}
          modelHealth={data?.modelHealth ?? []}
          onChanged={refresh}
        />
      </SettingsSection>

      {/* Section 1b: Built-In Stage Playbooks & Optional Per-Stage Skills Slot */}
      <SettingsSection
        title="内置阶段 Playbook 与可选 Skill 挂载槽 (Stage Skills)"
        description="内置全 7 阶段成熟 Playbook（spec_review / preflight / plan / waves / review / remediation / simplify），仅按阶段注入对应托管线程、不污染普通对话 `/` 菜单；下方可继续叠加挂载本机任意领域 Skill（如 oil-frontend / property-based-testing）。"
      >
        <div className="space-y-4">
          <SettingsRowList>
            <SettingsRow>
              <SettingsWithControl
                label="启用内置阶段方法论 Playbook（推荐）"
                description="按阶段精准注入 OpenSpec 审校、Preflight 摸底、Wave DAG 拆波、行为优先 TDD、多维度盲审、2-Strike 根因修复与安全化简规范，并与下方自定义 Stage Skills 叠加生效"
              >
                <Switch
                  checked={draft.enableBuiltInStagePlaybooks}
                  onCheckedChange={(checked) =>
                    patchDraft({ ...draft, enableBuiltInStagePlaybooks: checked })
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
        </div>
      </SettingsSection>

      {/* Section 2: Delivery Track & Automation */}
      <SettingsSection
        title="默认交付轨与自动化行为"
        description="Spec Harness Host 层仅执行本地 git commit（Host 助手禁止 git push）；若需限制 Agent 线程自身 shell 权限，请按候选收紧 permissionMode。"
      >
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl
              label="默认交付轨"
              description="启动新 Run 时的默认仪式强度，可按项目或按次覆盖"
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
              label="阶段推进后自动派发 Agent 线程"
              description="关闭后每次进入新阶段会停下等待你手动点击“推进”"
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
              label="Agent 线程空闲时自动回收并运行门禁"
              description="盲审线程若未提交合法结构化 Verdict 仍会严格 Fail-Closed 拦截"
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
              description="仅提交到本地仓库，绝不推送到远端"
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
              label="计划文档存储位置 (OpenSpec Storage)"
              description="默认外置目录优先（零侵入业务仓库，自动兼容已存在 openspec/ 的老仓库）"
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
                <SelectTrigger className="w-full sm:w-60">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  {SPEC_STORAGE_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {mode === "external"
                        ? "外置托管优先（0 侵入仓库，推荐）"
                        : "业务仓库内 openspec/"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </SettingsRow>

          {(draft.specStorageMode ?? "external") === "external" ? (
            <SettingsRow>
              <SettingsWithControl
                label="自定义外置 Spec 根目录 (可选)"
                description="留空默认由 BB Host 数据目录按项目隔离托管 (<hostDataDir>/spec-harness/specs/<project>/openspec/)；也可指定任意外部目录如 ~/specs"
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
                  placeholder="留空默认由 BB Host 数据目录托管（例如 ~/specs）"
                  className="font-mono"
                />
              </SettingsWithControl>
            </SettingsRow>
          ) : null}

          <SettingsRow>
            <SettingsWithControl
              label="Plan 拆波完成后默认自动放行"
              description="默认关闭：Plan 生成无环 Wave DAG 后暂停，等你审阅依赖与范围后再启动波次实现（也可在新建 Run 时单次勾选）"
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
              label="派发子线程自动绑定发起主对话为父线程（默认开启）"
              description="从对话或线程页启动交付时，将 Plan / 并行波次 / 盲审等所有阶段子线程挂在该主对话之下，保留侧边栏树形层级归属"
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
                  label="父线程回流通知策略"
                  description="使用 BB 原生线程间通信（senderThreadId + agent-only 指令隔离）回传；推荐精准里程碑模式，仅在待审批、阻塞与完成时唤醒主线程"
                >
                  <Select
                    value={draft.parentMilestoneNotifications}
                    onValueChange={(value) =>
                      patchDraft({
                        ...draft,
                        parentMilestoneNotifications: value as ParentNotificationMode,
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
                            ? "精准里程碑回推（推荐）"
                            : mode === "off"
                              ? "仅挂父子层级，不唤醒主线程"
                              : "透传全部子线程原生通知 (raw_auto)"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>
              {draft.parentMilestoneNotifications === "milestones" ? (
                <SettingsRow>
                  <SettingsWithControl
                    label="长任务静默进度心跳间隔 (分钟)"
                    description="长时无人值守运行且推进产生实质进度时，每隔该时长发 1 行紧凑进度心跳（填 0 关闭，默认 30 分钟）"
                  >
                    <Input
                      type="number"
                      min={0}
                      max={240}
                      className="w-full sm:w-28"
                      value={draft.parentProgressHeartbeatMin ?? 30}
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
        </SettingsRowList>
      </SettingsSection>

      {/* Section 3: Failover, Parallel Isolation & Heterogeneous Review */}
      <SettingsSection
        title="并行波次隔离、容灾切换与盲审异构防碰撞"
        description="控制并行波次执行模式（同目录无重叠并行 vs 隔离 Worktree）、写并发上限、副作用探活与盲审防自审碰撞。"
      >
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl
              label="并行波次隔离策略 (parallelIsolation)"
              description="auto 默认按 Worktree 严格每切片目录隔离执行（自动处理前置串行基座 WIP 提交与归档压缩）；standard/lite 下若 Plan 显式标注 isolationHint=in_place 或关闭 Worktree，则自动切为同目录零拷贝并行"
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
                        ? "auto — 智能按需选择（推荐）"
                        : mode === "in_place"
                          ? "in_place — 始终同目录无重叠并行"
                          : "worktree — 始终隔离 Worktree（含自动 WIP 压缩）"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </SettingsRow>

          <SettingsRow>
            <SettingsWithControl
              label="允许创建隔离 Git Worktree 执行并行波次"
              description="关闭后 auto 模式将强制回落到同目录并行或串行，不创建任何临时 worktree"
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
              label="并行波次最大写并发数 (1–4)"
              description="同一时间最多并发运行的无重叠并行切片数（同目录或 Worktree 均生效）；遇 429 限流将自动动态退避 (4 → 2 → 1)"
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
                  <SelectItem value="1">1 路（串行模式）</SelectItem>
                  <SelectItem value="2">2 路并发</SelectItem>
                  <SelectItem value="3">3 路并发</SelectItem>
                  <SelectItem value="4">4 路并发（上限）</SelectItem>
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </SettingsRow>

          <SettingsRow>
            <SettingsWithControl
              label="波次副作用探活超时 (秒)"
              description="运行中波次连续该时长无 Git / 文件副作用变化时标记为疑似停滞并提示人工介入 (60–3600 秒)"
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
              label="盲审自动避开主实现模型家族 (Vendor Family 异构防碰撞)"
              description="不仅避开相同模型 ID，还按模型家族（Anthropic / OpenAI / Google / DeepSeek 等）优先挑选真正异构审查者"
            >
              <Switch
                checked={draft.failover.heterogeneousReview}
                onCheckedChange={(checked) =>
                  patchDraft({
                    ...draft,
                    failover: { ...draft.failover, heterogeneousReview: checked },
                  })
                }
              />
            </SettingsWithControl>
          </SettingsRow>

          <SettingsRow>
            <SettingsWithControl
              label="并行异构盲审模型数 (Standard / Strict)"
              description="同时派发多位不同家族/正交视角的盲审模型并发审查，按全票通过与 GAP != PASS 严格聚合（Lite 轨固定 1 位；健康候选不足时自动降级）"
            >
              <Select
                value={String(draft.failover.parallelReviewers ?? 2)}
                onValueChange={(v) =>
                  patchDraft({
                    ...draft,
                    failover: {
                      ...draft.failover,
                      parallelReviewers: Math.max(1, Math.min(3, Number(v) || 1)),
                    },
                  })
                }
              >
                <SelectTrigger className="w-full sm:w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="spec-harness">
                  <SelectItem value="1">1 位（单盲审）</SelectItem>
                  <SelectItem value="2">2 位（双视角并行，推荐）</SelectItem>
                  <SelectItem value="3">3 位（全视角并行）</SelectItem>
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </SettingsRow>

          <SettingsRow>
            <SettingsWithControl
              label="同供应商切模型前默认执行 Compact"
              description="在长对话中切换至较小上下文模型时降低截断风险"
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
              label="半程写入失败 (inputAccepted=true) 跨供应商切换前暂停人工确认"
              description="默认自动携带实时 git status / diff 快照接力；开启后将在半程崩盘时先暂停让你检视工作区"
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
              label="瞬时错误原地重试次数 (maxRetries)"
              description="网络抖动或 5xx 错误在切换候选前于原线程重试的上限 (0–5)"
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
              label="默认故障冷却时长 (秒)"
              description="触发 401/403/429 或连续失败后的默认跳过冷却时长 (10–3600 秒)"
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
                        Math.max(10, Math.min(3600, Number(e.target.value) || 300)) *
                        1000,
                    },
                  })
                }
              />
            </SettingsWithControl>
          </SettingsRow>
        </SettingsRowList>
      </SettingsSection>

      {/* Section 3b: Context & Efficiency Strategy */}
      {(() => {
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

        return (
          <SettingsSection
            title="上下文效率与执行策略 (Efficiency)"
            description="在保持零信任门禁、盲审异构防碰撞与 2-Strike 熔断的前提下，灵活控制审查线程复用、波次热修、大 Diff 索引与条件精简策略；可在项目配置或单次 Run 覆盖。"
          >
            <SettingsRowList>
              <SettingsRow>
                <SettingsWithControl
                  label="一键预设模板"
                  description="套用推荐组合后仍可自由微调下方任意单项旋钮"
                  controlPlacement="below"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {EFFICIENCY_PRESET_IDS.map((presetId) => (
                      <Button
                        key={presetId}
                        type="button"
                        size="sm"
                        variant={activePreset === presetId ? "default" : "outline"}
                        onClick={() => patchEfficiency(EFFICIENCY_PRESETS[presetId])}
                      >
                        {EFFICIENCY_PRESET_LABELS[presetId]}
                      </Button>
                    ))}
                    <Badge variant="secondary">
                      {activePreset === "custom"
                        ? "当前：自定义组合"
                        : `当前：${EFFICIENCY_PRESET_LABELS[activePreset]}`}
                    </Badge>
                  </div>
                </SettingsWithControl>
              </SettingsRow>

              <SettingsRow>
                <SettingsWithControl
                  label="Review Round 2+ 复验策略 (reviewReuseMode)"
                  description="复用原审查线程仅投喂本轮增量 Delta Diff（命中 KV Cache，大幅省 Token），超出轮次/大改动/换模/线程失活时自动逃生回退为新开冷审线程"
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
                            ? "incremental_reuse — 复用原线程增量复验（推荐）"
                            : "fresh_per_round — 每轮新开冷上下文盲审"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>

              <SettingsRow>
                <SettingsWithControl
                  label="Round 2+ 复验面板范围 (reviewReverifyPanelMode)"
                  description="控制复验轮次由全员面板、提错者 + 1 异构复核，还是单主审执行（Round 1 始终全员异构盲审）"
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
                            ? "full_panel — 全员面板复验（默认最稳）"
                            : mode === "raising_plus_one"
                              ? "raising_plus_one — 提错者 + 1 异构复核"
                              : "single_primary — 仅主审单人复验"}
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
                      label="单审查线程最大复用轮次 (reviewMaxReuseRounds)"
                      description="超过该连续复用轮次后自动逃生回退为新开冷审线程，防止长对话上下文腐烂 (0–10，默认 3)"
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
                      label="增量复用 Delta Diff 上限 (KB)"
                      description="本轮修复 Delta 超过该大小（或被截断）时自动回退为全量冷审，避免大重构漏检 (0–200 KB，0 表示不限，默认 40 KB)"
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
                              Math.max(0, Math.min(200, Number(e.target.value) || 0)) *
                              1000,
                          })
                        }
                      />
                    </SettingsWithControl>
                  </SettingsRow>
                </>
              ) : null}

              <SettingsRow>
                <SettingsWithControl
                  label="波次门禁首次失败热修策略 (warmWorkerFixMode)"
                  description="串行波次或 Worktree 切片首次未过 Fast Gate / Diff Guard 时，直接唤醒原 Worker 热线程就地修复；重复失败仍切换全新 Remediation 线程并严格遵守 2-Strike 熔断"
                >
                  <Select
                    value={eff.warmWorkerFixMode}
                    onValueChange={(v) =>
                      patchEfficiency({ warmWorkerFixMode: v as WarmWorkerFixMode })
                    }
                  >
                    <SelectTrigger className="w-full sm:w-64">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent data-bb-plugin="spec-harness">
                      {WARM_WORKER_FIX_MODES.map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {mode === "first_failure"
                            ? "first_failure — 唤醒原 Worker 就地修（推荐）"
                            : "always_fresh — 每次失败新开 Remediation 线程"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>

              {eff.warmWorkerFixMode === "first_failure" ? (
                <SettingsRow>
                  <SettingsWithControl
                    label="每波次热修尝试上限 (warmWorkerFixMaxAttempts)"
                    description="单波次最多允许就地唤醒原 Worker 的次数，超出后强制切换全新 Remediation 线程防上下文惯性 (0–3，默认 1)"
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
                  label="Review Diff 投喂方式 (reviewDiffMode)"
                  description="小变更直接内联全量 Diff 命中 KV Cache，大变更自动切换为按波次分组的文件索引（标注 [NEW UNTRACKED]/[HIGH-RISK]）供审查者按视角按需读取"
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
                            ? "auto — 按大小阈值自动切换（推荐）"
                            : mode === "inline_full"
                              ? "inline_full — 始终内联全量 Diff"
                              : "index_only — 始终波次索引按需读"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsWithControl>
              </SettingsRow>

              {eff.reviewDiffMode === "auto" ? (
                <SettingsRow>
                  <SettingsWithControl
                    label="Diff 全量内联阈值 (KB)"
                    description="小于等于该体积时内联完整 Unified Diff，超过时自动切为按波次分组索引 (4–120 KB，默认 20 KB)"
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
                            Math.max(4, Math.min(120, Number(e.target.value) || 20)) *
                            1000,
                        })
                      }
                    />
                  </SettingsWithControl>
                </SettingsRow>
              ) : null}

              <SettingsRow>
                <SettingsWithControl
                  label="Strict 轨独立运行 Preflight 阶段 (strictSeparatePreflight)"
                  description="默认关闭：Strict 轨在 Spec Review 后直接进入单轮 Plan 并顺带完成 Grounding，省去 1 次全仓冷启动；开启后恢复独立 Preflight 线程"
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
                  label="盲审通过后 Simplify 精简策略 (simplifyPolicy)"
                  description="Strict 轨默认按变更体量条件触发 Simplify；设为 always 可对 Standard/Strict 一律执行，设为 off 则跳过"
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
                          {policy === "conditional"
                            ? "conditional — 按体量条件触发（推荐）"
                            : policy === "always"
                              ? "always — 始终执行精简阶段"
                              : "off — 跳过 Simplify 阶段"}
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
                      label="Simplify 触发阈值：净变更行数 (simplifyMinChangedLines)"
                      description="Strict 轨变更总增删行数达到此阈值即触发 Simplify (0–20000，默认 200)"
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
                      label="Simplify 触发阈值：变更文件数 (simplifyMinChangedFiles)"
                      description="Strict 轨变更文件数达到此阈值即触发 Simplify（与行数阈值满足其一即触发，0–500，默认 5）"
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
            </SettingsRowList>
          </SettingsSection>
        );
      })()}

      {/* Section 4: Budgets & Circuit Breakers */}
      <SettingsSection
        title="预算上限与 2-Strike 同前提熔断"
        description="超限时确定性暂停并上报，杜绝长循环烧干额度。"
      >
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl
              label="最大审查修复轮次 (maxReviewRounds)"
              description="单次 Run 最多允许的盲审-修复循环次数 (1–20)"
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
              label="同前提连败熔断阈值 (maxPremiseStrikes)"
              description="同一根因指纹连续失败达到该次数后立刻熔断并升级人工介入 (1–10)"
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
              label="单次 Run 最长耗时 (分钟)"
              description="超时后暂停并等待操作者复核 (5–1440 分钟)"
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
              label="单次 Run 最大 Token 预算"
              description="基于 BB 实时上下文窗口统计，超限自动暂停保护额度"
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
        </SettingsRowList>
      </SettingsSection>

      {/* Section 5: Anti-Goodhart Diff Guard */}
      <SettingsSection
        title="Anti-Goodhart 通用 Diff 守卫"
        description="Host 零 Token 静态拦截测试跳过、删测试、断言缩水、门槛清零与越界改动。"
      >
        <SettingsRowList>
          <SettingsRow>
            <SettingsWithControl label="启用 Anti-Goodhart Diff 守卫">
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
          {ANTI_GOODHART_RULE_IDS.map((ruleId) => {
            const enabled = !draft.antiGoodhart.disabledBuiltins.includes(ruleId);
            return (
              <SettingsRow key={ruleId}>
                <SettingsWithControl label={RULE_LABELS[ruleId]}>
                  <Switch
                    checked={enabled}
                    disabled={!draft.antiGoodhart.enabled}
                    onCheckedChange={(checked) => toggleBuiltinRule(ruleId, checked)}
                  />
                </SettingsWithControl>
              </SettingsRow>
            );
          })}
          <SettingsRow>
            <SettingsWithControl
              label="全局受保护路径 Globs（每行一条）"
              description="命中这些路径的改动将被 Host 拦截（例如 CI 配置或密钥模板）"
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
      </SettingsSection>

      {/* Unified Sticky Unsaved-Changes Bar (eliminates duplicate Save buttons) */}
      {dirty ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card/95 px-4 py-3 shadow-md backdrop-blur">
          <span className="text-sm font-medium text-foreground">
            有尚未保存的全局配置更改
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
        onChanged={refresh}
      />
    </div>
  );
}
