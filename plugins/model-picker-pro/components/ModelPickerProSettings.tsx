import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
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
  PINNED_RECENT_CHOICES,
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

type ConfirmAction = "reset" | "clearFavorites" | "clearRecent" | null;

export function ModelPickerProSettings() {
  const rpc = useRpc<typeof modelPickerProRpcContract>();
  const [state, setState] = useState<PickerProState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  // Sequence and mount guards prevent stale or post-unmount updates.
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const load = useCallback(
    (refreshModels = false) => {
      const seq = ++requestSeqRef.current;
      if (refreshModels) setRefreshing(true);
      void rpc
        .call("getState", refreshModels ? { refreshModels: true } : {})
        .then((next) => {
          if (!mountedRef.current || seq !== requestSeqRef.current) return;
          setState(next);
          setError(null);
          if (refreshModels) announcePickerProStateChanged(next);
        })
        .catch((cause: unknown) => {
          if (!mountedRef.current || seq !== requestSeqRef.current) return;
          setError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => {
          if (mountedRef.current && seq === requestSeqRef.current) {
            setRefreshing(false);
          }
        });
    },
    [rpc],
  );

  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [load]);

  useRealtime(STATE_CHANNEL, () => {
    load();
  });

  const applyMutation = useCallback(
    async (key: string, action: () => Promise<PickerProState>): Promise<boolean> => {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      setError(null);
      try {
        const next = await action();
        requestSeqRef.current += 1;
        if (!mountedRef.current) return true;
        setState(next);
        announcePickerProStateChanged(next);
        return true;
      } catch (cause: unknown) {
        if (mountedRef.current) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
        return false;
      } finally {
        if (mountedRef.current) {
          setBusyKeys((prev) => {
            if (!prev.has(key)) return prev;
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }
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

  const openConfirm = useCallback((action: Exclude<ConfirmAction, null>) => {
    setError(null);
    setConfirmAction(action);
  }, []);

  const handleConfirm = useCallback(async () => {
    if (!confirmAction) return;
    let ok = false;
    if (confirmAction === "reset") {
      ok = await applyMutation("reset", () => rpc.call("resetAll", {}));
    } else if (confirmAction === "clearFavorites") {
      ok = await applyMutation("clearFav", () => rpc.call("clearFavorites", {}));
    } else if (confirmAction === "clearRecent") {
      ok = await applyMutation("clearRecent", () => rpc.call("clearRecent", {}));
    }
    if (ok && mountedRef.current) setConfirmAction(null);
  }, [applyMutation, confirmAction, rpc]);

  const favoriteKeys = useMemo(
    () => new Set((state?.favorites ?? []).map(modelComboKey)),
    [state?.favorites],
  );

  if (state === null) {
    return (
      <div className={SETTINGS_CARD_CLASS}>
        {error ? (
          <div className="flex flex-col items-start gap-3">
            <SettingsListMessage tone="error">{error}</SettingsListMessage>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => load(true)}
            >
              {refreshing ? "刷新中…" : "重试"}
            </Button>
          </div>
        ) : (
          <SettingsListMessage>正在加载模型选择器设置…</SettingsListMessage>
        )}
      </div>
    );
  }

  const { config, favorites, recentModels, providers } = state;
  const configBusy = busyKeys.has("config");
  const resetBusy = busyKeys.has("reset");
  const clearFavBusy = busyKeys.has("clearFav");
  const clearRecentBusy = busyKeys.has("clearRecent");

  const confirmMeta =
    confirmAction === "reset"
      ? {
          title: "恢复默认设置",
          description:
            "所有功能开关将恢复默认，已收藏的模型和最近使用记录也会被清空，无法撤销。",
          confirmLabel: "恢复默认",
          pending: resetBusy,
        }
      : confirmAction === "clearFavorites"
        ? {
            title: "清空已收藏模型",
            description: `共 ${favorites.length} 个已收藏模型将被移除，无法撤销。`,
            confirmLabel: "清空收藏",
            pending: clearFavBusy,
          }
        : confirmAction === "clearRecent"
          ? {
              title: "清空最近使用记录",
              description: `共 ${recentModels.length} 条使用记录将被清空，无法撤销。`,
              confirmLabel: "清空记录",
              pending: clearRecentBusy,
            }
          : null;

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
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => load(true)}
            >
              {refreshing ? "刷新中…" : "刷新目录"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={resetBusy}
              onClick={() => openConfirm("reset")}
            >
              恢复默认
            </Button>
          </div>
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
                disabled={configBusy}
                onCheckedChange={(enabled) => updateConfig({ enabled })}
                aria-label="启用 Model Picker Pro"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="收藏模型（星标 & Favorites）"
              description="在桌面端与移动端模型选择器每一行显示星标，并保存 Provider + 模型 + 推理等级。"
            >
              <Switch
                checked={config.favoritesEnabled}
                disabled={!config.enabled || configBusy}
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
              description="仅在可见线程实际发送消息后记录（浏览旧线程不会污染排序），并在每次重新打开选择器时生效。"
            >
              <Switch
                checked={config.recentFirstEnabled}
                disabled={!config.enabled || configBusy}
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
                  configBusy
                }
                onCheckedChange={(autoOpenTab) => updateConfig({ autoOpenTab })}
                aria-label="未选模型时自动打开专属页"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="原生列表最多置顶数量"
              description="控制每个 Provider 原生列表顶部最多置顶多少个最近使用模型；超出部分仅在专属页展示。"
            >
              <Select
                value={String(config.maxPinnedRecent)}
                disabled={
                  !config.enabled ||
                  !config.recentFirstEnabled ||
                  configBusy
                }
                onValueChange={(value) => {
                  const parsed = Number.parseInt(value, 10);
                  if (Number.isFinite(parsed)) {
                    updateConfig({ maxPinnedRecent: parsed });
                  }
                }}
              >
                <SelectTrigger
                  className={SETTINGS_INLINE_SELECT_CLASS}
                  aria-label="原生列表最多置顶数量"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {PINNED_RECENT_CHOICES.map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {count} 个
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
                  configBusy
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
        description="点击模型选择器行末的星标即可收藏；按收藏先后稳定排列，不随切换模型跳动。"
        action={
          favorites.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={clearFavBusy}
              onClick={() => openConfirm("clearFavorites")}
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
              const rowBusy = busyKeys.has(key) || clearFavBusy || resetBusy;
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
                      disabled={rowBusy}
                      onClick={() => removeFavorite(fav)}
                      aria-label={`移除 ${model?.displayName ?? fav.model}`}
                    >
                      {busyKeys.has(key) ? "移除中…" : "移除"}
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
              disabled={clearRecentBusy}
              onClick={() => openConfirm("clearRecent")}
            >
              清空记录
            </Button>
          ) : null
        }
      >
        {recentModels.length === 0 ? (
          <EmptyStatePanel className="border-0 py-3">
            暂无最近使用记录。在可见线程中发送消息后会自动记录。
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
              const favBusy =
                busyKeys.has(favBusyKey) || clearFavBusy || resetBusy;
              const rmBusy =
                busyKeys.has(rmBusyKey) || clearRecentBusy || resetBusy;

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
                        disabled={favBusy}
                        onClick={() => toggleRecentFavorite(recent, isStarred)}
                        aria-label={
                          isStarred
                            ? `取消收藏 ${model?.displayName ?? recent.model}`
                            : `收藏 ${model?.displayName ?? recent.model}`
                        }
                      >
                        <Icon name="Star" className="size-3.5" />
                        {busyKeys.has(favBusyKey)
                          ? "…"
                          : isStarred
                            ? "已收藏"
                            : "收藏"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={rmBusy}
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

      <ConfirmDeleteDialog
        open={confirmMeta !== null}
        onOpenChange={(open) => {
          if (!open && !confirmMeta?.pending) {
            setConfirmAction(null);
          }
        }}
      >
        {confirmMeta ? (
          <ConfirmDeleteDialogContent
            title={confirmMeta.title}
            description={
              <>
                <span>{confirmMeta.description}</span>
                {error ? (
                  <span className="mt-2 block text-destructive">{error}</span>
                ) : null}
              </>
            }
            confirmLabel={confirmMeta.confirmLabel}
            pending={confirmMeta.pending}
            onConfirm={() => void handleConfirm()}
            onCancel={() => setConfirmAction(null)}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}
