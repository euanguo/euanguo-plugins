import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import type { MarketThemeEntry } from "../lib/domain/catalog-types.ts";
import type { AtmospherePackV1 } from "../lib/domain/pack-schema.ts";
import {
  ColorSwatchDots,
  ThemeVisualPreview,
  extractMarketPreviewPalette,
} from "./ThemeVisualPreview.tsx";

export function formatThemeLabel(fmt: MarketThemeEntry["format"]): string {
  if (fmt === "t3-json") return "T3 主题";
  if (fmt === "bb-css") return "BB CSS";
  return "GLSL";
}

export function appearanceThemeLabel(app: MarketThemeEntry["appearance"]): string {
  if (app === "dark") return "暗色";
  if (app === "light") return "亮色";
  if (app === "dual") return "暗/亮双色";
  return "自动";
}

interface MarketThemeCardProps {
  readonly entry: MarketThemeEntry;
  readonly existingPack?: AtmospherePackV1;
  readonly isActive: boolean;
  readonly isInstalling: boolean;
  readonly busy: boolean;
  readonly onInstall: (entry: MarketThemeEntry) => void;
  readonly onApplySaved: (packId: string) => void;
  readonly onPreview: (entry: MarketThemeEntry) => void;
}

export function MarketThemeCard({
  entry,
  existingPack,
  isActive,
  isInstalling,
  busy,
  onInstall,
  onApplySaved,
  onPreview,
}: MarketThemeCardProps) {
  const palette = extractMarketPreviewPalette(entry.swatches, entry.appearance);

  return (
    <Card
      className={`group flex flex-col overflow-hidden transition-all duration-150 hover:border-foreground/20 hover:shadow-sm ${
        isActive ? "border-primary/70 ring-1 ring-primary" : ""
      }`}
    >
      <ThemeVisualPreview
        previewUrl={entry.previewUrl}
        palette={palette}
        fallbackLabel={entry.name}
        appearance={entry.appearance}
        onPreviewClick={() => onPreview(entry)}
        topRight={
          isActive ? (
            <Badge className="border border-primary/40 text-[10px] shadow-xs">
              使用中
            </Badge>
          ) : existingPack ? (
            <Badge
              variant="secondary"
              className="border border-foreground/15 bg-background/85 text-[10px] text-foreground shadow-xs backdrop-blur-md"
            >
              已安装
            </Badge>
          ) : null
        }
        bottomLeft={
          <Badge
            variant="secondary"
            className="border border-foreground/15 bg-background/85 text-[10px] font-normal text-foreground shadow-xs backdrop-blur-md"
          >
            {appearanceThemeLabel(entry.appearance)}
            {entry.group ? ` · ${entry.group}` : ` · ${formatThemeLabel(entry.format)}`}
          </Badge>
        }
      />

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13.5px] font-semibold leading-snug">
              {entry.name}
            </span>
            <ColorSwatchDots palette={palette} />
          </div>
          <p className="line-clamp-2 min-h-[2.25rem] text-xs leading-relaxed text-muted-foreground">
            {entry.description || `来自 ${entry.repoLabel} (${entry.filePath})`}
          </p>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
            <span className="truncate">{entry.repoLabel}</span>
            {entry.author ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">by {entry.author}</span>
              </>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-border/50 pt-3">
          {existingPack ? (
            <Button
              size="sm"
              className={`flex-1 ${isActive ? "text-foreground/85 disabled:opacity-85" : ""}`}
              variant={isActive ? "secondary" : "default"}
              disabled={busy || isActive}
              onClick={() => onApplySaved(existingPack.id)}
            >
              {isActive ? "当前生效" : "立即应用"}
            </Button>
          ) : (
            <Button
              size="sm"
              className="flex-1"
              disabled={busy || isInstalling}
              onClick={() => onInstall(entry)}
            >
              {isInstalling ? "安装并应用中…" : "安装并应用"}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
