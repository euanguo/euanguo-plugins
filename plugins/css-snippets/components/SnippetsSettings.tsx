import {
  experimental_SourceCode as SourceCode,
  experimental_copyToClipboard,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { SETTINGS_CARD_CLASS, SettingsWithControl } from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import {
  CONFIG_CHANNEL,
  MAX_SNIPPETS,
  MAX_SNIPPET_NAME_LENGTH,
  NEW_SNIPPET_TEMPLATE,
  SAVE_DEBOUNCE_MS,
} from "../lib/constants.ts";
import {
  applySnapshotToDom,
  parseCssInBrowser,
  writeCachedSnapshot,
} from "../lib/runtime-dom.ts";
import {
  checkCssBalance,
  makeSnippetId,
  moveSnippet,
  orderSnippets,
  totalCssLength,
  totalExternalCssLength,
} from "../lib/snippets.ts";
import type {
  CssSnippet,
  CssSnippetSourceDraft,
  CssSnippetsConfig,
  CssSnippetsSnapshot,
  CssSourceOverrides,
  ResolvedExternalSnippet,
} from "../lib/types.ts";
import type { cssSnippetsRpcContract } from "../server/contract.ts";
import { SourcesSection } from "./SourcesSection.tsx";

type SaveStatus = "loading" | "idle" | "saving" | "saved" | "error";

const EXAMPLE_SNIPPET = {
  name: "用户消息：全宽 + 主题色块",
  css: `/* 用户消息与 AI 同宽；滚动时用大面积主题色块一眼区分 */
[data-message-column]:not([data-message-column="assistant"]) > .group\\/message {
  margin-left: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  align-items: stretch !important;
}
[data-message-column]:not([data-message-column="assistant"]) > .group\\/message > div {
  width: 100% !important;
  max-width: 100% !important;
  align-items: stretch !important;
}
[data-message-column]:not([data-message-column="assistant"]) > .group\\/message > div > div:first-child {
  background: color-mix(in oklab, var(--primary) 12%, transparent) !important;
  border: none !important;
  box-shadow: none !important;
}
`,
};

function formatBytes(length: number): string {
  if (length < 1024) return `${length} B`;
  return `${(length / 1024).toFixed(1)} KB`;
}

function estimateCodeHeight(css: string): number {
  const lines = css.split(/\r?\n/).length;
  return Math.min(Math.max(lines * 21 + 24, 96), 288);
}

function toDraft(snippet: CssSnippet) {
  return {
    id: snippet.id,
    name: snippet.name.trim() || "未命名片段",
    css: snippet.css,
    enabled: snippet.enabled,
  };
}

export function SnippetsSettings() {
  const rpc = useRpc<typeof cssSnippetsRpcContract>();
  const [snapshot, setSnapshot] = useState<CssSnippetsSnapshot | null>(null);
  const [status, setStatus] = useState<SaveStatus>("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [pendingDelete, setPendingDelete] = useState<CssSnippet | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [exported, setExported] = useState(false);

  const latestRef = useRef<CssSnippetsSnapshot | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const adoptSnapshot = useCallback(
    (next: CssSnippetsSnapshot, options?: { dirty?: boolean }) => {
      latestRef.current = next;
      dirtyRef.current = options?.dirty ?? false;
      setSnapshot(next);
      writeCachedSnapshot(next);
      applySnapshotToDom(next);
    },
    [],
  );

  const mergeServerSources = useCallback(
    (nextServer: CssSnippetsSnapshot) => {
      const current = latestRef.current;
      if (dirtyRef.current && current) {
        adoptSnapshot(
          {
            config: {
              ...current.config,
              sources: nextServer.config.sources ?? [],
              sourceOverrides: nextServer.config.sourceOverrides ?? {},
            },
            sources: nextServer.sources,
            loadedAt: nextServer.loadedAt,
          },
          { dirty: true },
        );
        return;
      }
      adoptSnapshot(nextServer);
    },
    [adoptSnapshot],
  );

  const flush = useCallback(async () => {
    const next = latestRef.current;
    if (!next) return;
    setStatus("saving");
    try {
      const savedConfig = await rpc.call("saveConfig", {
        enabled: next.config.enabled,
        snippets: next.config.snippets.map(toDraft),
      });
      if (latestRef.current !== next) return;
      adoptSnapshot({
        ...next,
        config: {
          ...savedConfig,
          sources: savedConfig.sources ?? next.config.sources ?? [],
          sourceOverrides:
            savedConfig.sourceOverrides ?? next.config.sourceOverrides ?? {},
        },
      });
      setSaveError(null);
      setStatus("saved");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
      setStatus("error");
    }
  }, [adoptSnapshot, rpc]);

  const scheduleSave = useCallback(
    (immediate = false) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (immediate) {
        timerRef.current = null;
        void flush();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void flush();
      }, SAVE_DEBOUNCE_MS);
    },
    [flush],
  );

  const commitConfig = useCallback(
    (nextConfig: CssSnippetsConfig, options?: { immediate?: boolean }) => {
      const current = latestRef.current;
      if (!current) return;
      adoptSnapshot({ ...current, config: nextConfig }, { dirty: true });
      setSaveError(null);
      setStatus("saving");
      scheduleSave(options?.immediate ?? false);
    },
    [adoptSnapshot, scheduleSave],
  );

  const refreshFromServer = useCallback(() => {
    void rpc
      .call("getSnapshot", {})
      .then((next) => {
        adoptSnapshot(next);
        setStatus("idle");
      })
      .catch((error) => {
        setSaveError(error instanceof Error ? error.message : String(error));
        setStatus("error");
      });
  }, [adoptSnapshot, rpc]);

  useEffect(() => {
    refreshFromServer();
  }, [refreshFromServer]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (dirtyRef.current) void flush();
    };
  }, [flush]);

  useRealtime(CONFIG_CHANNEL, () => {
    if (dirtyRef.current) return;
    refreshFromServer();
  });

  const handleSaveSources = useCallback(
    (nextSources: CssSnippetSourceDraft[], nextOverrides: CssSourceOverrides) => {
      setSaveError(null);
      setStatus("saving");
      void rpc
        .call("saveSources", {
          sources: nextSources,
          sourceOverrides: nextOverrides,
        })
        .then((nextServer) => {
          mergeServerSources(nextServer);
          setStatus("saved");
        })
        .catch((error) => {
          setSaveError(error instanceof Error ? error.message : String(error));
          setStatus("error");
        });
    },
    [mergeServerSources, rpc],
  );

  const handleRefreshSources = useCallback(() => {
    setRefreshing(true);
    setSaveError(null);
    void rpc
      .call("refreshSources", {})
      .then((nextServer) => {
        mergeServerSources(nextServer);
        setStatus("saved");
      })
      .catch((error) => {
        setSaveError(error instanceof Error ? error.message : String(error));
        setStatus("error");
      })
      .finally(() => {
        setRefreshing(false);
      });
  }, [mergeServerSources, rpc]);

  const config = snapshot?.config ?? null;
  const snippets = useMemo(
    () => (config ? orderSnippets(config.snippets) : []),
    [config],
  );
  const resolvedSources = snapshot?.sources ?? [];
  const configuredSources = config?.sources ?? [];
  const sourceOverrides = config?.sourceOverrides ?? {};

  const localEnabledCount = snippets.filter((snippet) => snippet.enabled).length;
  const localActiveCount = config?.enabled ? localEnabledCount : 0;
  const externalActiveCount = config?.enabled
    ? resolvedSources.reduce(
        (sum, source) =>
          source.enabled
            ? sum + source.snippets.filter((item) => item.enabled && !item.error).length
            : sum,
        0,
      )
    : 0;
  const cssBytes = totalCssLength(snippets) + totalExternalCssLength(resolvedSources);

  const updateSnippet = useCallback(
    (id: string, patch: Partial<Pick<CssSnippet, "name" | "css" | "enabled">>) => {
      const current = latestRef.current?.config;
      if (!current) return;
      commitConfig({
        ...current,
        snippets: current.snippets.map((snippet) =>
          snippet.id === id ? { ...snippet, ...patch, updatedAt: Date.now() } : snippet,
        ),
      });
    },
    [commitConfig],
  );

  const addSnippet = useCallback(
    (preset?: { name: string; css: string }) => {
      const current = latestRef.current?.config;
      if (!current) return;
      if (current.snippets.length >= MAX_SNIPPETS) return;
      const now = Date.now();
      const snippet: CssSnippet = {
        id: makeSnippetId(),
        name: preset?.name ?? `片段 ${current.snippets.length + 1}`,
        css: preset?.css ?? NEW_SNIPPET_TEMPLATE,
        enabled: true,
        order: current.snippets.length,
        createdAt: now,
        updatedAt: now,
      };
      commitConfig({ ...current, snippets: [...orderSnippets(current.snippets), snippet] });
      setExpanded((previous) => [...previous, snippet.id]);
    },
    [commitConfig],
  );

  const handleCopyExternalToLocal = useCallback(
    (snippet: ResolvedExternalSnippet) => {
      addSnippet({ name: snippet.name, css: snippet.css });
    },
    [addSnippet],
  );

  const deleteSnippet = useCallback(
    (id: string) => {
      const current = latestRef.current?.config;
      if (!current) return;
      commitConfig(
        {
          ...current,
          snippets: orderSnippets(current.snippets)
            .filter((snippet) => snippet.id !== id)
            .map((snippet, index) => ({ ...snippet, order: index })),
        },
        { immediate: true },
      );
      setExpanded((previous) => previous.filter((entry) => entry !== id));
      setPendingDelete(null);
    },
    [commitConfig],
  );

  const move = useCallback(
    (id: string, delta: -1 | 1) => {
      const current = latestRef.current?.config;
      if (!current) return;
      commitConfig(
        { ...current, snippets: moveSnippet(current.snippets, id, delta) },
        { immediate: true },
      );
    },
    [commitConfig],
  );

  const toggleMaster = useCallback(
    (enabled: boolean) => {
      const current = latestRef.current?.config;
      if (!current) return;
      commitConfig({ ...current, enabled }, { immediate: true });
    },
    [commitConfig],
  );

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((previous) =>
      previous.includes(id)
        ? previous.filter((entry) => entry !== id)
        : [...previous, id],
    );
  }, []);

  const handleExport = useCallback(async () => {
    const current = latestRef.current?.config;
    if (!current) return;
    const payload = {
      version: 1,
      enabled: current.enabled,
      snippets: orderSnippets(current.snippets).map((snippet) => ({
        name: snippet.name,
        css: snippet.css,
        enabled: snippet.enabled,
      })),
    };
    const ok = await experimental_copyToClipboard({
      text: JSON.stringify(payload, null, 2),
    });
    if (!ok) return;
    setExported(true);
    setTimeout(() => setExported(false), 1800);
  }, []);

  const handleImport = useCallback(async () => {
    setImportError(null);
    try {
      const imported = await rpc.call("importConfig", { json: importText });
      const current = latestRef.current;
      adoptSnapshot({
        config: imported,
        sources: current?.sources ?? [],
        loadedAt: Date.now(),
      });
      setStatus("saved");
      setImportOpen(false);
      setImportText("");
      handleRefreshSources();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : String(error));
    }
  }, [adoptSnapshot, handleRefreshSources, importText, rpc]);

  if (!config) {
    return (
      <div className={SETTINGS_CARD_CLASS}>
        <p className="text-sm text-muted-foreground">正在读取片段…</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className={SETTINGS_CARD_CLASS}>
        <SettingsWithControl
          label="启用片段注入"
          description="总开关。关掉后所有外部源和本地片段都不生效，内容保留；打开后立即恢复。"
        >
          <Switch
            checked={config.enabled}
            onCheckedChange={toggleMaster}
            aria-label="启用片段注入"
          />
        </SettingsWithControl>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-2xs text-subtle-foreground">
          <span>
            外部 {configuredSources.length} 个源（{externalActiveCount} 个生效） · 本地 {snippets.length} 个（{localActiveCount} 个生效） · {formatBytes(cssBytes)}
          </span>
          <span className="ml-auto inline-flex items-center gap-1">
            {status === "saving" ? (
              <>
                <Icon name="Spinner" className="size-3 animate-spin" />
                保存中…
              </>
            ) : null}
            {status === "saved" ? (
              <>
                <Icon name="Check" className="size-3 text-emerald-500" />
                已保存
              </>
            ) : null}
            {status === "error" ? (
              <>
                <Icon name="AlertTriangle" className="size-3 text-destructive" />
                <span className="text-destructive">保存失败</span>
              </>
            ) : null}
          </span>
        </div>
        {saveError ? (
          <p className="mt-2 text-2xs text-destructive">{saveError}</p>
        ) : null}
      </section>

      <SourcesSection
        sources={configuredSources}
        resolvedSources={resolvedSources}
        sourceOverrides={sourceOverrides}
        refreshing={refreshing}
        onRefresh={handleRefreshSources}
        onSaveSources={handleSaveSources}
        onCopyToLocal={handleCopyExternalToLocal}
      />

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">本地片段</h3>
            <p className="mt-0.5 text-xs text-subtle-foreground/75">
              拼接在外部片段源之后，优先级更高；越靠下优先级越高。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Icon name="Code" className="mr-1.5 size-3.5" />
              导入
            </Button>
            <Button variant="outline" size="sm" onClick={handleExport}>
              <Icon name={exported ? "Check" : "Download"} className="mr-1.5 size-3.5" />
              {exported ? "已复制" : "导出"}
            </Button>
            <Button
              size="sm"
              onClick={() => addSnippet()}
              disabled={snippets.length >= MAX_SNIPPETS}
            >
              <Icon name="Plus" className="mr-1.5 size-3.5" />
              新建片段
            </Button>
          </div>
        </div>

        {snippets.length === 0 ? (
          <EmptyStatePanel>
            <p className="text-sm text-muted-foreground">还没有本地片段。</p>
            <p className="mt-1 text-xs text-subtle-foreground/75">
              一个片段就是一段 CSS，开关和顺序由你决定。
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => addSnippet(EXAMPLE_SNIPPET)}
            >
              <Icon name="Sparkles" className="mr-1.5 size-3.5" />
              插入示例：用户消息与 AI 同宽
            </Button>
          </EmptyStatePanel>
        ) : (
          <div className="space-y-2">
            {snippets.map((snippet, index) => (
              <SnippetCard
                key={snippet.id}
                snippet={snippet}
                index={index}
                isFirst={index === 0}
                isLast={index === snippets.length - 1}
                open={expanded.includes(snippet.id)}
                onToggleOpen={() => toggleExpanded(snippet.id)}
                onChange={(patch) => updateSnippet(snippet.id, patch)}
                onMove={(delta) => move(snippet.id, delta)}
                onDelete={() => setPendingDelete(snippet)}
              />
            ))}
          </div>
        )}
      </section>

      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        {pendingDelete ? (
          <ConfirmDeleteDialogContent
            title="删除片段"
            description={`「${pendingDelete.name}」会被永久删除，无法撤销。`}
            confirmLabel="删除"
            pending={false}
            onConfirm={() => deleteSnippet(pendingDelete.id)}
            onCancel={() => setPendingDelete(null)}
          />
        ) : null}
      </ConfirmDeleteDialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>导入本地片段</DialogTitle>
            <DialogDescription>
              粘贴导出的 JSON。导入会替换当前所有本地片段（已配置的外部片段源保留）。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            rows={10}
            spellCheck={false}
            className="font-mono text-xs"
            placeholder='{ "version": 1, "enabled": true, "snippets": [ … ] }'
          />
          {importError ? (
            <p className="text-xs text-destructive">{importError}</p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setImportOpen(false)}>
              取消
            </Button>
            <Button onClick={handleImport} disabled={importText.trim().length < 2}>
              导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface SnippetCardProps {
  snippet: CssSnippet;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onChange: (patch: Partial<Pick<CssSnippet, "name" | "css" | "enabled">>) => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
}

function SnippetCard({
  snippet,
  index,
  isFirst,
  isLast,
  open,
  onToggleOpen,
  onChange,
  onMove,
  onDelete,
}: SnippetCardProps) {
  const [preview, setPreview] = useState(false);
  const validation = useMemo(() => {
    const structural = checkCssBalance(snippet.css);
    if (!structural.ok) return structural;
    return parseCssInBrowser(snippet.css);
  }, [snippet.css]);

  return (
    <div className="rounded-md border border-border bg-card">
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon"
          className="size-6 shrink-0"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-label={open ? "收起" : "展开"}
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
        </Button>
        <span className="w-5 shrink-0 text-center text-2xs tabular-nums text-subtle-foreground">
          {index + 1}
        </span>
        <Input
          value={snippet.name}
          maxLength={MAX_SNIPPET_NAME_LENGTH}
          onChange={(event) => onChange({ name: event.target.value })}
          className="h-7 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-sm shadow-none hover:bg-state-hover focus-visible:bg-transparent"
          aria-label="片段名称"
        />
        {!snippet.enabled ? (
          <Badge variant="outline" className="shrink-0 text-2xs">
            已停用
          </Badge>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          className="size-6 shrink-0"
          onClick={() => onMove(-1)}
          disabled={isFirst}
          aria-label="上移"
        >
          <Icon name="ArrowUp" className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-6 shrink-0"
          onClick={() => onMove(1)}
          disabled={isLast}
          aria-label="下移"
        >
          <Icon name="ArrowDown" className="size-3.5" />
        </Button>
        <Switch
          checked={snippet.enabled}
          onCheckedChange={(checked) => onChange({ enabled: checked })}
          aria-label="启用这个片段"
        />
        <Button
          variant="ghost"
          size="icon"
          className="size-6 shrink-0 text-subtle-foreground hover:text-destructive"
          onClick={onDelete}
          aria-label="删除"
        >
          <Icon name="Trash2" className="size-3.5" />
        </Button>
      </div>

      {open ? (
        <div className="space-y-1.5 border-t border-border px-2.5 py-2">
          <div className="flex items-center justify-end gap-1">
            <Button
              variant={preview ? "ghost" : "secondary"}
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={() => setPreview(false)}
            >
              <Icon name="Edit" className="mr-1 size-3" />
              编辑
            </Button>
            <Button
              variant={preview ? "secondary" : "ghost"}
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={() => setPreview(true)}
            >
              <Icon name="Code" className="mr-1 size-3" />
              高亮预览
            </Button>
          </div>
          {preview ? (
            snippet.css.trim().length > 0 ? (
              <div
                className="flex flex-col overflow-hidden rounded-md border border-border"
                style={{ height: estimateCodeHeight(snippet.css) }}
              >
                <SourceCode
                  content={snippet.css}
                  path={`${snippet.id}.css`}
                  overflow="scroll"
                />
              </div>
            ) : (
              <p className="rounded-md border border-border bg-surface-recessed px-2.5 py-3 text-xs text-subtle-foreground">
                暂无 CSS 内容，切回「编辑」输入后再预览。
              </p>
            )
          ) : (
            <Textarea
              value={snippet.css}
              onChange={(event) => onChange({ css: event.target.value })}
              rows={Math.min(Math.max(snippet.css.split("\n").length + 1, 6), 24)}
              spellCheck={false}
              className="font-mono text-xs leading-relaxed"
              placeholder=".selector { property: value; }"
              aria-label="片段 CSS"
            />
          )}
          <div className="flex items-center justify-between gap-2 text-2xs">
            <span className={validation.ok ? "text-subtle-foreground" : "text-destructive"}>
              {validation.ok ? "结构检查通过" : validation.message}
            </span>
            <span className="tabular-nums text-subtle-foreground">
              {formatBytes(snippet.css.length)}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
