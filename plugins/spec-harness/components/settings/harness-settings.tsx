import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { SettingsSection } from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { useHarnessDashboard } from "../../hooks/use-harness-data.ts";
import type { SpecHarnessRpcContract } from "../../lib/contract.ts";
import {
  ANTI_GOODHART_RULE_IDS,
  type AntiGoodhartRuleId,
  type GlobalSettings,
  TRACKS,
  type Track,
} from "../../lib/schemas.ts";
import { ModelCascadeEditor } from "../shared/model-cascade-editor.tsx";
import { TRACK_LABELS } from "../shared/status-badges.tsx";

const RULE_LABELS: Record<AntiGoodhartRuleId, string> = {
  "test-skip-added": "拦截新增 .skip / .only / xit / pytest.skip",
  "test-file-deleted": "拦截删除测试文件",
  "assertion-drop": "拦截测试断言净减少",
  "threshold-downgrade": "拦截清零门槛与 @ts-ignore / eslint-disable 暴增",
  "protected-path": "拦截保护路径改动",
  "out-of-scope": "拦截超出波次声明范围的文件改动",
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

  const patchDraft = (next: GlobalSettings) => {
    setDraft(next);
    setDirty(true);
  };

  useEffect(() => {
    if (!data?.settings) return;
    if (!dirty) {
      setDraft(data.settings);
      setProtectedText(data.settings.antiGoodhart.protectedGlobs.join("\n"));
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
      <div className="p-4 text-xs text-muted-foreground">
        正在加载 Spec Harness 配置...
      </div>
    );
  }
  if (!draft) return null;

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
    <div className="space-y-6 pb-8" data-bb-plugin="spec-harness">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="sh-wrap-safe text-xs">
            {error}
          </AlertDescription>
        </Alert>
      ) : null}
      {message ? (
        <Alert className="sh-surface-success">
          <AlertDescription className="text-xs">{message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Section 1: Ordered Per-Stage Model Cascades */}
      <SettingsSection
        title="每阶段有序模型池与自动容灾 (Model Cascades)"
        description="按序从 #1 依次回退：同供应商模型直接复用当前线程无缝切换，跨供应商自动携带 Handoff Capsule 并在同一工作区拉起接力线程。"
      >
        <div className="p-3 sm:p-4">
          <ModelCascadeEditor
            cascades={draft.cascades}
            modelHealth={data?.modelHealth ?? []}
            onChanged={refresh}
          />
        </div>
      </SettingsSection>

      {/* Section 2: Delivery Track & Automation */}
      <SettingsSection
        title="默认交付轨与自动化行为"
        description="Spec Harness 严格仅执行本地 git commit，物理禁止 git push。"
        action={
          <Button
            size="sm"
            disabled={saving}
            onClick={() => void saveDraft()}
            className="sh-touch-btn h-9 px-4 text-xs"
          >
            {saving ? "保存中..." : "保存配置"}
          </Button>
        }
      >
        <div className="divide-y divide-border text-xs">
          <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="font-medium">默认交付轨</div>
              <div className="text-[11px] text-muted-foreground">
                启动新 Run 时的默认仪式强度，可按项目或按次覆盖
              </div>
            </div>
            <Select
              value={draft.defaultTrack}
              onValueChange={(v) =>
                patchDraft({ ...draft, defaultTrack: v as Track })
              }
            >
              <SelectTrigger className="h-9 w-full text-xs sm:w-52">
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
          </div>

          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">阶段推进后自动派发 Agent 线程</div>
              <div className="text-[11px] text-muted-foreground">
                关闭后每次进入新阶段会停下等待你手动点击“推进”
              </div>
            </div>
            <Switch
              checked={draft.autoDispatch}
              onCheckedChange={(checked) =>
                patchDraft({ ...draft, autoDispatch: checked })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">Agent 线程空闲时自动回收并运行门禁</div>
              <div className="text-[11px] text-muted-foreground">
                盲审线程若未提交合法结构化 Verdict 仍会严格 Fail-Closed 拦截
              </div>
            </div>
            <Switch
              checked={draft.autoAdvanceOnIdle}
              onCheckedChange={(checked) =>
                patchDraft({ ...draft, autoAdvanceOnIdle: checked })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">OpenSpec 归档后自动本地 Git Commit</div>
              <div className="text-[11px] text-muted-foreground">
                仅提交到本地仓库，绝不推送到远端
              </div>
            </div>
            <Switch
              checked={draft.autoCommitOnArchive}
              onCheckedChange={(checked) =>
                patchDraft({ ...draft, autoCommitOnArchive: checked })
              }
            />
          </div>
        </div>
      </SettingsSection>

      {/* Section 3: Failover & Heterogeneous Review */}
      <SettingsSection
        title="容灾切换策略与盲审异构防碰撞"
        description="精细控制同供应商切换、半程失败交接与盲审防自审碰撞行为。"
      >
        <div className="divide-y divide-border text-xs">
          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">盲审自动避开主实现模型 (异构防碰撞)</div>
              <div className="text-[11px] text-muted-foreground">
                当审查阶段首选模型与最后活跃的 Worker 模型相同时，自动选用下一个健康异构模型
              </div>
            </div>
            <Switch
              checked={draft.failover.heterogeneousReview}
              onCheckedChange={(checked) =>
                patchDraft({
                  ...draft,
                  failover: { ...draft.failover, heterogeneousReview: checked },
                })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">同供应商切模型前默认执行 Compact</div>
              <div className="text-[11px] text-muted-foreground">
                在长对话中切换至较小上下文模型时降低截断风险
              </div>
            </div>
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
          </div>

          <div className="flex items-center justify-between gap-3 p-3">
            <div className="min-w-0">
              <div className="font-medium">
                半程写入失败 (inputAccepted=true) 跨供应商切换前暂停人工确认
              </div>
              <div className="text-[11px] text-muted-foreground">
                默认自动携带实时 git status / diff 快照接力；开启后将在半程崩盘时先暂停让你检视工作区
              </div>
            </div>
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
          </div>

          <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">瞬时错误原地重试次数 (maxRetries)</Label>
              <Input
                type="number"
                min={0}
                max={5}
                value={draft.failover.defaultMaxRetries}
                onChange={(e) =>
                  patchDraft({
                    ...draft,
                    failover: {
                      ...draft.failover,
                      defaultMaxRetries: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                    },
                  })
                }
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">默认故障冷却时长 (秒)</Label>
              <Input
                type="number"
                min={10}
                max={3600}
                value={Math.round(draft.failover.defaultCooldownMs / 1000)}
                onChange={(e) =>
                  patchDraft({
                    ...draft,
                    failover: {
                      ...draft.failover,
                      defaultCooldownMs:
                        Math.max(10, Math.min(3600, Number(e.target.value) || 300)) * 1000,
                    },
                  })
                }
                className="h-9 text-xs"
              />
            </div>
          </div>
        </div>
      </SettingsSection>

      {/* Section 4: Budgets & Circuit Breakers */}
      <SettingsSection
        title="预算上限与 2-Strike 同前提熔断"
        description="超限时确定性暂停并上报，杜绝长循环烧干额度。"
      >
        <div className="grid grid-cols-1 gap-3 p-3 text-xs sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">最大审查修复轮次 (maxReviewRounds)</Label>
            <Input
              type="number"
              min={1}
              max={20}
              value={draft.budget.maxReviewRounds}
              onChange={(e) =>
                patchDraft({
                  ...draft,
                  budget: {
                    ...draft.budget,
                    maxReviewRounds: Math.max(1, Math.min(20, Number(e.target.value) || 4)),
                  },
                })
              }
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">同前提连败熔断阈值 (maxPremiseStrikes)</Label>
            <Input
              type="number"
              min={1}
              max={10}
              value={draft.budget.maxPremiseStrikes}
              onChange={(e) =>
                patchDraft({
                  ...draft,
                  budget: {
                    ...draft.budget,
                    maxPremiseStrikes: Math.max(1, Math.min(10, Number(e.target.value) || 2)),
                  },
                })
              }
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">单次 Run 最长耗时 (分钟)</Label>
            <Input
              type="number"
              min={5}
              max={1440}
              value={draft.budget.maxDurationMin}
              onChange={(e) =>
                patchDraft({
                  ...draft,
                  budget: {
                    ...draft.budget,
                    maxDurationMin: Math.max(5, Math.min(1440, Number(e.target.value) || 120)),
                  },
                })
              }
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">单次 Run 最大 Token 预算</Label>
            <Input
              type="number"
              min={10000}
              max={100000000}
              value={draft.budget.maxTokens}
              onChange={(e) =>
                patchDraft({
                  ...draft,
                  budget: {
                    ...draft.budget,
                    maxTokens: Math.max(10_000, Number(e.target.value) || 1_500_000),
                  },
                })
              }
              className="h-9 text-xs"
            />
          </div>
        </div>
      </SettingsSection>

      {/* Section 5: Anti-Goodhart Diff Guard */}
      <SettingsSection
        title="Anti-Goodhart 通用 Diff 守卫"
        description="Host 零 Token 静态拦截测试跳过、删测试、断言缩水、门槛清零与越界改动。"
      >
        <div className="divide-y divide-border text-xs">
          <div className="flex items-center justify-between gap-3 p-3">
            <div className="font-medium">启用 Anti-Goodhart Diff 守卫</div>
            <Switch
              checked={draft.antiGoodhart.enabled}
              onCheckedChange={(checked) =>
                patchDraft({
                  ...draft,
                  antiGoodhart: { ...draft.antiGoodhart, enabled: checked },
                })
              }
            />
          </div>
          {ANTI_GOODHART_RULE_IDS.map((ruleId) => {
            const enabled = !draft.antiGoodhart.disabledBuiltins.includes(ruleId);
            return (
              <div
                key={ruleId}
                className="flex items-center justify-between gap-3 p-3"
              >
                <span className="sh-wrap-safe">{RULE_LABELS[ruleId]}</span>
                <Switch
                  checked={enabled}
                  disabled={!draft.antiGoodhart.enabled}
                  onCheckedChange={(checked) => toggleBuiltinRule(ruleId, checked)}
                />
              </div>
            );
          })}
          <div className="space-y-1.5 p-3">
            <Label className="text-xs">全局受保护路径 Globs（每行一条）</Label>
            <Textarea
              value={protectedText}
              onChange={(e) => {
                setProtectedText(e.target.value);
                setDirty(true);
              }}
              placeholder="例如: .github/workflows/**"
              rows={3}
              className="font-mono text-xs"
            />
          </div>
        </div>
      </SettingsSection>

      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={saving}
          onClick={() => void saveDraft()}
          className="sh-touch-btn h-10 w-full sm:w-auto sm:px-6 text-xs"
        >
          {saving ? "保存中..." : "保存全部配置"}
        </Button>
      </div>
    </div>
  );
}
