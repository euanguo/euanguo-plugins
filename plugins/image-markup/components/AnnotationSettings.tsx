import {
  experimental_showErrorToast,
  useBbContext,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  SETTINGS_INLINE_SELECT_CLASS,
  SettingsListItem,
  SettingsListMessage,
  SettingsListRows,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { STATE_CHANNEL } from "../lib/constants.ts";
import type { imageMarkupRpcContract } from "../lib/rpc-contract.ts";
import type {
  ImageAnnotationAsset,
  ImageMarkupSettings,
} from "../lib/types.ts";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return String(error);
}

function assetRowKey(asset: ImageAnnotationAsset): string {
  return `${asset.projectId}/${asset.scopeKey || asset.assetKey}`;
}

function formatUpdatedAt(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "刚刚更新";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前更新`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前更新`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前更新`;
  return new Date(timestamp).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function assetNotePreview(asset: ImageAnnotationAsset): string | null {
  for (const item of asset.items) {
    const text = item.text?.replace(/\s+/gu, " ").trim();
    if (text) return text.length > 120 ? `${text.slice(0, 119)}…` : text;
  }
  const overallNote = asset.editorStateJson.__imageMarkupNote;
  if (typeof overallNote === "string") {
    const text = overallNote.replace(/\s+/gu, " ").trim();
    if (text) return text.length > 120 ? `${text.slice(0, 119)}…` : text;
  }
  return null;
}

export function AnnotationSettings() {
  const rpc = useRpc<typeof imageMarkupRpcContract>();
  const { projectId } = useBbContext();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const mountedRef = useRef(true);

  const [settings, setSettings] = useState<ImageMarkupSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const settingsRequestSeq = useRef(0);
  const [threshold, setThreshold] = useState(5);
  const [pendingSettings, setPendingSettings] = useState(false);

  const [assets, setAssets] = useState<ImageAnnotationAsset[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [assetsLoading, setAssetsLoading] = useState(true);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef(search);
  searchRef.current = search;
  const assetRequestSeq = useRef(0);

  const [deleteTarget, setDeleteTarget] =
    useState<ImageAnnotationAsset | null>(null);
  const [deleteBusyKey, setDeleteBusyKey] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    const sequence = ++settingsRequestSeq.current;
    try {
      const next = await rpcRef.current.call("getSettings", {});
      if (!mountedRef.current || sequence !== settingsRequestSeq.current) {
        return;
      }
      setSettings(next);
      setThreshold(next.dHashThreshold);
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || sequence !== settingsRequestSeq.current) {
        return;
      }
      setLoadError(toErrorMessage(error));
    }
  }, []);

  const loadAssets = useCallback(async (query: string) => {
    const sequence = ++assetRequestSeq.current;
    setAssetsLoading(true);
    try {
      const pid = projectIdRef.current;
      const input: {
        projectId?: string;
        query?: string;
        limit: number;
      } = { limit: 200 };
      if (pid) input.projectId = pid;
      const trimmedQuery = query.trim();
      if (trimmedQuery) input.query = trimmedQuery;
      const result = await rpcRef.current.call("listAssets", input);
      if (!mountedRef.current || sequence !== assetRequestSeq.current) return;
      setAssets(result.assets);
      setTotalCount(result.totalCount);
      setAssetsError(null);
    } catch (error) {
      if (!mountedRef.current || sequence !== assetRequestSeq.current) return;
      setAssetsError(toErrorMessage(error));
    } finally {
      if (mountedRef.current && sequence === assetRequestSeq.current) {
        setAssetsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAssets(search);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [loadAssets, projectId, search]);

  useRealtime(STATE_CHANNEL, () => {
    void loadSettings();
    void loadAssets(searchRef.current);
  });

  const updateSettings = useCallback(
    async (
      patch: Partial<
        Pick<
          ImageMarkupSettings,
          | "defaultOutputMode"
          | "crossThreadPolicy"
          | "dHashThreshold"
          | "retainUnsentDrafts"
          | "includeTextQuote"
        >
      >,
    ) => {
      setPendingSettings(true);
      setSettings((previous) =>
        previous ? { ...previous, ...patch } : previous,
      );
      if (patch.dHashThreshold !== undefined) {
        setThreshold(patch.dHashThreshold);
      }
      try {
        const next = await rpcRef.current.call("updateSettings", patch);
        if (!mountedRef.current) return;
        setSettings(next);
        setThreshold(next.dHashThreshold);
        setLoadError(null);
      } catch (error) {
        if (!mountedRef.current) return;
        experimental_showErrorToast({
          error,
          fallbackMessage: "保存图片标注设置失败",
        });
        void loadSettings();
      } finally {
        if (mountedRef.current) setPendingSettings(false);
      }
    },
    [loadSettings],
  );

  const handleDelete = useCallback(async () => {
    if (!deleteTarget) return;
    const key = assetRowKey(deleteTarget);
    setDeleteBusyKey(key);
    try {
      await rpcRef.current.call("deleteAsset", {
        projectId: deleteTarget.projectId,
        assetKey: deleteTarget.assetKey,
        scopeKey: deleteTarget.scopeKey,
      });
      setDeleteTarget(null);
      await loadAssets(searchRef.current);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "删除历史批注失败",
      });
    } finally {
      setDeleteBusyKey(null);
    }
  }, [deleteTarget, loadAssets]);

  const handleClearAll = useCallback(async () => {
    setClearing(true);
    try {
      const pid = projectIdRef.current;
      if (pid) {
        await rpcRef.current.call("clearProjectAssets", { projectId: pid });
      } else {
        await rpcRef.current.call("clearAllAssets", { confirmAll: true });
      }
      setClearOpen(false);
      await loadAssets(searchRef.current);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "清空历史批注失败",
      });
    } finally {
      setClearing(false);
    }
  }, [loadAssets]);

  if (!settings) {
    return (
      <SettingsSection
        title="图片标注"
        description="配置图片标注的输出、复用与草稿行为。"
      >
        <SettingsListMessage tone={loadError ? "error" : "muted"}>
          {loadError
            ? `加载图片标注设置失败：${loadError}`
            : "正在加载图片标注设置…"}
        </SettingsListMessage>
        {loadError ? (
          <div className="pt-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadSettings()}
            >
              <Icon name="RotateCcw" aria-hidden />
              重试
            </Button>
          </div>
        ) : null}
      </SettingsSection>
    );
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <div className="flex flex-wrap items-center gap-2">
          <SettingsListMessage tone="error">
            刷新图片标注设置失败：{loadError}
          </SettingsListMessage>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadSettings()}
          >
            <Icon name="RotateCcw" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      <SettingsSection
        title="导出与草稿"
        description="控制默认输出方式，以及切换图片时是否自动保留尚未发送的批注草稿。"
        banner={
          settings.degraded ? (
            <SettingsListMessage>
              当前使用了降级默认设置，自动配额管理已暂停；修改并保存任意设置后可恢复。
            </SettingsListMessage>
          ) : undefined
        }
      >
        <SettingsRowList>
          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="默认输出模式"
              description="合成图兼容所有多模态模型；双图模式同时保留原图与透明标注层。"
            >
              <Select
                value={settings.defaultOutputMode}
                disabled={pendingSettings}
                onValueChange={(value) => {
                  if (value === "composited" || value === "layered") {
                    void updateSettings({ defaultOutputMode: value });
                  }
                }}
              >
                <SelectTrigger
                  className={SETTINGS_INLINE_SELECT_CLASS}
                  aria-label="默认输出模式"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="composited">合成 PNG</SelectItem>
                  <SelectItem value="layered">
                    原图 + 透明标注层
                  </SelectItem>
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="自动保留未发送草稿"
              description="按图片资产键实时保存未发送草稿，切换图片或重新打开后可继续编辑；最多保留 30 条。"
            >
              <Switch
                checked={settings.retainUnsentDrafts}
                disabled={pendingSettings}
                onCheckedChange={(checked) => {
                  void updateSettings({ retainUnsentDrafts: checked });
                }}
                aria-label="自动保留未发送草稿"
              />
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="附带文本批注摘要"
              description="关闭时仅添加批注图片（若填写了整体备注仍会保留）；开启后同时在输入框附带文件名与标注坐标/列表摘要。"
            >
              <Switch
                checked={settings.includeTextQuote}
                disabled={pendingSettings}
                onCheckedChange={(checked) => {
                  void updateSettings({ includeTextQuote: checked });
                }}
                aria-label="附带文本批注摘要"
              />
            </SettingsWithControl>
          </div>
        </SettingsRowList>
      </SettingsSection>

      <SettingsSection
        title="匹配与复用"
        description="控制同一张图片在其他对话中出现时的处理方式，以及感知哈希相似图的匹配范围。"
      >
        <SettingsRowList>
          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="跨线程同图复用策略"
              description="内容哈希完全一致但来自其他对话时，决定是询问、共享项目级批注，还是严格按线程隔离。"
            >
              <Select
                value={settings.crossThreadPolicy}
                disabled={pendingSettings}
                onValueChange={(value) => {
                  if (
                    value === "prompt" ||
                    value === "share-project" ||
                    value === "isolate-thread"
                  ) {
                    void updateSettings({ crossThreadPolicy: value });
                  }
                }}
              >
                <SelectTrigger
                  className={SETTINGS_INLINE_SELECT_CLASS}
                  aria-label="跨线程同图复用策略"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="prompt">询问是否复用</SelectItem>
                  <SelectItem value="share-project">
                    共享项目级批注
                  </SelectItem>
                  <SelectItem value="isolate-thread">
                    严格按线程隔离
                  </SelectItem>
                </SelectContent>
              </Select>
            </SettingsWithControl>
          </div>

          <div className="py-2.5 first:pt-0 last:pb-0">
            <SettingsWithControl
              label="相似图匹配阈值"
              description="dHash 汉明距离阈值（0–16）；0 表示仅接受精确内容哈希匹配。"
            >
              <div className="flex w-52 items-center gap-3">
                <Slider
                  min={0}
                  max={16}
                  step={1}
                  value={[threshold]}
                  disabled={pendingSettings}
                  onValueChange={(values) => {
                    const next = values[0];
                    if (typeof next === "number") setThreshold(next);
                  }}
                  onValueCommit={(values) => {
                    const next = values[0];
                    if (typeof next === "number") {
                      void updateSettings({ dHashThreshold: next });
                    }
                  }}
                  aria-label="相似图匹配阈值"
                />
                <Badge variant="outline">
                  {threshold === 0 ? "仅精确" : `${threshold}/64`}
                </Badge>
              </div>
            </SettingsWithControl>
          </div>
        </SettingsRowList>
      </SettingsSection>

      <SettingsSection
        title="历史已保存批注"
        description={
          projectId
            ? "当前项目已保存的图片批注，可按文件名、曾用名和备注搜索。"
            : "当前没有项目上下文，展示所有项目的已保存批注。"
        }
        action={
          <Button
            variant="ghost"
            size="sm"
            disabled={clearing || assetsLoading}
            onClick={() => setClearOpen(true)}
          >
            <Icon name="Trash2" aria-hidden />
            {projectId ? "清空当前项目" : "清空全部项目"}
          </Button>
        }
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Icon
              name="Search"
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索文件名、别名或备注"
              aria-label="搜索历史批注"
            />
          </div>

          {assetsError ? (
            <SettingsListMessage tone="error">
              加载历史批注失败：{assetsError}
            </SettingsListMessage>
          ) : null}

          {assetsLoading && assets.length === 0 ? (
            <SettingsListMessage>正在加载历史批注…</SettingsListMessage>
          ) : assets.length === 0 ? (
            <div className="py-2">
              <EmptyState
                icon="FileText"
                message={
                  search.trim()
                    ? "没有匹配的已保存批注。"
                    : "还没有保存的图片批注。"
                }
              />
            </div>
          ) : (
            <ScrollArea
              viewportProps={{ className: "max-h-[420px] pr-2" }}
            >
              <SettingsListRows label="历史已保存批注">
                {assets.map((asset) => {
                  const key = assetRowKey(asset);
                  const aliasCount = new Set(
                    asset.aliases.filter(Boolean),
                  ).size;
                  const notePreview = assetNotePreview(asset);
                  return (
                    <SettingsListItem
                      key={key}
                      leading={
                        <Icon
                          name="FileText"
                          className="size-4 text-muted-foreground"
                          aria-hidden
                        />
                      }
                      title={asset.fileName ?? "未命名图片"}
                      badge={
                        asset.isWeakBinding ||
                        asset.scopeKey?.startsWith("thr:") ? (
                          <span className="inline-flex items-center gap-1">
                            {asset.isWeakBinding ? (
                              <Badge variant="outline">URL 弱绑定</Badge>
                            ) : null}
                            {asset.scopeKey?.startsWith("thr:") ? (
                              <Badge variant="outline">线程隔离</Badge>
                            ) : null}
                          </span>
                        ) : undefined
                      }
                      meta={[
                        `别名 ${aliasCount} 个`,
                        `${asset.items.length} 条批注`,
                        formatUpdatedAt(asset.updatedAt),
                      ]}
                      description={
                        notePreview ? `备注：${notePreview}` : undefined
                      }
                      control={
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={
                            deleteBusyKey === key || clearing
                          }
                          aria-label={`删除 ${
                            asset.fileName ?? "未命名图片"
                          } 的批注`}
                          onClick={() => setDeleteTarget(asset)}
                        >
                          <Icon name="Trash2" aria-hidden />
                          删除
                        </Button>
                      }
                    />
                  );
                })}
              </SettingsListRows>
            </ScrollArea>
          )}

          {totalCount > assets.length ? (
            <p className="text-xs text-muted-foreground">
              仅显示前 {assets.length} 条，共 {totalCount} 条；可输入关键词缩小范围。
            </p>
          ) : null}
        </div>
      </SettingsSection>

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (
            !open &&
            (!deleteTarget ||
              deleteBusyKey !== assetRowKey(deleteTarget))
          ) {
            setDeleteTarget(null);
          }
        }}
      >
        {deleteTarget ? (
          <ConfirmDeleteDialogContent
            title="删除历史批注"
            description={`将删除「${
              deleteTarget.fileName ?? "未命名图片"
            }」的已保存批注，无法撤销。`}
            confirmLabel="删除批注"
            pending={deleteBusyKey === assetRowKey(deleteTarget)}
            onConfirm={() => void handleDelete()}
            onCancel={() => setDeleteTarget(null)}
          />
        ) : null}
      </ConfirmDeleteDialog>

      <ConfirmDeleteDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!open && !clearing) setClearOpen(false);
        }}
      >
        {clearOpen ? (
          <ConfirmDeleteDialogContent
            title={
              projectId ? "清空当前项目历史批注" : "清空全部项目历史批注"
            }
            description={
              projectId
                ? "将清空当前项目的全部已保存图片批注，无法撤销。"
                : "将清空所有项目的已保存图片批注，无法撤销。"
            }
            confirmLabel={projectId ? "清空当前项目" : "清空全部项目"}
            pending={clearing}
            onConfirm={() => void handleClearAll()}
            onCancel={() => setClearOpen(false)}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}
