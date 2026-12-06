import { useMemo } from "react";
import { Badge } from "@bb-ui/badge";
import { contrastRatio, deriveVariantTokens } from "../lib/theme-engine.ts";
import type { ThemeVariant, VariantThemeConfig } from "../lib/types.ts";

interface ThemeMiniPreviewProps {
  variant: ThemeVariant;
  config: VariantThemeConfig;
  presetLabel: string;
}

export function ThemeMiniPreview({
  variant,
  config,
  presetLabel,
}: ThemeMiniPreviewProps) {
  const derived = useMemo(
    () => deriveVariantTokens(config, variant),
    [config, variant],
  );
  const v = derived.cssVars;
  const textContrast = useMemo(
    () => contrastRatio(v["--ink"], v["--canvas"]),
    [v],
  );
  const contrastGrade =
    textContrast >= 7 ? "AAA" : textContrast >= 4.5 ? "AA" : "低对比";

  const submitBg = derived.submitActionOverride?.bg ?? v["--ink"];
  const submitFg = derived.submitActionOverride?.fg ?? v["--canvas"];

  return (
    <div
      className="overflow-hidden rounded-xl border border-border"
      style={{
        backgroundColor: v["--canvas"],
        color: v["--ink"],
        fontFamily: v["--font-sans"],
      }}
      data-testid="chatgpt-skin-mini-preview"
    >
      {/* Top strip */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
        style={{
          borderBottom: `1px solid ${v["--border"]}`,
          backgroundColor: v["--sidebar"],
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-block size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: v["--primary"] }}
          />
          <span className="truncate font-medium" style={{ color: v["--ink"] }}>
            {presetLabel}
          </span>
          <span
            className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: v["--state-hover"],
              color: v["--ink"],
            }}
          >
            {variant === "light" ? "Light" : "Dark"} · 对比度 {config.contrast}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge
            variant="outline"
            className="h-5 px-1.5 text-[10px] font-mono"
            style={{
              borderColor: v["--border"],
              color: v["--ink"],
              backgroundColor: v["--card"],
            }}
          >
            {textContrast.toFixed(1)}:1 {contrastGrade}
          </Badge>
        </div>
      </div>

      {/* Simulated BB workbench */}
      <div className="grid grid-cols-[120px_minmax(0,1fr)] sm:grid-cols-[150px_minmax(0,1fr)]">
        {/* Mini sidebar */}
        <div
          className="flex flex-col gap-1.5 p-2.5"
          style={{
            backgroundColor: v["--sidebar"],
            borderRight: `1px solid ${v["--border"]}`,
          }}
        >
          <div
            className="rounded-md px-2 py-1 text-[11px] font-medium"
            style={{
              backgroundColor: v["--sidebar-accent"],
              color: v["--ink"],
            }}
          >
            Active thread
          </div>
          <div
            className="rounded-md px-2 py-1 text-[11px]"
            style={{ color: v["--muted-foreground"] }}
          >
            Feature review
          </div>
          <div
            className="mt-auto flex items-center gap-1.5 pt-2 text-[10px]"
            style={{ fontFamily: v["--font-mono"] }}
          >
            <span style={{ color: v["--diff-added"] }}>+42</span>
            <span style={{ color: v["--diff-removed"] }}>-11</span>
            <span
              className="ml-auto inline-block size-2 rounded-full"
              style={{ backgroundColor: v["--pr-merged"] }}
            />
          </div>
        </div>

        {/* Mini chat + composer */}
        <div className="flex flex-col justify-between gap-2.5 p-3">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div
                className="rounded-lg px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: v["--card"],
                  border: `1px solid ${v["--border"]}`,
                  color: v["--ink"],
                }}
              >
                <span className="font-medium">Assistant</span>
                <span
                  className="ml-1.5"
                  style={{ color: v["--muted-foreground"] }}
                >
                  surface &amp; accent tokens live preview
                </span>
              </div>
              <span
                className="shrink-0 rounded-md px-2 py-1 text-[10px] font-medium"
                style={{
                  backgroundColor: v["--primary"],
                  color: v["--primary-foreground"],
                }}
              >
                Accent
              </span>
            </div>

            {/* Mini code block */}
            <div
              className="rounded-md px-2.5 py-1.5 text-[10px] leading-relaxed"
              style={{
                backgroundColor: v["--surface-recessed"],
                border: `1px solid ${v["--border"]}`,
                fontFamily: v["--font-mono"],
              }}
            >
              <span style={{ color: derived.codeHighlightVars["--sh-keyword"] }}>
                const{" "}
              </span>
              <span style={{ color: v["--ink"] }}>theme</span>
              <span style={{ color: v["--subtle-foreground"] }}> = </span>
              <span style={{ color: derived.codeHighlightVars["--sh-string"] }}>
                "{config.presetId}"
              </span>
              <span style={{ color: derived.codeHighlightVars["--sh-comment"] }}>
                {" // "}{config.opaqueWindows ? "opaque" : "frosted"}
              </span>
            </div>
          </div>

          {/* Mini promptbox */}
          <div
            className="flex items-center justify-between gap-2 rounded-2xl px-2.5 py-1.5"
            style={{
              backgroundColor: v["--chatgpt-composer"],
              border: `1px solid ${v["--border"]}`,
              backdropFilter: config.opaqueWindows ? "none" : "blur(12px)",
            }}
          >
            <span
              className="truncate text-[11px]"
              style={{ color: v["--subtle-foreground"] }}
            >
              Ask anything in BB...
            </span>
            <span
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
              style={{
                backgroundColor: submitBg,
                color: submitFg,
              }}
            >
              ↑
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
