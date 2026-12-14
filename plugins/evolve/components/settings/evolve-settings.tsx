import { useCallback, useEffect, useMemo, useState } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useBbNavigate,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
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
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { TruncateStart } from "@bb-ui/truncate-start";
import { useEvolveDashboard } from "../../hooks/use-evolve-data.ts";
import type {
  CloseoutMode,
  CloseoutTriggerPolicy,
  ExtractorProbeResultDto,
} from "../../lib/schemas/evolve.ts";
import {
  formatReasoningOptionLabel,
  resolveReasoningOptions,
  type ExecutionOptionsResponse,
  type ProviderModelEntry,
} from "../../lib/ui/provider-options.ts";
import { EVOLVE_PANEL_PATH } from "../../lib/ui/subpath.ts";
import type { EvolveRpcContract } from "../../server/contract.ts";
import { ProjectActivationManager } from "./project-activation-manager.tsx";

const DEFAULT_OPTION = "__default__";

type ProviderDirectoryEntry = ReturnType<typeof useProviders>["providers"][number];

export function EvolveSettingsSection() {
  const rpc = useRpc<EvolveRpcContract>();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const providerDirectory = useProviders();
  const { data, loading, refresh } = useEvolveDashboard();

  const [saving, setSaving] = useState(false);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupResult, setSetupResult] = useState<string | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeResult, setProbeResult] = useState<ExtractorProbeResultDto | null>(
    null,
  );
  const [catalogByProvider, setCatalogByProvider] = useState<
    Record<string, ExecutionOptionsResponse>
  >({});
  const [loadingProviderId, setLoadingProviderId] = useState<string | null>(null);
  const [catalogFetchError, setCatalogFetchError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [draftBudgetChars, setDraftBudgetChars] = useState<number | null>(null);
  const [draftMaxMemories, setDraftMaxMemories] = useState<number | null>(null);

  const settings = data?.settings;
  const diagnostics = data?.diagnostics;
  const projects = data?.projects ?? [];

  const routingProjectId = useMemo(() => {
    const enabledWithBb = projects.find((p) => p.enabled && p.bbProjectId);
    if (enabledWithBb?.bbProjectId) return enabledWithBb.bbProjectId;
    return projects.find((p) => p.bbProjectId)?.bbProjectId ?? null;
  }, [projects]);

  const routingEnvironmentId = useMemo(() => {
    const enabledProject = projects.find((p) => p.enabled);
    const worktreeWithEnv = enabledProject?.worktrees.find((w) => w.environmentId);
    if (worktreeWithEnv?.environmentId) return worktreeWithEnv.environmentId;
    for (const p of projects) {
      const wt = p.worktrees.find((w) => w.environmentId);
      if (wt?.environmentId) return wt.environmentId;
    }
    return null;
  }, [projects]);

  const sortedProviders = useMemo(() => {
    return [...providerDirectory.providers].sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }, [providerDirectory.providers]);

  const selectedProviderId = settings?.extractorProviderId ?? null;
  const selectedModelId = settings?.extractorModel ?? null;

  const selectedProvider: ProviderDirectoryEntry | null = useMemo(() => {
    if (!selectedProviderId) return null;
    return sortedProviders.find((p) => p.id === selectedProviderId) ?? null;
  }, [sortedProviders, selectedProviderId]);

  const loadModelsForProvider = useCallback(
    async (providerId: string, forceFresh = false) => {
      setLoadingProviderId(providerId);
      setCatalogFetchError(null);
      try {
        const routingArgs = routingEnvironmentId
          ? { environmentId: routingEnvironmentId }
          : routingProjectId
            ? { projectId: routingProjectId }
            : {};
        const res = await sdk.providers.models({
          ...routingArgs,
          providerId,
          preferCached: !forceFresh,
        });
        setCatalogByProvider((prev) => ({
          ...prev,
          [providerId]: res,
        }));
      } catch (err) {
        setCatalogFetchError(
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        setLoadingProviderId((curr) => (curr === providerId ? null : curr));
      }
    },
    [routingEnvironmentId, routingProjectId, sdk.providers],
  );

  useEffect(() => {
    if (!selectedProviderId) return;
    if (catalogByProvider[selectedProviderId]) return;
    void loadModelsForProvider(selectedProviderId);
  }, [catalogByProvider, loadModelsForProvider, selectedProviderId]);

  const activeCatalog = selectedProviderId
    ? catalogByProvider[selectedProviderId] ?? null
    : null;

  const catalogModels: ProviderModelEntry[] = useMemo(() => {
    if (!activeCatalog) return [];
    const seen = new Set<string>();
    const combined: ProviderModelEntry[] = [];
    for (const m of [...activeCatalog.models, ...activeCatalog.selectedOnlyModels]) {
      if (seen.has(m.model)) continue;
      seen.add(m.model);
      combined.push(m);
    }
    return combined;
  }, [activeCatalog]);

  const defaultProviderModel = useMemo(() => {
    return catalogModels.find((m) => m.isDefault) ?? catalogModels[0] ?? null;
  }, [catalogModels]);

  const selectedModel: ProviderModelEntry | null = useMemo(() => {
    if (!selectedModelId) return null;
    return (
      catalogModels.find(
        (m) => m.model === selectedModelId || m.id === selectedModelId,
      ) ?? null
    );
  }, [catalogModels, selectedModelId]);

  const effectiveModelForReasoning = selectedModel ?? defaultProviderModel;

  const reasoningOptions = useMemo(() => {
    if (!selectedProviderId) return [];
    return resolveReasoningOptions({
      provider: selectedProvider,
      selectedModel,
      defaultModel: defaultProviderModel,
    });
  }, [selectedModel, defaultProviderModel, selectedProvider, selectedProviderId]);

  const defaultReasoningLabel = useMemo(() => {
    const defId = effectiveModelForReasoning?.defaultReasoningEffort;
    if (!defId) return null;
    const found = reasoningOptions.find((opt) => opt.id === defId);
    return found?.label ?? formatReasoningOptionLabel(defId);
  }, [effectiveModelForReasoning?.defaultReasoningEffort, reasoningOptions]);

  if (loading && !data) {
    return (
      <div className="space-y-3 py-2">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (!settings || !diagnostics) return null;

  const patchSettings = async (patch: Record<string, unknown>) => {
    setSaving(true);
    setSettingsError(null);
    try {
      await rpc.call("updateSettings", patch);
      refresh();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleProviderChange = async (value: string) => {
    const nextProvider = value === DEFAULT_OPTION ? null : value;
    await patchSettings({
      extractorProviderId: nextProvider,
      extractorModel: null,
      extractorReasoningLevel: null,
    });
    if (nextProvider) {
      void loadModelsForProvider(nextProvider);
    }
  };

  const handleModelChange = async (value: string) => {
    const nextModel = value === DEFAULT_OPTION ? null : value;
    const nextModelObj = nextModel
      ? catalogModels.find((m) => m.model === nextModel || m.id === nextModel) ?? null
      : null;

    let nextReasoning = settings.extractorReasoningLevel;
    if (nextReasoning && nextModelObj) {
      if (nextModelObj.supportedReasoningEfforts.length > 0) {
        const supported = nextModelObj.supportedReasoningEfforts.some(
          (eff) => eff.reasoningEffort === nextReasoning,
        );
        if (!supported) nextReasoning = null;
      } else if (nextModelObj.reasoningDiscovery === "known") {
        nextReasoning = null;
      }
    }

    await patchSettings({
      extractorModel: nextModel,
      extractorReasoningLevel: nextReasoning,
    });
  };

  const handleReasoningChange = async (value: string) => {
    const nextReasoning = value === DEFAULT_OPTION ? null : value;
    await patchSettings({ extractorReasoningLevel: nextReasoning });
  };

  const handleResetExtractor = async () => {
    setProbeResult(null);
    await patchSettings({
      extractorProviderId: null,
      extractorModel: null,
      extractorReasoningLevel: null,
    });
  };

  const handleProbeModel = async () => {
    setProbeBusy(true);
    setProbeResult(null);
    setSettingsError(null);
    try {
      const res = await rpc.call("testExtractorModel", {
        providerId: settings.extractorProviderId ?? null,
        model: settings.extractorModel ?? null,
        reasoningLevel: settings.extractorReasoningLevel ?? null,
      });
      setProbeResult(res);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbeBusy(false);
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
    } catch (err) {
      setSetupResult(
        `安装失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSetupBusy(false);
    }
  };

  const modelCatalogError =
    catalogFetchError ??
    (activeCatalog?.modelLoadError
      ? `${activeCatalog.modelLoadError.code}${activeCatalog.modelLoadError.detail ? `: ${activeCatalog.modelLoadError.detail}` : ""}`
      : null);

  const hasExtractorOverride = Boolean(
    settings.extractorProviderId ||
      settings.extractorModel ||
      settings.extractorReasoningLevel,
  );

  const capabilitiesList = diagnostics.upstreamCapabilities
    ? [
        { key: "Wiki", ok: diagnostics.upstreamCapabilities.wiki },
        { key: "Memory", ok: diagnostics.upstreamCapabilities.memory },
        {
          key: "Consolidate",
          ok: diagnostics.upstreamCapabilities.memoryConsolidate,
        },
        { key: "KB", ok: diagnostics.upstreamCapabilities.kb },
        { key: "Closeout", ok: diagnostics.upstreamCapabilities.closeout },
        {
          key: "Workflow",
          ok: diagnostics.upstreamCapabilities.workflowRuntime,
        },
        { key: "Lint", ok: diagnostics.upstreamCapabilities.knowledgeLint },
        {
          key: "Telemetry",
          ok: diagnostics.upstreamCapabilities.knowledgeTelemetry,
        },
        {
          key: "Export",
          ok: diagnostics.upstreamCapabilities.knowledgeExport,
        },
        {
          key: "WikiDiff",
          ok: diagnostics.upstreamCapabilities.wikiChange,
        },
        { key: "SkillLearnings", ok: diagnostics.upstreamCapabilities.skillLearnings },
        {
          key: "CodeGraph",
          ok: diagnostics.codegraphAvailable,
        },
      ]
    : [];

  const shownBudgetChars = draftBudgetChars ?? settings.contextBudgetChars;
  const shownMaxMemories = draftMaxMemories ?? settings.maxInjectedMemories;

  return (
    <div className="space-y-6" data-bb-plugin="evolve">
      {settingsError ? (
        <Alert variant="destructive">
          <Icon name="AlertCircle" className="size-4" />
          <AlertTitle className="text-xs">保存配置失败</AlertTitle>
          <AlertDescription className="text-xs">{settingsError}</AlertDescription>
        </Alert>
      ) : null}
      <SettingsSection
        title="按项目开启与侧栏显示范围"
        description="仅在开启的项目中注入 Evolve 上下文/工具、执行 Closeout 自动捕获并显示在左侧栏；未开启项目保持完全静默。"
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate.toPluginPanel(EVOLVE_PANEL_PATH)}
          >
            <Icon name="Workflow" className="mr-1.5 size-3.5" />
            打开 Evolve 工作台
          </Button>
        }
      >
        <ProjectActivationManager
          settings={settings}
          projects={projects}
          onUpdated={refresh}
        />
      </SettingsSection>

      <SettingsSection
        title="上下文装配与 Closeout 提炼策略"
        description="控制每个线程自动注入的字符预算与对话结束后的自动化捕获方式（全量落盘均在外置 BB 插件目录）。"
      >
        <SettingsRowList>
          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                Closeout 自动触发时机
              </div>
              <div className="text-xs text-muted-foreground">
                默认严格对齐上游协议：仅在线程归档（thread.archived）或手动点「提炼」时运行，并按消息增量游标去重，避免每轮回复反复触发堆积待审
              </div>
            </div>
            <Select
              value={settings.closeoutTriggerPolicy}
              disabled={saving}
              onValueChange={(v) => {
                const policy = v as CloseoutTriggerPolicy;
                void patchSettings({
                  closeoutTriggerPolicy: policy,
                  autoCaptureOnIdle: policy === "idle_and_terminal",
                });
              }}
            >
              <SelectTrigger className="w-full sm:w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                <SelectItem value="terminal_only">
                  仅终态收尾（推荐，对齐上游）
                </SelectItem>
                <SelectItem value="idle_and_terminal">
                  暂停 + 终态（含 10 分钟冷却与增量游标）
                </SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                分层自动沉淀（默认关闭，仅建议高确定场景开启）
              </div>
              <div className="text-xs text-muted-foreground">
                开启后，非临时工作区内无 Wiki 冲突、非流水账的普通决策/事实将直接写入工作记忆；强约束、规则叠加、临时工作区及 Wiki 冲突始终不静默入库
              </div>
            </div>
            <Switch
              checked={settings.autoSettleLowRiskMemories}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ autoSettleLowRiskMemories: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                忽略临时草稿目录自动收尾（`draft-*` / `tmp-*`）
              </div>
              <div className="text-xs text-muted-foreground">
                无成员仓的纯临时目录跳过自动 Closeout；含真实成员仓的临时多仓工作区禁止自动静默入库，仅保留跨仓约束或自动归巢至目标仓的候选
              </div>
            </div>
            <Switch
              checked={settings.ignoreEphemeralWorkspaces}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ ignoreEphemeralWorkspaces: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                多仓 / 临时工作区候选自动归巢至目标仓
              </div>
              <div className="text-xs text-muted-foreground">
                当候选能唯一归因到某个已开启的真实成员仓库时，收尾时直接写入目标仓待审队列，避免知识孤悬临时工作区
              </div>
            </div>
            <Switch
              checked={settings.autoRouteTempWorkspaceCandidates}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ autoRouteTempWorkspaceCandidates: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                待审候选自动过期收口（TTL）
              </div>
              <div className="text-xs text-muted-foreground">
                低优先级决策/事实超期自动归档忽略（强约束保留 2 倍周期），防止待审列表长期无人审批导致堆积
              </div>
            </div>
            <Select
              value={String(settings.pendingCandidateTtlDays)}
              disabled={saving}
              onValueChange={(v) =>
                void patchSettings({ pendingCandidateTtlDays: Number(v) })
              }
            >
              <SelectTrigger className="w-full sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                <SelectItem value="0">关闭自动过期</SelectItem>
                <SelectItem value="7">7 天（强约束 14 天）</SelectItem>
                <SelectItem value="14">14 天（推荐，强约束 28 天）</SelectItem>
                <SelectItem value="30">30 天（强约束 60 天）</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                Closeout 批量 Wiki 对齐（L1 降本提速）
              </div>
              <div className="text-xs text-muted-foreground">
                提取候选后以批量模式（batchCompare）一次性对比外置 Wiki 相关/冲突条目，显著减少长对话收尾耗时与 Token 消耗
              </div>
            </div>
            <Switch
              checked={settings.batchCompareOnCloseout}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ batchCompareOnCloseout: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                写入后自动轻量主题聚簇（零 LLM 成本）
              </div>
              <div className="text-xs text-muted-foreground">
                写入或批准新记忆后按本地关键词与衰减热度自动归类 Topic，并在达到阈值时折叠旧记忆为 Fuzzy 聚簇（不调用额外模型）
              </div>
            </div>
            <Switch
              checked={settings.autoConsolidateOnWrite}
              disabled={saving}
              onCheckedChange={(checked) =>
                void patchSettings({ autoConsolidateOnWrite: checked })
              }
            />
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">模型 Closeout 提炼策略</div>
              <div className="text-xs text-muted-foreground">
                控制收尾触发时是否派生后台隐藏线程调用上游 harvestConversation 抽取候选记忆（单次最多保留 {settings.maxCandidatesPerCloseout} 条高价值提案）
              </div>
            </div>
            <Select
              value={settings.closeoutMode}
              disabled={saving}
              onValueChange={(v) =>
                void patchSettings({ closeoutMode: v as CloseoutMode })
              }
            >
              <SelectTrigger className="w-full sm:w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="evolve">
                <SelectItem value="capture_only">仅确定性约束捕获（手动点提炼才调模型）</SelectItem>
                <SelectItem value="threshold_model">按阈值自动模型提炼（推荐）</SelectItem>
                <SelectItem value="always_model">每次终态收尾均调模型提炼</SelectItem>
              </SelectContent>
            </Select>
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                单回合上下文注入上限 ({shownBudgetChars} 字符)
              </div>
              <div className="text-xs text-muted-foreground">
                始终控制在 BB SDK 32,768 字符安全红线以内（松手后保存）
              </div>
            </div>
            <div className="w-full sm:w-48">
              <Slider
                min={2000}
                max={28000}
                step={1000}
                value={[shownBudgetChars]}
                onValueChange={(val) => setDraftBudgetChars(val[0] ?? 10000)}
                onValueCommit={(val) => {
                  const nextVal = val[0] ?? 10000;
                  setDraftBudgetChars(null);
                  void patchSettings({ contextBudgetChars: nextVal });
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">
                默认注入置顶记忆条数 ({shownMaxMemories})
              </div>
              <div className="text-xs text-muted-foreground">
                除全部激活 Rule Overlays 外，默认附带的高优工作记忆数
              </div>
            </div>
            <div className="w-full sm:w-48">
              <Slider
                min={3}
                max={25}
                step={1}
                value={[shownMaxMemories]}
                onValueChange={(val) => setDraftMaxMemories(val[0] ?? 12)}
                onValueCommit={(val) => {
                  const nextVal = val[0] ?? 12;
                  setDraftMaxMemories(null);
                  void patchSettings({ maxInjectedMemories: nextVal });
                }}
              />
            </div>
          </SettingsRow>

          <SettingsRow className="flex-col items-stretch gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  后台提炼指定供应商 / 模型 / 思考强度
                </div>
                <div className="text-xs text-muted-foreground">
                  直接读取 BB 已安装的 Agent 供应商与实时模型目录；建议选择轻量快速模型专门归纳 Closeout，留空则跟随当前项目默认配置
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={saving || probeBusy}
                  onClick={() => void handleProbeModel()}
                >
                  <Icon
                    name={probeBusy ? "Loading" : "Play"}
                    className={
                      probeBusy ? "mr-1 size-3 animate-spin" : "mr-1 size-3"
                    }
                  />
                  {probeBusy ? "探测连通性中..." : "探测模型连通性"}
                </Button>
                {selectedProviderId ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={loadingProviderId === selectedProviderId}
                    onClick={() => void loadModelsForProvider(selectedProviderId, true)}
                  >
                    <Icon
                      name={
                        loadingProviderId === selectedProviderId
                          ? "Loading"
                          : "FolderSync"
                      }
                      className={
                        loadingProviderId === selectedProviderId
                          ? "mr-1 size-3 animate-spin"
                          : "mr-1 size-3"
                      }
                    />
                    刷新模型
                  </Button>
                ) : null}
                {hasExtractorOverride ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={saving}
                    onClick={() => void handleResetExtractor()}
                  >
                    恢复默认
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {/* 1. Provider Picker */}
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  供应商 (Provider)
                </Label>
                <Select
                  value={settings.extractorProviderId ?? DEFAULT_OPTION}
                  disabled={saving}
                  onValueChange={(val) => void handleProviderChange(val)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue placeholder="跟随 BB 默认供应商" />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      跟随 BB 默认供应商
                    </SelectItem>
                    {sortedProviders.map((p) => (
                      <SelectItem key={p.id} value={p.id} className="text-xs">
                        <div className="flex items-center gap-1.5">
                          <ProviderIcon
                            providerKind="agent"
                            provider={p}
                            className="size-3.5 shrink-0"
                          />
                          <span>{p.displayName}</span>
                          {!p.available ? (
                            <span className="text-[10px] text-muted-foreground">
                              (未就绪)
                            </span>
                          ) : null}
                        </div>
                      </SelectItem>
                    ))}
                    {settings.extractorProviderId &&
                    !sortedProviders.some(
                      (p) => p.id === settings.extractorProviderId,
                    ) ? (
                      <SelectItem
                        value={settings.extractorProviderId}
                        className="text-xs"
                      >
                        {settings.extractorProviderId} (已保存自定义项)
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>

              {/* 2. Model Picker */}
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  模型 (Model)
                </Label>
                <Select
                  value={
                    settings.extractorProviderId
                      ? settings.extractorModel ?? DEFAULT_OPTION
                      : DEFAULT_OPTION
                  }
                  disabled={saving || !settings.extractorProviderId}
                  onValueChange={(val) => void handleModelChange(val)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue
                      placeholder={
                        !settings.extractorProviderId
                          ? "请先选择供应商"
                          : loadingProviderId === settings.extractorProviderId
                            ? "加载模型列表中..."
                            : "跟随供应商默认模型"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      {!settings.extractorProviderId
                        ? "跟随 BB 项目默认模型"
                        : defaultProviderModel
                          ? `跟随供应商默认 (${defaultProviderModel.displayName})`
                          : "跟随供应商默认模型"}
                    </SelectItem>
                    {catalogModels.map((m) => (
                      <SelectItem key={m.model} value={m.model} className="text-xs">
                        <div className="flex items-center gap-1.5">
                          <span>{m.displayName}</span>
                          {m.isDefault ? (
                            <span className="text-[10px] text-muted-foreground">
                              (默认)
                            </span>
                          ) : null}
                        </div>
                      </SelectItem>
                    ))}
                    {settings.extractorModel &&
                    !catalogModels.some(
                      (m) =>
                        m.model === settings.extractorModel ||
                        m.id === settings.extractorModel,
                    ) ? (
                      <SelectItem value={settings.extractorModel} className="text-xs">
                        {settings.extractorModel} (当前配置)
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>

              {/* 3. Reasoning Level Picker */}
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">
                  思考强度 (Reasoning)
                </Label>
                <Select
                  value={
                    settings.extractorProviderId
                      ? settings.extractorReasoningLevel ?? DEFAULT_OPTION
                      : DEFAULT_OPTION
                  }
                  disabled={
                    saving ||
                    !settings.extractorProviderId ||
                    (reasoningOptions.length === 0 &&
                      !settings.extractorReasoningLevel)
                  }
                  onValueChange={(val) => void handleReasoningChange(val)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue placeholder="跟随模型默认" />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="evolve">
                    <SelectItem value={DEFAULT_OPTION} className="text-xs">
                      {!settings.extractorProviderId
                        ? "跟随模型默认思考强度"
                        : defaultReasoningLabel
                          ? `跟随默认 (${defaultReasoningLabel})`
                          : reasoningOptions.length === 0
                            ? "该模型无额外思考强度（默认）"
                            : "跟随模型默认思考强度"}
                    </SelectItem>
                    {reasoningOptions.map((lvl) => (
                      <SelectItem key={lvl.id} value={lvl.id} className="text-xs">
                        {lvl.label}
                      </SelectItem>
                    ))}
                    {settings.extractorReasoningLevel &&
                    !reasoningOptions.some(
                      (lvl) => lvl.id === settings.extractorReasoningLevel,
                    ) ? (
                      <SelectItem
                        value={settings.extractorReasoningLevel}
                        className="text-xs"
                      >
                        {formatReasoningOptionLabel(settings.extractorReasoningLevel)} (当前配置)
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>
                {!settings.extractorProviderId
                  ? "当前生效：跟随 BB 全局 / 当前项目默认供应商、模型与思考强度"
                  : `当前生效：${selectedProvider?.displayName ?? settings.extractorProviderId} · ${
                      selectedModel?.displayName ??
                      settings.extractorModel ??
                      (defaultProviderModel
                        ? `默认 (${defaultProviderModel.displayName})`
                        : "供应商默认模型")
                    } · 思考强度 ${
                      settings.extractorReasoningLevel
                        ? formatReasoningOptionLabel(settings.extractorReasoningLevel)
                        : defaultReasoningLabel
                          ? `默认 (${defaultReasoningLabel})`
                          : "模型默认"
                    }`}
              </span>
              {loadingProviderId === settings.extractorProviderId ? (
                <span>正在读取实时模型目录...</span>
              ) : null}
            </div>

            {probeResult ? (
              <Alert variant={probeResult.ok ? "default" : "destructive"}>
                <Icon
                  name={probeResult.ok ? "Check" : "AlertCircle"}
                  className="size-4"
                />
                <AlertTitle className="text-xs">
                  {probeResult.ok
                    ? `模型连通性正常 · ${probeResult.latencyMs}ms`
                    : `模型连通性失败 · ${probeResult.latencyMs}ms`}
                </AlertTitle>
                <AlertDescription className="space-y-1 text-xs">
                  <div className="font-mono text-[11px] text-muted-foreground">
                    provider={probeResult.providerId ?? "project-default"} · model=
                    {probeResult.model ?? "provider-default"}
                  </div>
                  {probeResult.ok ? (
                    <div className="break-all font-mono text-[11px]">
                      返回：{probeResult.output || "OK"}
                    </div>
                  ) : (
                    <div className="break-all text-xs">
                      {probeResult.error ?? "未收到模型有效响应"}
                    </div>
                  )}
                </AlertDescription>
              </Alert>
            ) : null}

            {modelCatalogError ? (
              <Alert>
                <Icon name="AlertTriangle" className="size-4" />
                <AlertTitle className="text-xs">无法获取该供应商实时模型列表</AlertTitle>
                <AlertDescription className="text-xs">
                  {modelCatalogError}（若选“跟随默认”仍可正常按供应商默认模型派生提炼线程）
                </AlertDescription>
              </Alert>
            ) : null}
          </SettingsRow>
        </SettingsRowList>
      </SettingsSection>

      <SettingsSection
        title="内置上游内核与原生运行时诊断"
        description={`上游版本 ${diagnostics.upstreamName}@${diagnostics.upstreamVersion} (${diagnostics.upstreamCommit.slice(0, 12)})`}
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
          <SettingsRow className="justify-between gap-3">
            <span>上游内核加载状态 (Export-First 桥接)</span>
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
          {capabilitiesList.length > 0 ? (
            <SettingsRow className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="shrink-0">上游能力探测矩阵</span>
              <div className="flex flex-wrap justify-start gap-1 sm:justify-end">
                {capabilitiesList.map((cap) => (
                  <Pill
                    key={cap.key}
                    variant={cap.ok ? "secondary" : "outline"}
                    size="sm"
                  >
                    {cap.key} {cap.ok ? "✓" : "✕"}
                  </Pill>
                ))}
              </div>
            </SettingsRow>
          ) : null}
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
