import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import type {
  BbMarketSubCategory,
  BbMarketThemePlugin,
} from "../lib/domain/catalog-types.ts";
import { ThemeVisualPreview } from "./ThemeVisualPreview.tsx";

export function bbSubCategoryLabel(cat: BbMarketSubCategory): string {
  if (cat === "theme-skin") return "主题与皮肤";
  if (cat === "backdrop-fx") return "背景与特效";
  return "图标与增强";
}

interface BbMarketPluginCardProps {
  readonly item: BbMarketThemePlugin;
  readonly isPlanLoading: boolean;
  readonly isScanning: boolean;
  readonly onInstall: (item: BbMarketThemePlugin) => void;
  readonly onScanRepo: (item: BbMarketThemePlugin) => void;
  readonly onPreview: (item: BbMarketThemePlugin) => void;
}

export function BbMarketPluginCard({
  item,
  isPlanLoading,
  isScanning,
  onInstall,
  onScanRepo,
  onPreview,
}: BbMarketPluginCardProps) {
  return (
    <Card className="group flex flex-col overflow-hidden transition-all duration-150 hover:border-foreground/20 hover:shadow-sm">
      <ThemeVisualPreview
        previewUrl={item.screenshots[0] ?? null}
        palette={null}
        fallbackLabel={item.displayName}
        appearance="unknown"
        onPreviewClick={() => onPreview(item)}
        topRight={
          item.installed ? (
            <Badge className="border border-primary/40 text-[10px] shadow-xs">
              {item.enabled ? "已安装" : "已停用"}
            </Badge>
          ) : item.official ? (
            <Badge
              variant="secondary"
              className="border border-foreground/15 bg-background/85 text-[10px] text-foreground shadow-xs backdrop-blur-md"
            >
              官方
            </Badge>
          ) : null
        }
        bottomLeft={
          <Badge
            variant="secondary"
            className="border border-foreground/15 bg-background/85 text-[10px] font-normal text-foreground shadow-xs backdrop-blur-md"
          >
            {bbSubCategoryLabel(item.subCategory)}
            {item.installs !== null ? ` · ${item.installs} 安装` : ""}
          </Badge>
        }
      />

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13.5px] font-semibold leading-snug">
              {item.displayName}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {item.marketplaceDisplayName}
            </span>
          </div>
          <p className="line-clamp-2 min-h-[2.25rem] text-xs leading-relaxed text-muted-foreground">
            {item.description}
          </p>
          <span className="truncate text-[11px] text-muted-foreground/80">
            by {item.authorName}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
          {!item.installed ? (
            <Button
              size="sm"
              className="flex-1"
              disabled={isPlanLoading}
              onClick={() => onInstall(item)}
            >
              {isPlanLoading ? "检查中…" : "安装插件"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="flex-1 text-foreground/85 disabled:opacity-85"
              disabled
            >
              已在 BB 中安装
            </Button>
          )}
          {item.repoSlug ? (
            <Button
              size="sm"
              variant="outline"
              disabled={isScanning}
              onClick={() => onScanRepo(item)}
            >
              {isScanning ? "扫描中…" : "扫描仓内主题"}
            </Button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
