import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { experimental_useCommandShortcut } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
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
  SettingsListRows,
  SettingsRow,
  SettingsSection,
} from "@bb-ui/settings-section";
import { ShortcutPill } from "@bb-ui/shortcut-pill";
import { getEffectiveReasoningOptions } from "../lib/catalog-search.ts";
import {
  formatSpawnPillLabel,
  SPAWN_TARGET_COMMAND_ID,
} from "../lib/target-spec.ts";
import {
  useSpawnTargetCatalog,
  useSpawnTargetState,
} from "./useSpawnTargetData.ts";

const DEFAULT_SENTINEL = "__default__";

export function SpawnTargetSettings() {
  const shortcut = experimental_useCommandShortcut(SPAWN_TARGET_COMMAND_ID);
  const {
    state,
    isLoading,
    upsertPreset,
    removePreset,
    togglePreset,
    clearRecents,
  } = useSpawnTargetState();
  const { providers, isRefreshing, refresh } = useSpawnTargetCatalog();

  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [reasoningLevel, setReasoningLevel] = useState(DEFAULT_SENTINEL);
  const [serviceTier, setServiceTier] = useState(DEFAULT_SENTINEL);
  const [alias, setAlias] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === providerId) ?? providers[0],
    [providerId, providers],
  );

  const selectedModel = useMemo(
    () =>
      selectedProvider?.models.find((m) => m.model === modelId) ??
      selectedProvider?.models.find((m) => m.isDefault) ??
      selectedProvider?.models[0],
    [modelId, selectedProvider],
  );

  useEffect(() => {
    if (!selectedProvider) return;
    if (!providerId) setProviderId(selectedProvider.id);
    if (
      selectedModel &&
      selectedModel.model !== modelId &&
      !selectedProvider.models.some((m) => m.model === modelId)
    ) {
      setModelId(selectedModel.model);
      setReasoningLevel(
        selectedModel.defaultReasoningEffort ?? DEFAULT_SENTINEL,
      );
      setServiceTier(DEFAULT_SENTINEL);
    }
  }, [modelId, providerId, selectedModel, selectedProvider]);

  const reasoningOptions = useMemo(
    () =>
      selectedModel
        ? getEffectiveReasoningOptions(selectedModel)
        : [],
    [selectedModel],
  );

  const tierOptions = useMemo(
    () =>
      (selectedModel?.supportedServiceTiers ?? []).filter(
        (t) => t.id !== "default",
      ),
    [selectedModel],
  );

  async function handleAddPreset(event: FormEvent) {
    event.preventDefault();
    if (!selectedProvider || !selectedModel || saving) return;
    setSaving(true);
    try {
      await upsertPreset({
        alias: alias.trim() || undefined,
        label: label.trim() || undefined,
        spec: {
          providerId: selectedProvider.id,
          providerName: selectedProvider.displayName,
          model: selectedModel.model,
          modelDisplayName: selectedModel.displayName,
          reasoningLevel:
            reasoningLevel === DEFAULT_SENTINEL ? null : reasoningLevel,
          serviceTier: serviceTier === DEFAULT_SENTINEL ? null : serviceTier,
        },
      });
      setAlias("");
      setLabel("");
    } catch {
      // Error toast already shown by hook.
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <SettingsSection
        title="置顶预设与短别名"
        description="置顶的组合会在输入框打触发符或打开选择器时优先显示；短别名（如 sol、agy、ds）可直接用于模糊快搜。"
        action={
          <div className="flex items-center gap-2">
            {shortcut ? <ShortcutPill shortcut={shortcut} /> : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRefreshing}
              onClick={() => void refresh()}
            >
              {isRefreshing ? "刷新中..." : "刷新模型目录"}
            </Button>
          </div>
        }
      >
        <form onSubmit={handleAddPreset} className="space-y-3 pb-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Select
              value={selectedProvider?.id ?? ""}
              onValueChange={(nextPid) => {
                setProviderId(nextPid);
                const prov = providers.find((p) => p.id === nextPid);
                const defModel =
                  prov?.models.find((m) => m.isDefault) ?? prov?.models[0];
                setModelId(defModel?.model ?? "");
                setReasoningLevel(
                  defModel?.defaultReasoningEffort ?? DEFAULT_SENTINEL,
                );
                setServiceTier(DEFAULT_SENTINEL);
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="选择供应商" />
              </SelectTrigger>
              <SelectContent>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.displayName} ({p.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={selectedModel?.model ?? ""}
              onValueChange={(nextModelId) => {
                setModelId(nextModelId);
                const m = selectedProvider?.models.find(
                  (item) => item.model === nextModelId,
                );
                setReasoningLevel(
                  m?.defaultReasoningEffort ?? DEFAULT_SENTINEL,
                );
                setServiceTier(DEFAULT_SENTINEL);
              }}
              disabled={!selectedProvider || selectedProvider.models.length === 0}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="选择模型" />
              </SelectTrigger>
              <SelectContent>
                {(selectedProvider?.models ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.model}>
                    {m.displayName} ({m.model})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={
                reasoningOptions.some((o) => o.id === reasoningLevel)
                  ? reasoningLevel
                  : DEFAULT_SENTINEL
              }
              onValueChange={setReasoningLevel}
              disabled={reasoningOptions.length === 0}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="思考强度" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_SENTINEL}>模型默认强度</SelectItem>
                {reasoningOptions.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id}>
                    {opt.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={
                tierOptions.some((t) => t.id === serviceTier)
                  ? serviceTier
                  : DEFAULT_SENTINEL
              }
              onValueChange={setServiceTier}
              disabled={tierOptions.length === 0}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="服务档位" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_SENTINEL}>default 档位</SelectItem>
                {tierOptions.map((tier) => (
                  <SelectItem key={tier.id} value={tier.id}>
                    {tier.label ?? tier.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="短别名（可选，如 sol / agy）"
              className="h-8 text-xs sm:w-44"
              maxLength={40}
            />
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="备注用途（可选，如 高强度重构 / 跨源评审）"
              className="h-8 flex-1 text-xs"
              maxLength={80}
            />
            <Button
              type="submit"
              size="sm"
              className="h-8 shrink-0"
              disabled={!selectedProvider || !selectedModel || saving}
            >
              <Icon name="Plus" className="mr-1 size-3.5" aria-hidden="true" />
              {saving ? "保存中..." : "添加预设"}
            </Button>
          </div>
        </form>

        {isLoading ? (
          <p className="py-2 text-xs text-muted-foreground">加载中...</p>
        ) : state.presets.length === 0 ? (
          <EmptyStatePanel className="py-4 text-xs">
            暂无置顶预设。你可以从上方表单添加，或在输入框弹层中点击「置顶」一键收藏。
          </EmptyStatePanel>
        ) : (
          <SettingsListRows label="置顶预设列表">
            {state.presets.map((preset) => (
              <SettingsRow key={preset.id} className="justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {preset.alias ? (
                      <Badge variant="default" className="px-1.5 py-0 font-mono text-[11px]">
                        {preset.alias}
                      </Badge>
                    ) : null}
                    <span className="truncate text-sm font-medium text-foreground">
                      {formatSpawnPillLabel(preset.spec)}
                    </span>
                    {preset.label ? (
                      <span className="truncate text-xs text-muted-foreground">
                        · {preset.label}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-subtle-foreground">
                    {preset.spec.providerId} / {preset.spec.model}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`删除预设 ${formatSpawnPillLabel(preset.spec)}`}
                  onClick={() => void removePreset(preset.id)}
                >
                  <Icon name="Trash2" className="size-3.5" aria-hidden="true" />
                </Button>
              </SettingsRow>
            ))}
          </SettingsListRows>
        )}
      </SettingsSection>

      <SettingsSection
        title="最近使用记录 (LRU)"
        description="通过弹窗或触发符插入、或通过工具派发过的目标会自动记录在此。"
        action={
          state.recents.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void clearRecents()}
            >
              清空最近记录
            </Button>
          ) : null
        }
      >
        {state.recents.length === 0 ? (
          <EmptyStatePanel className="py-4 text-xs">
            暂无最近使用记录。
          </EmptyStatePanel>
        ) : (
          <SettingsListRows label="最近使用列表">
            {state.recents.map((recent) => (
              <SettingsRow
                key={`${recent.spec.providerId}:${recent.spec.model}:${recent.spec.reasoningLevel ?? ""}:${recent.spec.serviceTier ?? ""}`}
                className="justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm text-foreground">
                      {formatSpawnPillLabel(recent.spec)}
                    </span>
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                      x{recent.count}
                    </Badge>
                  </div>
                  <div className="truncate font-mono text-[11px] text-subtle-foreground">
                    {recent.spec.providerId} / {recent.spec.model}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 text-xs"
                  onClick={() => void togglePreset({ spec: recent.spec })}
                >
                  <Icon name="Pin" className="mr-1 size-3" aria-hidden="true" />
                  置顶
                </Button>
              </SettingsRow>
            ))}
          </SettingsListRows>
        )}
      </SettingsSection>
    </div>
  );
}
