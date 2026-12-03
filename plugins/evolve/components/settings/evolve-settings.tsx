import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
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
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveDashboard } from "../../hooks/use-evolve-data.ts";
import type { CloseoutMode } from "../../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ProjectActivationManager } from "./project-activation-manager.tsx";

export function EvolveSettingsSection() {
  const rpc = useRpc<EvolveRpcContract>();
  const { data, loading, refresh } = useEvolveDashboard();

  const [saving, setSaving] = useState(false);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupResult, setSetupResult] = useState<string | null>(null);
  const [providerInput, setProviderInput] = useState<string | null>(null);
  const [modelInput, setModelInput] = useState<string | null>(null);

  if (loading && !data) {
    return (
      <div className="space-y-3 py-2">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const settings = data?.settings;
  const diagnostics = data?.diagnostics;
  if (!settings || !diagnostics) return null;

  const patchSettings = async (patch: Record<string, unknown>) => {
    setSaving(true);
    try {
      await rpc.call("updateSettings", patch);
      refresh();
    } finally {
      setSaving(false);
    }
  };

  const handleSetupRuntime = async () => {
    setSetupBusy(true);
    setSetupResult(null);
    try {
      const res = await rpc.call("setupNativeRuntime", {});
      setSetupResult(
        res.serverOk && res.hostOk
          ? "原生分词与 CodeGraph 二进制已在 BB 插件私有目录安装就绪。"
          : `安装未完全成功: ${res.error ?? "请检查网络或手动执行 bb evolve setup"}`,
      );
      refresh();
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <div className="space-y-6" data-bb-plugin="evolve">
      <SettingsSection
        title="按项目开启与侧栏显示范围"
        description="仅在开启的项目中注入 Evolve 上下文/工具、执行 Closeout 自动捕获并显示在左侧栏；未开启项目保持完全静默。"
      >
        <ProjectActivationManager
          settings={settings}
          projects={data?.projects ?? []}
          onUpdated={refresh}
        />
      </SettingsSection>

      <SettingsSection
        title="上下文装配与 Closeout 提炼策略"
        description="控制每个线程自动注入的字符预算与对话结束后的自动化捕获方式（全量落盘均在外置 BB 插件目录）。"
      >
        <SettingsRowList>
          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                对话结束捕获 (thread.idle / archived)
              </div>
              <div className="text-xs text-muted-foreground">
                先做零成本确定性信号捕获，收集变动文件与约束提示
              </div>
            </div>
            <Switch
              checked={settings.autoCaptureOnIdle}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ autoCaptureOnIdle: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">模型 Closeout 提炼策略</div>
              <div className="text-xs text-muted-foreground">
                选择何时自动派生后台隐藏线程调用上游 harvestConversation 抽取候选记忆
              </div>
            </div>
            <Select
              value={settings.closeoutMode}
              onValueChange={(v) =>
                void patchSettings({ closeoutMode: v as CloseoutMode })
              }
            >
              <SelectTrigger className="w-full sm:w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                <SelectItem value="capture_only">仅确定性捕获（手动触发模型）</SelectItem>
                <SelectItem value="threshold_model">按阈值自动提炼（推荐）</SelectItem>
                <SelectItem value="always_model">每次 idle 都自动模型提炼</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                单回合上下文注入上限 ({settings.contextBudgetChars} 字符)
              </div>
              <div className="text-xs text-muted-foreground">
                始终控制在 BB SDK 32,768 字符安全红线以内
              </div>
            </div>
            <div className="w-full sm:w-48">
              <Slider
                min={2000}
                max={28000}
                step={1000}
                value={[settings.contextBudgetChars]}
                onValueChange={(val) =>
                  void patchSettings({ contextBudgetChars: val[0] ?? 10000 })
                }
              />
            </div>
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                默认注入置顶记忆条数 ({settings.maxInjectedMemories})
              </div>
              <div className="text-xs text-muted-foreground">
                除全部激活 Rule Overlays 外，默认附带的高优工作记忆数
              </div>
            </div>
            <div className="w-full sm:w-48">
              <Slider
                min={1}
                max={30}
                step={1}
                value={[settings.maxInjectedMemories]}
                onValueChange={(val) =>
                  void patchSettings({ maxInjectedMemories: val[0] ?? 12 })
                }
              />
            </div>
          </SettingsRow>

          <SettingsRow className="flex-wrap justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                后台提炼指定 Provider / Model (留空使用项目默认)
              </div>
              <div className="text-xs text-muted-foreground">
                例如指定轻量快速模型专门负责 Closeout 文本归纳
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={providerInput ?? settings.extractorProviderId ?? ""}
                onChange={(e) => setProviderInput(e.target.value)}
                placeholder="providerId (可选)"
                className="h-8 min-w-[130px] flex-1 text-xs sm:w-36 sm:flex-none"
              />
              <Input
                value={modelInput ?? settings.extractorModel ?? ""}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder="model (可选)"
                className="h-8 min-w-[150px] flex-1 text-xs sm:w-44 sm:flex-none"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() =>
                  void patchSettings({
                    extractorProviderId:
                      (providerInput ?? settings.extractorProviderId)?.trim() ||
                      null,
                    extractorModel:
                      (modelInput ?? settings.extractorModel)?.trim() || null,
                  })
                }
              >
                保存
              </Button>
            </div>
          </SettingsRow>
        </SettingsRowList>
      </SettingsSection>

      <SettingsSection
        title="内置上游内核与原生运行时诊断"
        description={`上游版本 ${diagnostics.upstreamName}@${diagnostics.upstreamVersion} (${diagnostics.upstreamCommit.slice(0, 10)})`}
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={setupBusy}
            onClick={handleSetupRuntime}
          >
            <Icon name="FolderSync" className="mr-1 size-3.5" />
            {setupBusy ? "安装中..." : "安装 / 修复原生运行时"}
          </Button>
        }
      >
        <SettingsRowList>
          <SettingsRow className="justify-between">
            <span>上游内核加载状态 (Memory / Wiki / WorkflowStore)</span>
            <Badge
              variant="outline"
              className={
                diagnostics.upstreamLoaded
                  ? "evolve-badge-success border-0"
                  : "evolve-badge-danger border-0"
              }
            >
              {diagnostics.upstreamLoaded ? "已加载" : "未就绪"}
            </Badge>
          </SettingsRow>
          <SettingsRow className="justify-between">
            <span>中文分词 (@node-rs/jieba)</span>
            <Badge
              variant="outline"
              className={
                diagnostics.jiebaAvailable
                  ? "evolve-badge-success border-0"
                  : "evolve-badge-warning border-0"
              }
            >
              {diagnostics.jiebaAvailable ? "就绪" : "缺失"}
            </Badge>
          </SettingsRow>
          <SettingsRow className="justify-between">
            <span>代码图谱 (@colbymchenry/codegraph)</span>
            <Badge
              variant="outline"
              className={
                diagnostics.codegraphAvailable
                  ? "evolve-badge-success border-0"
                  : "evolve-badge-warning border-0"
              }
            >
              {diagnostics.codegraphAvailable ? "就绪" : "待初始化"}
            </Badge>
          </SettingsRow>
          <SettingsRow className="flex-col items-stretch gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="shrink-0">外置项目库根目录</span>
            <TruncateStart className="max-w-full font-mono text-xs text-muted-foreground sm:max-w-[60%]">
              {diagnostics.storageRoot}
            </TruncateStart>
          </SettingsRow>
        </SettingsRowList>

        {setupResult ? (
          <Alert className="mt-3">
            <AlertTitle>运行时配置结果</AlertTitle>
            <AlertDescription className="text-xs">{setupResult}</AlertDescription>
          </Alert>
        ) : null}
      </SettingsSection>
    </div>
  );
}
