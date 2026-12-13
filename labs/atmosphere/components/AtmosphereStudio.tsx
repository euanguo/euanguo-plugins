import { useCallback, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Label } from "@bb-ui/label";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { ATMOSPHERE_MANAGED_THEME_ID } from "../lib/constants.ts";
import {
  resolveActivePack,
  type AtmospherePackV1,
} from "../lib/domain/pack-schema.ts";
import { BbMarketView } from "./BbMarketView.tsx";
import { FxStudioTab } from "./FxStudioTab.tsx";
import { ImportPackModal } from "./ImportPackModal.tsx";
import { MyThemesView } from "./MyThemesView.tsx";
import { ThemeMarketView } from "./ThemeMarketView.tsx";
import { ColorSwatchDots, extractPackPreviewPalette } from "./ThemeVisualPreview.tsx";
import {
  useAtmosphereStudioState,
  type StudioTab,
} from "./useAtmosphereStudioState.ts";

function hasAnyFxLayer(pack: AtmospherePackV1): boolean {
  return (
    pack.layers.backdrop.kind !== "none" ||
    pack.layers.frost.enabled ||
    pack.layers.frame.sheen.enabled ||
    pack.layers.frame.agentRim.enabled ||
    pack.layers.composerFx.kind !== "none"
  );
}

interface AtmosphereStudioProps {
  readonly scrollMode?: "contained" | "embedded";
}

export function AtmosphereNavPanel() {
  return <AtmosphereStudio scrollMode="contained" />;
}

export function AtmosphereSettingsPanel() {
  return <AtmosphereStudio scrollMode="embedded" />;
}

function AtmosphereStudio({ scrollMode = "contained" }: AtmosphereStudioProps) {
  const s = useAtmosphereStudioState();
  const [importOpen, setImportOpen] = useState(false);
  const [importInitialTab, setImportInitialTab] = useState<"repo" | "direct">("direct");
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const scrollToTop = useCallback(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const activePack = resolveActivePack(s.config);
  const activePalette = extractPackPreviewPalette(activePack);
  const usingAtmosphereTheme =
    s.activeHostThemeId === ATMOSPHERE_MANAGED_THEME_ID && activePack.id !== "clean-off";
  const fxActive = hasAnyFxLayer(activePack);

  const activeHostLabel =
    s.hostThemes.find((t) => t.id === s.activeHostThemeId)?.name ??
    s.activeHostThemeId ??
    "Default";

  const studioBody = (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 pb-12">
      <div className="flex flex-col gap-3.5 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight">Atmosphere 主题中心</h1>
            <Badge
              variant="outline"
              className="gap-1.5 rounded-full border-border/80 bg-muted/35 px-2.5 py-0.5 text-xs font-normal"
            >
              {usingAtmosphereTheme ? (
                <>
                  <ColorSwatchDots palette={activePalette} />
                  <span>当前：{activePack.name}</span>
                </>
              ) : (
                <span>当前宿主主题：{activeHostLabel}</span>
              )}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            统一管理 BB 宿主主题、T3 Code 社区市场、自定义 GitHub 主题仓库与可选氛围叠加层。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {usingAtmosphereTheme || fxActive ? (
            <Button
              size="sm"
              variant="outline"
              disabled={s.busy}
              onClick={() => s.applyHostTheme("default")}
            >
              恢复 BB 默认
            </Button>
          ) : null}
          {fxActive ? (
            <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1">
              <Label htmlFor="atmosphere-master-switch" className="text-xs text-muted-foreground">
                叠加特效
              </Label>
              <Switch
                id="atmosphere-master-switch"
                checked={!s.config.muted}
                disabled={s.busy}
                onCheckedChange={s.toggleMute}
              />
            </div>
          ) : null}
          <Button
            size="sm"
            onClick={() => {
              setImportInitialTab("direct");
              setImportOpen(true);
            }}
          >
            导入 / 添加仓库
          </Button>
        </div>
      </div>

      <Tabs
        value={s.tab}
        onValueChange={(v) => {
          s.setTab(v as StudioTab);
          scrollToTop();
        }}
        className="w-full"
      >
        <TabsList className="grid min-h-9 h-auto w-full grid-cols-2 gap-1 p-1 sm:inline-flex sm:w-auto sm:flex-wrap sm:justify-start">
          <TabsTrigger
            value="library"
            className="min-h-7 py-1.5 text-xs focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:ring-offset-0 sm:text-sm"
          >
            我的主题 ({s.config.savedPacks.length})
          </TabsTrigger>
          <TabsTrigger
            value="market"
            className="min-h-7 py-1.5 text-xs focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:ring-offset-0 sm:text-sm"
          >
            T3 市场 &amp; 仓库{s.marketEntries.length > 0 ? ` (${s.marketEntries.length})` : ""}
          </TabsTrigger>
          <TabsTrigger
            value="bb-market"
            className="min-h-7 py-1.5 text-xs focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:ring-offset-0 sm:text-sm"
          >
            BB 插件市场{s.bbPlugins.length > 0 ? ` (${s.bbPlugins.length})` : ""}
          </TabsTrigger>
          <TabsTrigger
            value="fx"
            className="min-h-7 py-1.5 text-xs focus-visible:ring-1 focus-visible:ring-ring/45 focus-visible:ring-offset-0 sm:text-sm"
          >
            叠加微调
          </TabsTrigger>
        </TabsList>

        <TabsContent value="library" className="mt-5">
          <MyThemesView
            config={s.config}
            hostThemes={s.hostThemes}
            activeHostThemeId={s.activeHostThemeId}
            busy={s.busy}
            onApplyPack={s.applyPack}
            onDeletePack={s.deletePack}
            onExportShareCode={s.exportShareCode}
            onApplyHostTheme={s.applyHostTheme}
            onOpenFxForPack={(packId) => {
              if (s.config.activePackId !== packId) s.applyPack(packId);
              s.setTab("fx");
            }}
            onGoToT3Market={() => s.setTab("market")}
            onGoToBbMarket={() => s.setTab("bb-market")}
            onOpenImport={() => {
              setImportInitialTab("direct");
              setImportOpen(true);
            }}
          />
        </TabsContent>

        <TabsContent value="market" className="mt-5">
          <ThemeMarketView
            repos={s.repos}
            entries={s.marketEntries}
            errors={s.marketErrors}
            stale={s.marketStale}
            loading={s.marketLoading}
            selectedRepoId={s.selectedRepoId}
            savedPacks={s.config.savedPacks}
            activePackId={s.config.activePackId}
            busy={s.busy}
            onSelectRepo={(repoId) => {
              s.setSelectedRepoId(repoId);
              if (repoId !== "all" && !s.marketEntries.some((e) => e.repoId === repoId)) {
                void s.loadThemeMarket({ repoId });
              }
            }}
            onRefresh={() =>
              void s.loadThemeMarket({
                repoId: s.selectedRepoId === "all" ? undefined : s.selectedRepoId,
                forceRefresh: true,
              })
            }
            onRemoveCustomRepo={s.removeRepo}
            onOpenAddRepo={() => {
              setImportInitialTab("repo");
              setImportOpen(true);
            }}
            onInstallTheme={s.installMarketTheme}
            onApplySavedPack={s.applyPack}
            onHydrateSwatches={s.hydrateSwatches}
            onScrollToTop={scrollToTop}
          />
        </TabsContent>

        <TabsContent value="bb-market" className="mt-5">
          <BbMarketView
            plugins={s.bbPlugins}
            loading={s.bbLoading}
            error={s.bbError}
            onRefresh={() => void s.loadBbMarket()}
            onScanRepo={(repoSlug, displayName) =>
              s.addRepo({ repo: repoSlug, label: displayName, kind: "bb" })
            }
            onFetchInstallPlan={s.fetchBbInstallPlan}
            onConfirmInstall={s.confirmBbInstall}
            onScrollToTop={scrollToTop}
          />
        </TabsContent>

        <TabsContent value="fx" className="mt-5">
          <FxStudioTab
            config={s.config}
            activePack={activePack}
            conflicts={s.conflicts}
            busy={s.busy}
            onSetYieldSlot={s.setYieldSlot}
            onPatchPack={s.patchActivePack}
          />
        </TabsContent>
      </Tabs>

      <ImportPackModal
        open={importOpen}
        initialTab={importInitialTab}
        onOpenChange={setImportOpen}
        onAddRepo={s.addRepo}
        onImportText={s.importDirectText}
        onImportUrl={s.importDirectUrl}
      />
    </div>
  );

  if (scrollMode === "contained") {
    // Host navPanel renders inside `-m-4 overflow-hidden md:-m-5`, so Atmosphere supplies its own scroll viewport and gutter padding.
    return (
      <div
        ref={scrollContainerRef}
        data-atmosphere-scroll-container="true"
        className="min-h-0 w-full flex-1 overflow-y-auto overflow-x-hidden px-4 py-5 md:px-7 md:py-6"
      >
        {studioBody}
      </div>
    );
  }

  return studioBody;
}
