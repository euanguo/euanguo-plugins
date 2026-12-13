import { useMemo, useState } from "react";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import type {
  BbMarketSubCategory,
  BbMarketThemePlugin,
} from "../lib/domain/catalog-types.ts";
import {
  BbInstallConfirmDialog,
  type BbPluginInstallPlanSummary,
} from "./BbInstallConfirmDialog.tsx";
import { BbMarketPluginCard, bbSubCategoryLabel } from "./BbMarketPluginCard.tsx";
import { MarketPagination } from "./MarketPagination.tsx";
import { SearchInput } from "./SearchInput.tsx";
import {
  ThemeQuickPreviewDialog,
  type QuickPreviewData,
} from "./ThemeQuickPreviewDialog.tsx";

export type { BbPluginInstallPlanSummary };

const BB_PAGE_SIZE = 18;

type SubCatFilter = "all" | BbMarketSubCategory;
type InstallFilter = "all" | "installed" | "available";

interface BbMarketViewProps {
  readonly plugins: readonly BbMarketThemePlugin[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRefresh: () => void;
  readonly onScanRepo: (repoSlug: string, displayName: string) => Promise<void>;
  readonly onFetchInstallPlan: (
    entryId: string,
    marketplace?: string,
  ) => Promise<BbPluginInstallPlanSummary>;
  readonly onConfirmInstall: (
    plan: BbPluginInstallPlanSummary,
  ) => Promise<{ jobId: string; state: string; displayName: string }>;
  readonly onScrollToTop?: () => void;
}

export function BbMarketView({
  plugins,
  loading,
  error,
  onRefresh,
  onScanRepo,
  onFetchInstallPlan,
  onConfirmInstall,
  onScrollToTop,
}: BbMarketViewProps) {
  const [query, setQuery] = useState("");
  const [subCat, setSubCat] = useState<SubCatFilter>("all");
  const [installFilter, setInstallFilter] = useState<InstallFilter>("all");
  const [page, setPage] = useState(1);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [planLoadingId, setPlanLoadingId] = useState<string | null>(null);
  const [activePlan, setActivePlan] = useState<BbPluginInstallPlanSummary | null>(null);
  const [installing, setInstalling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewPlugin, setPreviewPlugin] = useState<BbMarketThemePlugin | null>(null);

  const counts = useMemo(() => {
    const out = { all: plugins.length, "theme-skin": 0, "backdrop-fx": 0, "icons-ui": 0 };
    for (const p of plugins) out[p.subCategory] += 1;
    return out;
  }, [plugins]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter((item) => {
      if (subCat !== "all" && item.subCategory !== subCat) return false;
      if (installFilter === "installed" && !item.installed) return false;
      if (installFilter === "available" && item.installed) return false;
      if (!q) return true;
      const hay = `${item.displayName} ${item.pluginId} ${item.description} ${item.authorName} ${item.marketplaceDisplayName}`.toLowerCase();
      return hay.includes(q);
    });
  }, [installFilter, plugins, query, subCat]);

  const handleOpenInstall = async (item: BbMarketThemePlugin) => {
    setPlanLoadingId(item.entryId);
    setActionError(null);
    try {
      const plan = await onFetchInstallPlan(item.entryId, item.marketplace);
      setActivePlan(plan);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanLoadingId(null);
    }
  };

  const handleConfirm = async () => {
    if (!activePlan) return;
    setInstalling(true);
    setActionError(null);
    try {
      const res = await onConfirmInstall(activePlan);
      setNotice(`已提交 BB 插件安装任务：${res.displayName}（状态：${res.state}）`);
      setActivePlan(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const handleScan = async (item: BbMarketThemePlugin) => {
    if (!item.repoSlug) return;
    setScanningId(item.entryId);
    setActionError(null);
    try {
      await onScanRepo(item.repoSlug, item.displayName);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(filtered.length / BB_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * BB_PAGE_SIZE;
    return filtered.slice(start, start + BB_PAGE_SIZE);
  }, [filtered, safePage]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.min(totalPages, Math.max(1, nextPage));
    if (clamped === safePage) return;
    setPage(clamped);
    onScrollToTop?.();
  };

  const hasActiveFilters =
    query.trim().length > 0 || subCat !== "all" || installFilter !== "all";

  const resetFilters = () => {
    setQuery("");
    setSubCat("all");
    setInstallFilter("all");
    setPage(1);
  };

  const previewData: QuickPreviewData | null = useMemo(() => {
    if (!previewPlugin) return null;
    return {
      title: previewPlugin.displayName,
      description: previewPlugin.description,
      author: previewPlugin.authorName,
      sourceLabel: previewPlugin.marketplaceDisplayName,
      previewUrl: previewPlugin.screenshots[0] ?? null,
      palette: null,
      appearance: "unknown",
      tags: [
        bbSubCategoryLabel(previewPlugin.subCategory),
        previewPlugin.official ? "官方插件" : "社区市场",
        ...(previewPlugin.installed ? [previewPlugin.enabled ? "已安装" : "已停用"] : []),
      ],
      ...(previewPlugin.installed
        ? {
            primaryActionLabel: "已在 BB 中安装",
            primaryActionDisabled: true,
            onPrimaryAction: () => {},
          }
        : {
            primaryActionLabel: planLoadingId === previewPlugin.entryId ? "检查中…" : "安装插件",
            primaryActionDisabled: planLoadingId === previewPlugin.entryId,
            onPrimaryAction: () => void handleOpenInstall(previewPlugin),
          }),
      ...(previewPlugin.repoSlug
        ? {
            secondaryActionLabel:
              scanningId === previewPlugin.entryId ? "扫描中…" : "扫描仓内主题",
            onSecondaryAction: () => void handleScan(previewPlugin),
          }
        : {}),
    };
  }, [planLoadingId, previewPlugin, scanningId]);

  return (
    <div className="flex flex-col gap-4">
      {/* Sub-category & status filters */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="w-full lg:max-w-sm">
          <SearchInput
            value={query}
            onChange={(q) => {
              setQuery(q);
              setPage(1);
            }}
            placeholder="搜索 BB 市场主题、皮肤、作者…"
            ariaLabel="搜索 BB 市场主题插件"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/35 p-0.5">
            {(
              [
                ["all", `全部 (${counts.all})`],
                ["theme-skin", `主题与皮肤 (${counts["theme-skin"]})`],
                ["backdrop-fx", `背景与特效 (${counts["backdrop-fx"]})`],
                ["icons-ui", `图标与增强 (${counts["icons-ui"]})`],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant={subCat === id ? "secondary" : "ghost"}
                className={`min-h-7 h-auto rounded-md px-2.5 py-1 text-xs ${
                  subCat === id ? "shadow-xs font-medium text-foreground" : "text-muted-foreground"
                }`}
                onClick={() => {
                  setSubCat(id);
                  setPage(1);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          <Button
            size="sm"
            variant={installFilter === "installed" ? "secondary" : "outline"}
            className="h-7 px-2.5 text-xs"
            onClick={() => {
              setInstallFilter((cur) => (cur === "installed" ? "all" : "installed"));
              setPage(1);
            }}
          >
            仅看已安装
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-xs"
            disabled={loading}
            onClick={onRefresh}
          >
            <Icon name="RotateCcw" className={`size-3 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            {loading ? "加载中…" : "刷新"}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p>
          同步 BB 官方与社区插件市场的「Themes &amp; Appearance」目录。含公开 GitHub 仓库的纯主题可点击“扫描仓内主题”免装插件直接导入 CSS/着色器。
        </p>
        <div className="flex items-center gap-2">
          <span>
            {filtered.length === 0
              ? "0 款插件"
              : `显示 ${(safePage - 1) * BB_PAGE_SIZE + 1}–${Math.min(filtered.length, safePage * BB_PAGE_SIZE)} / 共 ${filtered.length} 款`}
          </span>
          {hasActiveFilters ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-primary"
              onClick={resetFilters}
            >
              重置筛选
            </Button>
          ) : null}
        </div>
      </div>

      {notice ? (
        <Card className="border-primary/40 bg-primary/5 px-4 py-2.5 text-xs text-foreground">
          {notice}
        </Card>
      ) : null}
      {error || actionError ? (
        <Card className="border-destructive/40 px-4 py-2.5 text-xs text-destructive">
          {actionError ?? error}
        </Card>
      ) : null}

      {loading && plugins.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Card key={idx} className="overflow-hidden">
              <div className="aspect-[16/10] w-full animate-pulse bg-muted" />
              <div className="flex flex-col gap-2.5 p-4">
                <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
                <div className="h-3 w-full animate-pulse rounded bg-muted" />
              </div>
            </Card>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <p className="text-sm font-medium">没有匹配的 BB 市场主题插件</p>
          <p className="text-xs text-muted-foreground">
            可以清空关键词或切换分类查看全部 BB 官方与社区外观插件。
          </p>
          {hasActiveFilters ? (
            <Button size="sm" variant="outline" onClick={resetFilters}>
              清空筛选条件
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pageItems.map((item) => (
            <BbMarketPluginCard
              key={`${item.marketplace}:${item.entryId}`}
              item={item}
              isPlanLoading={planLoadingId === item.entryId}
              isScanning={scanningId === item.entryId}
              onInstall={(entry) => void handleOpenInstall(entry)}
              onScanRepo={(entry) => void handleScan(entry)}
              onPreview={setPreviewPlugin}
            />
          ))}
        </div>
      )}

      <MarketPagination
        totalItems={filtered.length}
        currentPage={safePage}
        totalPages={totalPages}
        unitLabel="款插件"
        onPageChange={goToPage}
      />

      <ThemeQuickPreviewDialog
        item={previewData}
        onClose={() => setPreviewPlugin(null)}
      />

      <BbInstallConfirmDialog
        plan={activePlan}
        installing={installing}
        onClose={() => setActivePlan(null)}
        onConfirm={() => void handleConfirm()}
      />
    </div>
  );
}
