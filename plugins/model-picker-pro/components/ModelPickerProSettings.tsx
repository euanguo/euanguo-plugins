import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_INLINE_SELECT_CLASS,
  SettingsListItem,
  SettingsListMessage,
  SettingsListRows,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { announcePickerProStateChanged } from "../lib/runtime.ts";
import {
  RECENT_LIMIT_CHOICES,
  STATE_CHANNEL,
  formatReasoningLabel,
  modelComboKey,
  type FavoriteModel,
  type PickerModel,
  type PickerProState,
  type RecentModel,
} from "../lib/types.ts";
import type {
  ConfigPatchInput,
  modelPickerProRpcContract,
} from "../server/contract.ts";

function findModel(
  state: PickerProState,
  providerId: string,
  modelId: string,
): PickerModel | undefined {
  const provider = state.providers.find((p) => p.id === providerId);
  return (
    provider?.models.find((m) => m.id === modelId) ??
    provider?.more.find((m) => m.id === modelId)
  );
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return new Date(timestamp).toLocaleDateString();
}

export function ModelPickerProSettings() {
  const rpc = useRpc<typeof modelPickerProRpcContract>();
  const [state, setState] = useState<PickerProState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(() => {
    void rpc
      .call("getState", {})
      .then((next) => {
        setState(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [rpc]);

  useEffect(() => {
    load();
  }, [load]);

  useRealtime(STATE_CHANNEL, () => {
    load();
  });

  const applyMutation = useCallback(
    async (key: string, action: () => Promise<PickerProState>) => {
      setBusyKey(key);
      setError(null);
      try {
        const next = await action();
        setState(next);
        announcePickerProStateChanged(next);
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusyKey(null);
      }
    },
    [],
  );

  const updateConfig = useCallback(
    (patch: ConfigPatchInput) => {
      void applyMutation("config", () => rpc.call("saveConfig", patch));
    },
    [applyMutation, rpc],
  );

  const removeFavorite = useCallback(
    (fav: FavoriteModel) => {
      const key = `fav:${fav.providerId}/${fav.model}`;
      void applyMutation(key, () =>
        rpc.call("removeFavorite", {
          providerId: fav.providerId,
          model: fav.model,
        }),
      );
    },
    [applyMutation, rpc],
  );

  const toggleRecentFavorite = useCallback(
    (recent: RecentModel, isCurrentlyFavorite: boolean) => {
      const key = `recent-fav:${recent.providerId}/${recent.model}`;
      if (isCurrentlyFavorite) {
        void applyMutation(key, () =>
          rpc.call("removeFavorite", {
            providerId: recent.providerId,
            model: recent.model,
          }),
        );
      } else {
        void applyMutation(key, () =>
          rpc.call("toggleFavorite", {
            providerId: recent.providerId,
            model: recent.model,
            reasoningLevel: recent.reasoningLevel,
            ...(recent.serviceTier ? { serviceTier: recent.serviceTier } : {}),
          }),
        );
      }
    },
    [applyMutation, rpc],
  );

  const removeRecent = useCallback(
    (recent: RecentModel) => {
      const key = `recent:${recent.providerId}/${recent.model}`;
      void applyMutation(key, () =>
        rpc.call("removeRecent", {
          providerId: recent.providerId,
          model: recent.model,
        }),
      );
    },
    [applyMutation, rpc],
  );

  const favoriteKeys = useMemo(
    () => new Set((state?.favorites ?? []).map(modelComboKey)),
    [state?.favorites],
  );

  if (state === null) {
    return (
      <div className={SETTINGS_CARD_CLASS}>
        {error ? (
          <SettingsListMessage tone="error">{error}</SettingsListMessage>
        ) : (
          <SettingsListMessage>正在加载模型选择器设置…</SettingsListMessage>
        )}
      </div>
    );
  }

  const { config, favorites, recentModels, providers } = state;

  return (
    <div className="space-y-6">
      {error ? (
        <Alert variant="destructive">
          <Icon name="AlertTriangle" className="size-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <SettingsSection
        title="功能开关"
        description="分别控制总开关、行内收藏星标以及最近使用模型置顶；关闭总开关会立刻恢复 BB 原生模型选择器。"
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={busyKey !== null}
            onClick={() => void applyMutation("reset", () => rpc.call("resetAll", {}))}
          >
            恢复默认
          </Button>
        }
      >
        <SettingsRowList>
          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="启用 Model Picker Pro"
              description="总开关：关闭后立即移除所有注入的标签页、星标与排序样式。"
            >
              <Switch
                checked={config.enabled}
                disabled={busyKey === "config"}
                onCheckedChange={(enabled) => updateConfig({ enabled })}
                aria-label="启用 Model Picker Pro"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="收藏模型（星标 & Favorites）"
              description="在桌面端模型选择器每一行显示星标，并保存 Provider + 模型 + 推理等级。"
            >
              <Switch
                checked={config.favoritesEnabled}
                disabled={!config.enabled || busyKey === "config"}
                onCheckedChange={(favoritesEnabled) =>
                  updateConfig({ favoritesEnabled })
                }
                aria-label="收藏模型（星标 & Favorites）"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="最近使用模型排在前面"
              description="自动追踪全站线程与发送动作，将最近使用过的模型置顶到原生 Provider 列表及专属标签页。"
            >
              <Switch
                checked={config.recentFirstEnabled}
                disabled={!config.enabled || busyKey === "config"}
                onCheckedChange={(recentFirstEnabled) =>
                  updateConfig({ recentFirstEnabled })
                }
                aria-label="最近使用模型排在前面"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="未选模型时自动打开专属页"
              description="新建线程或输入框尚未选择模型时，打开选择器自动切换到 Favorites & Recent 标签页。"
            >
              <Switch
                checked={config.autoOpenTab}
                disabled={
                  !config.enabled ||
                  (!config.favoritesEnabled && !config.recentFirstEnabled) ||
                  busyKey === "config"
                }
                onCheckedChange={(autoOpenTab) => updateConfig({ autoOpenTab })}
                aria-label="未选模型时自动打开专属页"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="最近使用保留数量上限"
              description="超过上限的较早使用记录会自动裁剪。"
            >
              <Select
                value={String(config.maxRecentModels)}
                disabled={
                  !config.enabled ||
                  !config.recentFirstEnabled ||
                  busyKey === "config"
                }
                onValueChange={(value) => {
                  const parsed = Number.parseInt(value, 10);
                  if (Number.isFinite(parsed)) {
                    updateConfig({ maxRecentModels: parsed });
                  }
                }}
              >
                <SelectTrigger
                  className={SETTINGS_INLINE_SELECT_CLASS}
                  aria-label="最近使用保留数量上限"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {RECENT_LIMIT_CHOICES.map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {count} 条
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </div>
        </SettingsRowList>
      </SettingsSection>

      <SettingsSection
        title="已收藏模型"
        description="点击模型选择器行末的星标即可收藏；这里可随时管理或移除。"
        action={
          favorites.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busyKey !== null}
              onClick={() =>
                void applyMutation("clearFav", () => rpc.call("clearFavorites", {}))
              }
            >
              清空收藏
            </Button>
          ) : null
        }
      >
        {favorites.length === 0 ? (
          <EmptyStatePanel className="border-0 py-3">
            还没有收藏的模型。打开任意输入框的模型选择器，点击行末星标即可添加。
          </EmptyStatePanel>
        ) : (
          <SettingsListRows dividers>
            {favorites.map((fav) => {
              const provider = providers.find((p) => p.id === fav.providerId);
              const model = findModel(state, fav.providerId, fav.model);
              const reasoning = formatReasoningLabel(fav.reasoningLevel, model);
              const key = `fav:${fav.providerId}/${fav.model}`;
              return (
                <SettingsListItem
                  key={key}
                  title={model?.displayName ?? fav.model}
                  meta={[
                    provider?.displayName ?? fav.providerId,
                    reasoning || null,
                    fav.serviceTier && fav.serviceTier !== "default"
                      ? fav.serviceTier
                      : null,
                  ]}
                  badge={<Badge variant="secondary">已收藏</Badge>}
                  control={
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyKey !== null}
                      onClick={() => removeFavorite(fav)}
                      aria-label={`移除 ${model?.displayName ?? fav.model}`}
                    >
                      {busyKey === key ? "移除中…" : "移除"}
                    </Button>
                  }
                />
              );
            })}
          </SettingsListRows>
        )}
      </SettingsSection>

      <SettingsSection
        title="最近使用模型"
        description="按最近使用时间倒序排列，并同步用于置顶原生 Provider 列表中的对应模型。"
        action={
          recentModels.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busyKey !== null}
              onClick={() =>
                void applyMutation("clearRecent", () => rpc.call("clearRecent", {}))
              }
            >
              清空记录
            </Button>
          ) : null
        }
      >
        {recentModels.length === 0 ? (
          <EmptyStatePanel className="border-0 py-3">
            暂无最近使用记录。发送消息或在选择器中点选模型后会自动记录。
          </EmptyStatePanel>
        ) : (
          <SettingsListRows dividers>
            {recentModels.map((recent) => {
              const provider = providers.find((p) => p.id === recent.providerId);
              const model = findModel(state, recent.providerId, recent.model);
              const reasoning = formatReasoningLabel(
                recent.reasoningLevel,
                model,
              );
              const isStarred = favoriteKeys.has(modelComboKey(recent));
              const favBusyKey = `recent-fav:${recent.providerId}/${recent.model}`;
              const rmBusyKey = `recent:${recent.providerId}/${recent.model}`;

              return (
                <SettingsListItem
                  key={rmBusyKey}
                  title={model?.displayName ?? recent.model}
                  meta={[
                    provider?.displayName ?? recent.providerId,
                    reasoning || null,
                    `使用 ${recent.useCount} 次`,
                    formatRelativeTime(recent.lastUsedAt),
                  ]}
                  control={
                    <div className="flex items-center gap-1">
                      <Button
                        variant={isStarred ? "secondary" : "outline"}
                        size="sm"
                        disabled={busyKey !== null}
                        onClick={() => toggleRecentFavorite(recent, isStarred)}
                        aria-label={
                          isStarred
                            ? `取消收藏 ${model?.displayName ?? recent.model}`
                            : `收藏 ${model?.displayName ?? recent.model}`
                        }
                      >
                        <Icon name="Star" className="size-3.5" />
                        {busyKey === favBusyKey
                          ? "…"
                          : isStarred
                            ? "已收藏"
                            : "收藏"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyKey !== null}
                        onClick={() => removeRecent(recent)}
                        aria-label={`删除 ${model?.displayName ?? recent.model} 的最近记录`}
                      >
                        删除
                      </Button>
                    </div>
                  }
                />
              );
            })}
          </SettingsListRows>
        )}
      </SettingsSection>
    </div>
  );
}
