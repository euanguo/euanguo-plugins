import { useEffect, useRef, useState } from "react";
import { Icon } from "@bb-ui/icon";
import type { MarketThemeSwatches } from "../lib/domain/catalog-types.ts";
import type { AtmospherePackV1 } from "../lib/domain/pack-schema.ts";

export interface PreviewPalette {
  readonly canvas: string;
  readonly sidebar: string;
  readonly card: string;
  readonly accent: string;
  readonly ink: string;
  readonly border?: string;
}

export function extractPackPreviewPalette(pack: AtmospherePackV1): PreviewPalette | null {
  if (!pack.tokens) return null;
  const p = pack.tokens.mode === "fixed-light" ? pack.tokens.light : pack.tokens.dark;
  return {
    canvas: p.canvas,
    sidebar: p.sidebar,
    card: p.card,
    accent: p.primary,
    ink: p.ink,
    border: p.border,
  };
}

export function extractMarketPreviewPalette(
  swatches?: MarketThemeSwatches,
  appearance?: "dark" | "light" | "dual" | "unknown",
): PreviewPalette | null {
  if (!swatches) return null;
  const isLight = appearance === "light";
  return {
    canvas: swatches.canvas,
    sidebar: swatches.sidebar ?? swatches.canvas,
    card: swatches.card ?? (isLight ? "#ffffff" : "#1c1e24"),
    accent: swatches.accent,
    ink: swatches.ink ?? (isLight ? "#181a1f" : "#f2f4f8"),
  };
}

export function ColorSwatchDots({ palette }: { palette: PreviewPalette | null }) {
  if (!palette) return null;
  const dots = [palette.canvas, palette.sidebar, palette.card, palette.accent];
  return (
    <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
      {dots.map((color, idx) => (
        <span
          key={`${color}-${idx}`}
          className="h-2.5 w-2.5 rounded-full border border-foreground/15"
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

interface ThemeVisualPreviewProps {
  readonly previewUrl?: string | null;
  readonly palette?: PreviewPalette | null;
  readonly fallbackLabel: string;
  readonly appearance?: "dark" | "light" | "dual" | "unknown";
  readonly topRight?: React.ReactNode;
  readonly bottomLeft?: React.ReactNode;
  readonly roundedTop?: boolean;
  readonly onPreviewClick?: () => void;
}

/**
 * 16:10 theme preview canvas. Renders an upstream screenshot when available
 * and falls back gracefully to a miniature BB workspace wireframe painted
 * with the theme's authentic palette tokens.
 */
export function ThemeVisualPreview({
  previewUrl,
  palette,
  fallbackLabel,
  appearance,
  topRight,
  bottomLeft,
  roundedTop = true,
  onPreviewClick,
}: ThemeVisualPreviewProps) {
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setImgFailed(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [previewUrl]);

  const showImage = Boolean(previewUrl && !imgFailed);
  const resolved =
    palette ??
    (appearance === "light"
      ? {
          canvas: "#f4f5f7",
          sidebar: "#ebedf0",
          card: "#ffffff",
          accent: "#2563eb",
          ink: "#18181b",
        }
      : appearance === "dark"
        ? {
            canvas: "#14161a",
            sidebar: "#101216",
            card: "#1c1f26",
            accent: "#60a5fa",
            ink: "#e5e7eb",
          }
        : {
            canvas: "color-mix(in oklab, var(--muted) 72%, var(--background))",
            sidebar: "var(--muted)",
            card: "var(--card)",
            accent: "var(--primary)",
            ink: "var(--foreground)",
          });

  return (
    <div
      className={`relative aspect-[16/10] w-full overflow-hidden border-b border-border/60 select-none ${
        roundedTop ? "rounded-t-lg" : ""
      }`}
      style={{ backgroundColor: resolved.canvas }}
    >
      {/* Always render miniature BB wireframe underneath until the remote screenshot finishes decoding */}
      <div className="flex h-full w-full p-2.5" aria-hidden={showImage && imgLoaded}>
        {/* Miniature BB sidebar */}
        <div
          className="flex w-[28%] shrink-0 flex-col justify-between rounded-md p-2"
          style={{
            backgroundColor: resolved.sidebar,
            border: `1px solid ${resolved.border ?? "rgba(128,128,128,0.16)"}`,
          }}
        >
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: resolved.accent }}
              />
              <span
                className="h-1.5 w-8 rounded-full opacity-70"
                style={{ backgroundColor: resolved.ink }}
              />
            </div>
            <div
              className="h-2.5 w-full rounded-[4px] opacity-20"
              style={{ backgroundColor: resolved.accent }}
            />
            <div
              className="h-1.5 w-4/5 rounded-full opacity-25"
              style={{ backgroundColor: resolved.ink }}
            />
            <div
              className="h-1.5 w-3/5 rounded-full opacity-18"
              style={{ backgroundColor: resolved.ink }}
            />
          </div>
          <div
            className="h-1.5 w-1/2 rounded-full opacity-20"
            style={{ backgroundColor: resolved.ink }}
          />
        </div>

        {/* Miniature conversation pane */}
        <div className="flex flex-1 flex-col justify-between pl-2.5">
          <div className="flex flex-col gap-1.5 pt-0.5">
            <div className="flex justify-end">
              <div
                className="h-4 w-[58%] rounded-md px-1.5 py-1"
                style={{
                  backgroundColor: resolved.card,
                  border: `1px solid ${resolved.border ?? "rgba(128,128,128,0.15)"}`,
                }}
              >
                <div
                  className="h-1.5 w-3/4 rounded-full opacity-55"
                  style={{ backgroundColor: resolved.ink }}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1 pl-0.5">
              <div
                className="h-1.5 w-[78%] rounded-full opacity-50"
                style={{ backgroundColor: resolved.ink }}
              />
              <div
                className="h-1.5 w-[52%] rounded-full opacity-30"
                style={{ backgroundColor: resolved.ink }}
              />
            </div>
          </div>

          {/* Miniature composer bar */}
          <div
            className="flex items-center justify-between rounded-md px-2 py-1.5"
            style={{
              backgroundColor: resolved.card,
              border: `1px solid ${resolved.border ?? "rgba(128,128,128,0.18)"}`,
            }}
          >
            <span
              className="h-1.5 w-1/2 rounded-full opacity-25"
              style={{ backgroundColor: resolved.ink }}
            />
            <span
              className="h-3 w-3 rounded-full"
              style={{ backgroundColor: resolved.accent }}
            />
          </div>
        </div>
      </div>

      {showImage ? (
        <img
          ref={imgRef}
          src={previewUrl!}
          alt={fallbackLabel}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setImgLoaded(true)}
          onError={() => {
            setImgFailed(true);
            setImgLoaded(false);
          }}
          className={`absolute inset-0 z-[1] h-full w-full object-cover object-top transition-all duration-300 group-hover:scale-[1.02] ${
            imgLoaded ? "opacity-100" : "opacity-0"
          }`}
        />
      ) : null}

      {topRight ? (
        <div className="pointer-events-none absolute top-2.5 right-2.5 z-10 flex items-center gap-1">
          {topRight}
        </div>
      ) : null}
      {bottomLeft ? (
        <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-10 flex items-center gap-1">
          {bottomLeft}
        </div>
      ) : null}
      {onPreviewClick ? (
        <button
          type="button"
          onClick={onPreviewClick}
          aria-label={`预览 ${fallbackLabel}`}
          className="absolute inset-0 z-[5] flex cursor-pointer items-end justify-end p-2.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="inline-flex items-center gap-1 rounded-md border border-foreground/15 bg-background/85 px-2 py-1 text-[10px] font-medium text-foreground shadow-sm backdrop-blur-md">
            <Icon name="Maximize2" className="size-3" aria-hidden="true" />
            详情
          </span>
        </button>
      ) : null}
    </div>
  );
}
