import { useMemo, useState } from "react";
import { experimental_SourceCode as SourceCode } from "@get-bb/plugin-sdk/app";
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
import { Switch } from "@bb-ui/switch";
import {
  MAX_SOURCES,
  MAX_SOURCE_LABEL_LENGTH,
  MAX_SOURCE_PATH_LENGTH,
} from "../lib/constants.ts";
import {
  isRemoteSourcePath,
  makeSourceId,
  moveSource,
  orderSources,
} from "../lib/snippets.ts";
import type {
  CssSnippetSource,
  CssSnippetSourceDraft,
  CssSourceOverrides,
  ResolvedCssSource,
  ResolvedExternalSnippet,
} from "../lib/types.ts";

interface SourcesSectionProps {
  sources: readonly CssSnippetSource[];
  resolvedSources: readonly ResolvedCssSource[];
  sourceOverrides: CssSourceOverrides;
  refreshing: boolean;
  onRefresh: () => void;
  onSaveSources: (
    nextSources: CssSnippetSourceDraft[],
    nextOverrides: CssSourceOverrides,
  ) => void;
  onCopyToLocal: (snippet: ResolvedExternalSnippet) => void;
}

interface SourceFormState {
  id: string | null;
  path: string;
  label: string;
  watch: boolean;
}

function formatBytes(length: number): string {
  if (length < 1024) return `${length} B`;
  return `${(length / 1024).toFixed(1)} KB`;
}

function estimateCodeHeight(css: string): number {
  const lines = css.split(/\r?\n/).length;
  return Math.min(Math.max(lines * 21 + 24, 96), 288);
}

function toSourceDraft(source: CssSnippetSource): CssSnippetSourceDraft {
  return {
    id: source.id,
    path: source.path,
    label: source.label,
    enabled: source.enabled,
    watch: source.watch,
  };
}

function formatFetchTime(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fileBaseName(filePath: string): string {
  const cleaned = filePath.replace(/\/+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export function SourcesSection({
  sources,
  resolvedSources,
  sourceOverrides,
  refreshing,
  onRefresh,
  onSaveSources,
  onCopyToLocal,
}: SourcesSectionProps) {
  const [expandedSources, setExpandedSources] = useState<string[]>([]);
  const [expandedSnippets, setExpandedSnippets] = useState<string[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<SourceFormState>({
    id: null,
    path: "",
    label: "",
    watch: true,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CssSnippetSource | null>(null);

  const orderedSources = useMemo(() => orderSources(sources), [sources]);
  const resolvedById = useMemo(
    () => new Map(resolvedSources.map((item) => [item.id, item])),
    [resolvedSources],
  );

  const openAdd = () => {
    setForm({ id: null, path: "", label: "", watch: true });
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (source: CssSnippetSource) => {
    setForm({
      id: source.id,
      path: source.path,
      label: source.label,
      watch: source.watch,
    });
    setFormError(null);
    setFormOpen(true);
  };

  const submitForm = () => {
    const trimmedPath = form.path.trim();
    if (!trimmedPath) {
      setFormError("请输入 HTTPS 链接（GitHub 或 JSON 直链）或服务端本机路径");
      return;
    }
    const drafts = orderedSources.map(toSourceDraft);
    if (form.id) {
      const next = drafts.map((draft) =>
        draft.id === form.id
          ? {
              ...draft,
              path: trimmedPath,
              label: form.label.trim(),
              watch: form.watch,
            }
          : draft,
      );
      onSaveSources(next, sourceOverrides);
    } else {
      const newId = makeSourceId();
      drafts.push({
        id: newId,
        path: trimmedPath,
        label: form.label.trim(),
        enabled: true,
        watch: form.watch,
      });
      onSaveSources(drafts, sourceOverrides);
      setExpandedSources((prev) => [...prev, newId]);
    }
    setFormOpen(false);
  };

  const toggleSourceEnabled = (id: string, enabled: boolean) => {
    onSaveSources(
      orderedSources.map((source) =>
        source.id === id ? { ...toSourceDraft(source), enabled } : toSourceDraft(source),
      ),
      sourceOverrides,
    );
  };

  const toggleSourceWatch = (id: string, watch: boolean) => {
    onSaveSources(
      orderedSources.map((source) =>
        source.id === id ? { ...toSourceDraft(source), watch } : toSourceDraft(source),
      ),
      sourceOverrides,
    );
  };

  const move = (id: string, delta: -1 | 1) => {
    const next = moveSource(orderedSources, id, delta);
    onSaveSources(next.map(toSourceDraft), sourceOverrides);
  };

  const deleteSource = (id: string) => {
    const nextSources = orderedSources
      .filter((source) => source.id !== id)
      .map(toSourceDraft);
    const nextOverrides: CssSourceOverrides = {};
    for (const [key, value] of Object.entries(sourceOverrides)) {
      if (!key.startsWith(`${id}::`)) nextOverrides[key] = value;
    }
    onSaveSources(nextSources, nextOverrides);
    setExpandedSources((prev) => prev.filter((item) => item !== id));
    setPendingDelete(null);
  };

  const toggleSnippetOverride = (snippet: ResolvedExternalSnippet, enabled: boolean) => {
    const nextOverrides: CssSourceOverrides = { ...sourceOverrides };
    // Clear override when returning to the manifest default to keep storage minimal.
    if (enabled === snippet.defaultEnabled) {
      delete nextOverrides[snippet.key];
    } else {
      nextOverrides[snippet.key] = enabled;
    }
    onSaveSources(orderedSources.map(toSourceDraft), nextOverrides);
  };

  const toggleExpandSource = (id: string) => {
    setExpandedSources((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleExpandSnippet = (key: string) => {
    setExpandedSnippets((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  };

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">外部片段源</h3>
          <p className="mt-0.5 text-xs text-subtle-foreground/75">
            支持 GitHub 仓库目录/文件链接（tree/ 或 blob/）、任意 HTTPS JSON 直链（含相对 .css），以及 BB 服务端本机路径；开关覆盖仅存本地。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {orderedSources.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onRefresh}
              disabled={refreshing}
            >
              <Icon
                name={refreshing ? "Spinner" : "FolderSync"}
                className={refreshing ? "mr-1.5 size-3.5 animate-spin" : "mr-1.5 size-3.5"}
              />
              刷新
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={openAdd}
            disabled={orderedSources.length >= MAX_SOURCES}
          >
            <Icon name="FolderPlus" className="mr-1.5 size-3.5" />
            添加路径
          </Button>
        </div>
      </div>

      {orderedSources.length === 0 ? (
        <EmptyStatePanel>
          <p className="text-sm text-muted-foreground">还没有外部片段源。</p>
          <p className="mt-1 text-xs text-subtle-foreground/75">
            填入 GitHub / HTTPS 链接或本机目录路径，自动识别清单 JSON 与同目录 .css 文件。
          </p>
        </EmptyStatePanel>
      ) : (
        <div className="space-y-2">
          {orderedSources.map((source, index) => {
            const resolved = resolvedById.get(source.id);
            const open = expandedSources.includes(source.id);
            const activeSnippets = resolved
              ? resolved.snippets.filter((item) => item.enabled && !item.error).length
              : 0;
            const totalSnippets = resolved?.snippets.length ?? 0;
            const displayName = resolved?.label || source.label || fileBaseName(source.path);

            return (
              <div key={source.id} className="rounded-md border border-border bg-card">
                <div className="flex items-center gap-1.5 px-2 py-1.5">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0"
                    onClick={() => toggleExpandSource(source.id)}
                    aria-expanded={open}
                    aria-label={open ? "收起" : "展开"}
                  >
                    <Icon
                      name={open ? "ChevronDown" : "ChevronRight"}
                      className="size-3.5"
                    />
                  </Button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">
                        {displayName}
                      </span>
                      {resolved?.error ? (
                        <Badge variant="destructive" className="shrink-0 text-2xs">
                          加载失败
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="shrink-0 text-2xs tabular-nums">
                          {activeSnippets}/{totalSnippets} 生效
                        </Badge>
                      )}
                      {!source.enabled ? (
                        <Badge variant="outline" className="shrink-0 text-2xs">
                          已停用
                        </Badge>
                      ) : null}
                      {resolved?.kind === "url" ? (
                        <Badge variant="secondary" className="shrink-0 text-2xs">
                          HTTPS
                        </Badge>
                      ) : resolved?.kind === "directory" ? (
                        <Badge variant="secondary" className="shrink-0 text-2xs">
                          目录
                        </Badge>
                      ) : resolved?.kind === "file" ? (
                        <Badge variant="secondary" className="shrink-0 text-2xs">
                          JSON
                        </Badge>
                      ) : null}
                      {resolved?.fromCache ? (
                        <Badge variant="outline" className="shrink-0 text-2xs">
                          缓存
                        </Badge>
                      ) : null}
                    </div>
                    <p className="truncate font-mono text-2xs text-subtle-foreground">
                      {source.path}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0"
                    onClick={() => move(source.id, -1)}
                    disabled={index === 0}
                    aria-label="上移"
                  >
                    <Icon name="ArrowUp" className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0"
                    onClick={() => move(source.id, 1)}
                    disabled={index === orderedSources.length - 1}
                    aria-label="下移"
                  >
                    <Icon name="ArrowDown" className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0"
                    onClick={() => openEdit(source)}
                    aria-label="编辑源"
                  >
                    <Icon name="Edit" className="size-3.5" />
                  </Button>
                  <Switch
                    checked={source.enabled}
                    onCheckedChange={(checked) => toggleSourceEnabled(source.id, checked)}
                    aria-label="启用这个外部源"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0 text-subtle-foreground hover:text-destructive"
                    onClick={() => setPendingDelete(source)}
                    aria-label="删除外部源"
                  >
                    <Icon name="Trash2" className="size-3.5" />
                  </Button>
                </div>

                {open ? (
                  <div className="space-y-2 border-t border-border px-2.5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-subtle-foreground">
                      <span>
                        {resolved?.manifests.length
                          ? `已识别 ${resolved.manifests.length} 个清单`
                          : "未识别到清单"}
                        {resolved?.kind === "url" && resolved.fetchedAt
                          ? ` · ${resolved.fromCache ? "沿用缓存" : "上次同步"} ${formatFetchTime(resolved.fetchedAt)}`
                          : ""}
                      </span>
                      {resolved?.kind === "url" || isRemoteSourcePath(source.path) ? (
                        <span>远端更新后点「刷新」同步</span>
                      ) : (
                        <label className="inline-flex items-center gap-1.5">
                          <span>自动监听变更</span>
                          <Switch
                            checked={source.watch}
                            onCheckedChange={(checked) =>
                              toggleSourceWatch(source.id, checked)
                            }
                            aria-label="自动监听变更"
                          />
                        </label>
                      )}
                    </div>

                    {resolved?.error ? (
                      <p className="text-xs text-destructive">{resolved.error}</p>
                    ) : null}

                    {resolved?.warnings.map((warning, warningIdx) => (
                      <p key={warningIdx} className="text-2xs text-warning-text">
                        {warning}
                      </p>
                    ))}

                    {resolved && resolved.snippets.length > 0 ? (
                      <div className="space-y-1.5">
                        {resolved.snippets.map((snippet) => {
                          const snippetOpen = expandedSnippets.includes(snippet.key);
                          const hasOverride = Object.prototype.hasOwnProperty.call(
                            sourceOverrides,
                            snippet.key,
                          );
                          return (
                            <div
                              key={snippet.key}
                              className="rounded-md border border-border/80 bg-surface-raised/40"
                            >
                              <div className="flex items-center gap-1.5 px-2 py-1.5">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-6 shrink-0"
                                  onClick={() => toggleExpandSnippet(snippet.key)}
                                  aria-expanded={snippetOpen}
                                  aria-label={snippetOpen ? "收起 CSS" : "查看 CSS"}
                                >
                                  <Icon
                                    name={snippetOpen ? "ChevronDown" : "ChevronRight"}
                                    className="size-3.5"
                                  />
                                </Button>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-xs font-medium text-foreground">
                                      {snippet.name}
                                    </span>
                                    {snippet.error ? (
                                      <Badge variant="destructive" className="text-2xs">
                                        错误
                                      </Badge>
                                    ) : null}
                                    {hasOverride ? (
                                      <Badge variant="outline" className="text-2xs">
                                        本地覆盖
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <p className="truncate text-2xs text-subtle-foreground">
                                    {snippet.description
                                      ? snippet.description
                                      : `${fileBaseName(snippet.manifestPath)}${snippet.cssFilePath ? ` → ${fileBaseName(snippet.cssFilePath)}` : ""}`}
                                  </p>
                                </div>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 shrink-0 px-2 text-2xs"
                                  disabled={Boolean(snippet.error) || !snippet.css.trim()}
                                  onClick={() => onCopyToLocal(snippet)}
                                >
                                  <Icon name="Copy" className="mr-1 size-3" />
                                  复制为本地
                                </Button>
                                <Switch
                                  checked={snippet.enabled}
                                  onCheckedChange={(checked) =>
                                    toggleSnippetOverride(snippet, checked)
                                  }
                                  aria-label={`启用 ${snippet.name}`}
                                />
                              </div>

                              {snippetOpen ? (
                                <div className="space-y-1 border-t border-border/80 px-2.5 py-2">
                                  {snippet.error ? (
                                    <p className="text-xs text-destructive">{snippet.error}</p>
                                  ) : snippet.css.trim().length > 0 ? (
                                    <div
                                      className="flex flex-col overflow-hidden rounded-md border border-border"
                                      style={{ height: estimateCodeHeight(snippet.css) }}
                                    >
                                      <SourceCode
                                        content={snippet.css}
                                        path={snippet.cssFilePath ?? `${snippet.id}.css`}
                                        overflow="scroll"
                                      />
                                    </div>
                                  ) : (
                                    <p className="text-xs text-subtle-foreground">该片段内容为空。</p>
                                  )}
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-subtle-foreground">
                                    <span className="truncate font-mono">
                                      {snippet.cssFilePath ?? snippet.manifestPath}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                      {formatBytes(snippet.css.length)}
                                    </span>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{form.id ? "编辑外部片段源" : "添加外部片段源"}</DialogTitle>
            <DialogDescription>
              支持 GitHub 目录（tree/）、文件（blob/）、任意 HTTPS JSON 直链，以及 BB 服务端本机路径（绝对路径或 ~/ 开头）。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="css-source-path">
                路径或 HTTPS 链接
              </label>
              <Input
                id="css-source-path"
                value={form.path}
                maxLength={MAX_SOURCE_PATH_LENGTH}
                onChange={(event) => {
                  setForm((prev) => ({ ...prev, path: event.target.value }));
                  setFormError(null);
                }}
                placeholder="https://github.com/org/repo/tree/main/snippets 或 ~/path/to/snippets"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground" htmlFor="css-source-label">
                显示名称（可选）
              </label>
              <Input
                id="css-source-label"
                value={form.label}
                maxLength={MAX_SOURCE_LABEL_LENGTH}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, label: event.target.value }))
                }
                placeholder="例如：个人仓库预设"
              />
            </div>
            {isRemoteSourcePath(form.path) ? (
              <p className="pt-1 text-2xs text-subtle-foreground">
                远程 HTTPS 源支持断网缓存（保存后立即拉取，修改远端后点「刷新」同步）。
              </p>
            ) : (
              <div className="flex items-center justify-between gap-2 pt-1">
                <div>
                  <p className="text-xs font-medium text-foreground">自动监听文件变更</p>
                  <p className="text-2xs text-subtle-foreground">
                    修改 JSON 或引用的 .css 后自动重新加载并推送到页面。
                  </p>
                </div>
                <Switch
                  checked={form.watch}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({ ...prev, watch: checked }))
                  }
                  aria-label="自动监听文件变更"
                />
              </div>
            )}
            {formError ? <p className="text-xs text-destructive">{formError}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)}>
              取消
            </Button>
            <Button onClick={submitForm}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        {pendingDelete ? (
          <ConfirmDeleteDialogContent
            title="移除外部片段源"
            description={`仅从配置中移除「${pendingDelete.label || fileBaseName(pendingDelete.path)}」并清除它的本地开关覆盖，不会删除磁盘上的文件。`}
            confirmLabel="移除"
            pending={false}
            onConfirm={() => deleteSource(pendingDelete.id)}
            onCancel={() => setPendingDelete(null)}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </section>
  );
}
