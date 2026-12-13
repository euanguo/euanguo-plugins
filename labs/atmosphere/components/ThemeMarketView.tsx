import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import type {
  MarketThemeEntry,
  ThemeRepoSource,
} from "../lib/domain/catalog-types.ts";
import type { AtmospherePackV1 } from "../lib/domain/pack-schema.ts";
import {
  MarketFilterToolbar,
  type AppearanceFilter,
  type FormatFilter,
} from "./MarketFilterToolbar.tsx";
import { MarketPagination } from "./MarketPagination.tsx";
import {
  MarketThemeCard,
  appearanceThemeLabel,
  formatThemeLabel,
} from "./MarketThemeCard.tsx";
import {
  ThemeQuickPreviewDialog,
  type QuickPreviewData,
} from "./ThemeQuickPreviewDialog.tsx";
import { extractMarketPreviewPalette } from "./ThemeVisualPreview.tsx";

const PAGE_SIZE = 18;

interface ThemeMarketViewProps {
  readonly repos: readonly ThemeRepoSource[];
  readonly entries: readonly MarketThemeEntry[];
  readonly errors: ReadonlyArray<{ repoId: string; message: string }>;
  readonly stale: boolean;
  readonly loading: boolean;
  readonly selectedRepoId: string;
  readonly savedPacks: readonly AtmospherePackV1[];
  readonly activePackId: string;
  readonly busy: boolean;
  readonly onSelectRepo: (repoId: string) => void;
  readonly onRefresh: () => void;
  readonly onRemoveCustomRepo: (repoId: string) => void;
  readonly onOpenAddRepo: () => void;
  readonly onInstallTheme: (entry: MarketThemeEntry, apply: boolean) => Promise<void>;
  readonly onApplySavedPack: (packId: string) => void;
  readonly onHydrateSwatches: (
    items: ReadonlyArray<{ rawUrl: string; format: "t3-json" | "bb-css" | "glsl" }>,
  ) => Promise<void>;
  readonly onScrollToTop?: () => void;
}

export function ThemeMarketView({
  repos,
  entries,
  errors,
  stale,
  loading,
  selectedRepoId,
  savedPacks,
  activePackId,
  busy,
  onSelectRepo,
  onRefresh,
  onRemoveCustomRepo,
  onOpenAddRepo,
  onInstallTheme,
  onApplySavedPack,
  onHydrateSwatches,
  onScrollToTop,
}: ThemeMarketViewProps) {
  const [query, setQuery] = useState("");
  const [appearance, setAppearance] = useState<AppearanceFilter>("all");
  const [format, setFormat] = useState<FormatFilter>("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const [groupsExpanded, setGroupsExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const [installingUrl, setInstallingUrl] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [previewEntry, setPreviewEntry] = useState<MarketThemeEntry | null>(null);
  const hydratedRef = useRef<Set<string>>(new Set());

  const installedByUrl = useMemo(() => {
    const map = new Map<string, AtmospherePackV1>();
    for (const p of savedPacks) {
      if (p.source?.url) map.set(p.source.url, p);
    }
    return map;
  }, [savedPacks]);

  const installedByName = useMemo(() => {
    const map = new Map<string, AtmospherePackV1>();
    for (const p of savedPacks) map.set(p.name.toLowerCase(), p);
    return map;
  }, [savedPacks]);

  const availableGroups = useMemo(() => {
    const set = new Set<string>();
    for (const item of entries) {
      if (selectedRepoId !== "all" && item.repoId !== selectedRepoId) continue;
      if (item.group) set.add(item.group);
    }
    return [...set].sort();
  }, [entries, selectedRepoId]);

  useEffect(() => {
    setPage(1);
  }, [query, appearance, format, groupFilter, selectedRepoId]);

  useEffect(() => {
    if (groupFilter !== "all" && !availableGroups.includes(groupFilter)) {
      setGroupFilter("all");
    }
  }, [availableGroups, groupFilter]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((item) => {
      if (selectedRepoId !== "all" && item.repoId !== selectedRepoId) return false;
      if (appearance !== "all" && item.appearance !== appearance) {
        if (
          !(appearance === "dark" && item.appearance === "dual") &&
          !(appearance === "light" && item.appearance === "dual")
        ) {
          return false;
        }
      }
      if (format !== "all" && item.format !== format) return false;
      if (groupFilter !== "all" && item.group !== groupFilter) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.author} ${item.description} ${item.group ?? ""} ${item.repoLabel} ${item.filePath}`.toLowerCase();
      return hay.includes(q);
    });
  }, [appearance, entries, format, groupFilter, query, selectedRepoId]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage],
  );

  useEffect(() => {
    const missing = pageItems
      .filter(
        (item) =>
          !item.previewUrl &&
          !item.swatches &&
          item.format !== "glsl" &&
          !hydratedRef.current.has(item.rawUrl),
      )
      .slice(0, 16);
    if (missing.length === 0) return;
    for (const m of missing) hydratedRef.current.add(m.rawUrl);
    void onHydrateSwatches(missing.map((m) => ({ rawUrl: m.rawUrl, format: m.format })));
  }, [onHydrateSwatches, pageItems]);

  const handleInstall = useCallback(
    async (entry: MarketThemeEntry) => {
      setInstallingUrl(entry.rawUrl);
      setInstallError(null);
      try {
        await onInstallTheme(entry, true);
      } catch (err) {
        setInstallError(err instanceof Error ? err.message : String(err));
      } finally {
        setInstallingUrl(null);
      }
    },
    [onInstallTheme],
  );

  const repoCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) map.set(e.repoId, (map.get(e.repoId) ?? 0) + 1);
    return map;
  }, [entries]);

  const hasActiveFilters =
    selectedRepoId !== "all" ||
    query.trim().length > 0 ||
    appearance !== "all" ||
    format !== "all" ||
    groupFilter !== "all";

  const resetFilters = () => {
    setQuery("");
    setAppearance("all");
    setFormat("all");
    setGroupFilter("all");
    if (selectedRepoId !== "all") onSelectRepo("all");
  };

  const goToPage = (nextPage: number) => {
    const clamped = Math.min(totalPages, Math.max(1, nextPage));
    if (clamped === safePage) return;
    setPage(clamped);
    onScrollToTop?.();
  };

  const pageRangeStart = filtered.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const pageRangeEnd = Math.min(filtered.length, safePage * PAGE_SIZE);

  const previewData: QuickPreviewData | null = useMemo(() => {
    if (!previewEntry) return null;
    const existing =
      installedByUrl.get(previewEntry.rawUrl) ??
      installedByName.get(previewEntry.name.toLowerCase());
    const isActive = existing?.id === activePackId;
    return {
      title: previewEntry.name,
      description: previewEntry.description || `来自 ${previewEntry.repoLabel} (${previewEntry.filePath})`,
      author: previewEntry.author || "社区作者",
      sourceLabel: previewEntry.repoLabel,
      previewUrl: previewEntry.previewUrl,
      palette: extractMarketPreviewPalette(previewEntry.swatches, previewEntry.appearance),
      appearance: previewEntry.appearance,
      tags: [
        appearanceThemeLabel(previewEntry.appearance),
        formatThemeLabel(previewEntry.format),
        ...(previewEntry.group ? [previewEntry.group] : []),
      ],
      primaryActionLabel: existing
        ? isActive
          ? "当前生效"
          : "立即应用"
        : installingUrl === previewEntry.rawUrl
          ? "安装并应用中…"
          : "安装并应用",
      primaryActionDisabled: busy || (existing ? isActive : installingUrl === previewEntry.rawUrl),
      onPrimaryAction: () => {
        if (existing) onApplySavedPack(existing.id);
        else void handleInstall(previewEntry);
      },
    };
  }, [activePackId, busy, handleInstall, installedByName, installedByUrl, installingUrl, onApplySavedPack, previewEntry]);

  return (
    <div className="flex flex-col gap-4">
      <MarketFilterToolbar
        repos={repos}
        totalEntriesCount={entries.length}
        repoCounts={repoCounts}
        selectedRepoId={selectedRepoId}
        loading={loading}
        query={query}
        appearance={appearance}
        format={format}
        groupFilter={groupFilter}
        availableGroups={availableGroups}
        groupsExpanded={groupsExpanded}
        filteredCount={filtered.length}
        pageRangeStart={pageRangeStart}
        pageRangeEnd={pageRangeEnd}
        hasActiveFilters={hasActiveFilters}
        onSelectRepo={onSelectRepo}
        onRemoveCustomRepo={onRemoveCustomRepo}
        onOpenAddRepo={onOpenAddRepo}
        onRefresh={onRefresh}
        onQueryChange={setQuery}
        onAppearanceChange={setAppearance}
        onFormatChange={setFormat}
        onGroupFilterChange={setGroupFilter}
        onToggleGroupsExpanded={() => setGroupsExpanded((v) => !v)}
        onResetFilters={resetFilters}
      />

      {stale ? (
        <p className="text-xs text-muted-foreground">
          部分远程仓库刷新超时，当前展示本地缓存目录。可稍后点击“刷新索引”重试。
        </p>
      ) : null}
      {errors.length > 0 && entries.length === 0 ? (
        <Card className="border-destructive/40 px-4 py-3 text-xs text-destructive">
          {errors.map((e) => `${e.repoId}: ${e.message}`).join("；")}
        </Card>
      ) : null}
      {installError ? (
        <Card className="border-destructive/40 px-4 py-3 text-xs text-destructive">
          导入失败：{installError}
        </Card>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Card key={idx} className="overflow-hidden">
              <div className="aspect-[16/10] w-full animate-pulse bg-muted" />
              <div className="flex flex-col gap-2.5 p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
                <div className="h-3 w-full animate-pulse rounded bg-muted" />
              </div>
            </Card>
          ))}
        </div>
      ) : pageItems.length === 0 ? (
        <Card className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <p className="text-sm font-medium">没有找到匹配的主题</p>
          <p className="max-w-md text-xs text-muted-foreground">
            当前筛选条件下暂无结果。可重置筛选条件，或点击“添加仓库”扫描任意公开 GitHub 主题仓库。
          </p>
          {hasActiveFilters ? (
            <Button size="sm" variant="outline" onClick={resetFilters}>
              清空筛选条件
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pageItems.map((entry) => {
            const existing =
              installedByUrl.get(entry.rawUrl) ??
              installedByName.get(entry.name.toLowerCase());
            return (
              <MarketThemeCard
                key={entry.id}
                entry={entry}
                existingPack={existing}
                isActive={existing?.id === activePackId}
                isInstalling={installingUrl === entry.rawUrl}
                busy={busy}
                onInstall={(item) => void handleInstall(item)}
                onApplySaved={onApplySavedPack}
                onPreview={setPreviewEntry}
              />
            );
          })}
        </div>
      )}

      <MarketPagination
        totalItems={filtered.length}
        currentPage={safePage}
        totalPages={totalPages}
        unitLabel="套主题"
        onPageChange={goToPage}
      />

      <ThemeQuickPreviewDialog
        item={previewData}
        onClose={() => setPreviewEntry(null)}
      />
    </div>
  );
}
