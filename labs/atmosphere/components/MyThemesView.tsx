import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Separator } from "@bb-ui/separator";
import { ATMOSPHERE_MANAGED_THEME_ID } from "../lib/constants.ts";
import type { HostThemeEntry } from "../lib/domain/catalog-types.ts";
import type { AtmosphereConfig, AtmospherePackV1 } from "../lib/domain/pack-schema.ts";
import { HostThemesSection } from "./HostThemesSection.tsx";
import { SearchInput } from "./SearchInput.tsx";
import {
  ThemeQuickPreviewDialog,
  type QuickPreviewData,
} from "./ThemeQuickPreviewDialog.tsx";
import {
  ColorSwatchDots,
  ThemeVisualPreview,
  extractPackPreviewPalette,
} from "./ThemeVisualPreview.tsx";

type SavedFilterMode = "all" | "dark" | "light" | "dual" | "fx-only";

interface MyThemesViewProps {
  readonly config: AtmosphereConfig;
  readonly hostThemes: readonly HostThemeEntry[];
  readonly activeHostThemeId: string | null;
  readonly busy: boolean;
  readonly onApplyPack: (packId: string) => void;
  readonly onDeletePack: (packId: string) => void;
  readonly onExportShareCode: (packId: string) => Promise<void>;
  readonly onApplyHostTheme: (themeId: string) => void;
  readonly onOpenFxForPack: (packId: string) => void;
  readonly onGoToT3Market: () => void;
  readonly onGoToBbMarket: () => void;
  readonly onOpenImport: () => void;
}

function packAppearanceLabel(pack: AtmospherePackV1): string {
  if (!pack.tokens) return "纯叠加特效";
  if (pack.tokens.mode === "dual") return "暗 / 亮双色";
  return pack.tokens.mode === "fixed-light" ? "亮色" : "暗色";
}

function hasCustomFxLayers(pack: AtmospherePackV1): boolean {
  return (
    pack.layers.backdrop.kind !== "none" ||
    pack.layers.frost.enabled ||
    pack.layers.frame.sheen.enabled ||
    pack.layers.frame.agentRim.enabled ||
    pack.layers.composerFx.kind !== "none"
  );
}

export function MyThemesView({
  config,
  hostThemes,
  activeHostThemeId,
  busy,
  onApplyPack,
  onDeletePack,
  onExportShareCode,
  onApplyHostTheme,
  onOpenFxForPack,
  onGoToT3Market,
  onGoToBbMarket,
  onOpenImport,
}: MyThemesViewProps) {
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<SavedFilterMode>("all");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewPack, setPreviewPack] = useState<AtmospherePackV1 | null>(null);

  const filteredSaved = useMemo(() => {
    const q = query.trim().toLowerCase();
    return config.savedPacks.filter((pack) => {
      if (filterMode === "fx-only" && pack.tokens !== null) return false;
      if (filterMode === "dark" && pack.tokens?.mode !== "fixed-dark" && pack.tokens?.mode !== "dual") {
        return false;
      }
      if (filterMode === "light" && pack.tokens?.mode !== "fixed-light" && pack.tokens?.mode !== "dual") {
        return false;
      }
      if (filterMode === "dual" && pack.tokens?.mode !== "dual") return false;

      if (!q) return true;
      const hay = `${pack.name} ${pack.author} ${pack.description} ${pack.source?.repo ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [config.savedPacks, filterMode, query]);

  const filteredHostThemes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return hostThemes;
    return hostThemes.filter((t) =>
      `${t.name} ${t.id} ${t.description}`.toLowerCase().includes(q),
    );
  }, [hostThemes, query]);

  const handleCopyShare = async (packId: string) => {
    await onExportShareCode(packId);
    setCopiedId(packId);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === packId ? null : cur));
    }, 1800);
  };

  const isAtmosphereThemeMounted = activeHostThemeId === ATMOSPHERE_MANAGED_THEME_ID;
  const previewData: QuickPreviewData | null = useMemo(() => {
    if (!previewPack) return null;
    const isLive = config.activePackId === previewPack.id && (previewPack.tokens === null || isAtmosphereThemeMounted);
    return {
      title: previewPack.name,
      description: previewPack.description || "已导入的自定义主题",
      author: previewPack.author,
      sourceLabel: previewPack.source?.repo ?? "本地 / 导入",
      previewUrl: previewPack.source?.previewUrl,
      palette: extractPackPreviewPalette(previewPack),
      appearance:
        previewPack.tokens?.mode === "fixed-light"
          ? "light"
          : previewPack.tokens?.mode === "dual"
            ? "dual"
            : "dark",
      tags: [
        packAppearanceLabel(previewPack),
        ...(hasCustomFxLayers(previewPack) ? ["含叠加层"] : []),
      ],
      primaryActionLabel: isLive ? "当前生效" : "立即应用",
      primaryActionDisabled: busy || isLive,
      onPrimaryAction: () => onApplyPack(previewPack.id),
      secondaryActionLabel: "微调叠加",
      onSecondaryAction: () => onOpenFxForPack(previewPack.id),
    };
  }, [busy, config.activePackId, isAtmosphereThemeMounted, onApplyPack, onOpenFxForPack, previewPack]);

  return (
    <div className="flex flex-col gap-6">
      {/* Search & filter toolbar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="w-full sm:max-w-sm">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="搜索已安装主题、作者或来源仓库…"
            ariaLabel="搜索已安装主题"
          />
        </div>
        <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/35 p-0.5">
          {(
            [
              ["all", `全部 (${config.savedPacks.length})`],
              ["dark", "暗色"],
              ["light", "亮色"],
              ["dual", "双色"],
              ["fx-only", "纯特效"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={filterMode === id ? "secondary" : "ghost"}
              className={`min-h-7 h-auto rounded-md px-2.5 py-1 text-xs ${
                filterMode === id ? "shadow-xs font-medium text-foreground" : "text-muted-foreground"
              }`}
              onClick={() => setFilterMode(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {/* Section 1: Imported / Managed Atmosphere Theme Library */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold tracking-tight">已导入主题库</h2>
            <span className="text-xs text-muted-foreground">
              {filteredSaved.length} / {config.savedPacks.length}
            </span>
          </div>
          {config.savedPacks.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={onOpenImport}>
              导入更多
            </Button>
          ) : null}
        </div>

        {config.savedPacks.length === 0 ? (
          <Card className="flex flex-col items-center justify-center gap-3 border-dashed px-6 py-10 text-center">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">还没有导入任何主题</p>
              <p className="max-w-md text-xs text-muted-foreground">
                Atmosphere 不预装内置假主题。你可以直接浏览 T3 社区 300+ 套主题、BB 插件市场外观，或粘贴任意 GitHub 主题仓库一键导入。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button size="sm" onClick={onGoToT3Market}>
                浏览 T3 主题市场
              </Button>
              <Button size="sm" variant="outline" onClick={onGoToBbMarket}>
                浏览 BB 插件市场
              </Button>
              <Button size="sm" variant="outline" onClick={onOpenImport}>
                导入仓库 / 文件
              </Button>
            </div>
          </Card>
        ) : filteredSaved.length === 0 ? (
          <Card className="flex flex-col items-center justify-center gap-2.5 px-4 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              没有符合当前筛选条件的主题。
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setFilterMode("all");
              }}
            >
              清空筛选
            </Button>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredSaved.map((pack) => {
              const isSelectedPack = config.activePackId === pack.id;
              const isLiveActive =
                isSelectedPack && (pack.tokens === null || isAtmosphereThemeMounted);
              const palette = extractPackPreviewPalette(pack);
              const isConfirmDelete = pendingDeleteId === pack.id;
              const fxOn = hasCustomFxLayers(pack);

              return (
                <Card
                  key={pack.id}
                  className={`group flex flex-col overflow-hidden transition-all duration-150 hover:border-foreground/20 hover:shadow-sm ${
                    isLiveActive ? "ring-1 ring-primary border-primary/70" : ""
                  }`}
                >
                  <ThemeVisualPreview
                    previewUrl={pack.source?.previewUrl}
                    palette={palette}
                    fallbackLabel={pack.name}
                    appearance={
                      pack.tokens?.mode === "fixed-light"
                        ? "light"
                        : pack.tokens?.mode === "dual"
                          ? "dual"
                          : "dark"
                    }
                    onPreviewClick={() => setPreviewPack(pack)}
                    topRight={
                      isLiveActive ? (
                        <Badge className="border border-primary/40 text-[10px] shadow-xs">
                          使用中
                        </Badge>
                      ) : null
                    }
                    bottomLeft={
                      <Badge
                        variant="secondary"
                        className="border border-foreground/15 bg-background/85 text-[10px] font-normal text-foreground shadow-xs backdrop-blur-md"
                      >
                        {packAppearanceLabel(pack)}
                        {fxOn ? " · 含叠加" : ""}
                      </Badge>
                    }
                  />

                  <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13.5px] font-semibold leading-snug">
                          {pack.name}
                        </span>
                        <ColorSwatchDots palette={palette} />
                      </div>
                      <p className="line-clamp-2 min-h-[2.25rem] text-xs leading-relaxed text-muted-foreground">
                        {/^Imported from T3 Code theme\b/i.test(pack.description ?? "")
                          ? `已从 T3 社区导入（${pack.author}）· 支持即时切换与叠加特效`
                          : pack.description || "已导入的自定义主题"}
                      </p>
                      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                        <span className="truncate">by {pack.author}</span>
                        {pack.source?.repo ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{pack.source.repo}</span>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {isConfirmDelete ? (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5">
                        <span className="text-xs text-destructive">确认移除此主题？</span>
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => {
                              onDeletePack(pack.id);
                              setPendingDeleteId(null);
                            }}
                          >
                            移除
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setPendingDeleteId(null)}
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-3">
                        <Button
                          size="sm"
                          className={`flex-1 ${isLiveActive ? "text-foreground/85 disabled:opacity-85" : ""}`}
                          variant={isLiveActive ? "secondary" : "default"}
                          disabled={busy || isLiveActive}
                          onClick={() => onApplyPack(pack.id)}
                        >
                          {isLiveActive ? "当前生效" : "应用"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => onOpenFxForPack(pack.id)}
                        >
                          微调
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void handleCopyShare(pack.id)}
                        >
                          {copiedId === pack.id ? "已复制" : "分享"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground hover:text-destructive"
                          disabled={busy}
                          onClick={() => setPendingDeleteId(pack.id)}
                        >
                          删除
                        </Button>
                      </div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <Separator />

      <HostThemesSection
        hostThemes={filteredHostThemes}
        activeHostThemeId={activeHostThemeId}
        busy={busy}
        onApplyHostTheme={onApplyHostTheme}
      />

      <ThemeQuickPreviewDialog
        item={previewData}
        onClose={() => setPreviewPack(null)}
      />
    </div>
  );
}
