import { useEffect, useRef, useState } from "react";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Slider } from "@bb-ui/slider";
import { Textarea } from "@bb-ui/textarea";
import { isSafeBackdropDataUri } from "../lib/domain/css-sanitizer.ts";
import type { AtmospherePackV1 } from "../lib/domain/pack-schema.ts";
import { BUILTIN_SVG_SCENES } from "../lib/domain/veil-css.ts";
import { verifyCustomGlslInSandbox } from "../lib/runtime/bridge.ts";

interface BackdropLayerTabProps {
  pack: AtmospherePackV1;
  onPatchPack: (updater: (current: AtmospherePackV1) => AtmospherePackV1) => void;
}

const SHADER_PRESETS = ["aurora", "flow", "nebula", "waves", "silk", "contours", "custom"] as const;
const TEXTURE_FILTERS = ["scanlines", "dither", "halftone", "ascii", "haze"] as const;
const SVG_SCENES = ["evergreen", "hanami", "rainlight", "laserdisc"] as const;
const DEFAULT_GLSL_DRAFT = `vec3 scene(vec2 uv, vec2 p) {\n  return mix(u_canvas, ramp(uv.x + 0.1 * sin(u_time)), 0.45);\n}`;
const DEFAULT_IMAGE_URI = BUILTIN_SVG_SCENES.evergreen!;

export function BackdropLayerTab({ pack, onPatchPack }: BackdropLayerTabProps) {
  const backdrop = pack.layers.backdrop;
  const prevPackIdRef = useRef(pack.id);
  const [glslDraft, setGlslDraft] = useState(
    backdrop.kind === "shader" && backdrop.customGlsl ? backdrop.customGlsl : DEFAULT_GLSL_DRAFT,
  );
  const [glslCheck, setGlslCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [imageDraft, setImageDraft] = useState(
    backdrop.kind === "image" ? backdrop.value : DEFAULT_IMAGE_URI,
  );
  const [imageError, setImageError] = useState<string | null>(null);

  useEffect(() => {
    const prevId = prevPackIdRef.current;
    prevPackIdRef.current = pack.id;
    // Do not reset live drafts when editing a built-in pack forks it to `custom-<id>`.
    if (pack.id === prevId || pack.id === `custom-${prevId}`) return;
    const b = pack.layers.backdrop;
    setGlslDraft(b.kind === "shader" && b.customGlsl ? b.customGlsl : DEFAULT_GLSL_DRAFT);
    setGlslCheck(null);
    setImageDraft(b.kind === "image" ? b.value : DEFAULT_IMAGE_URI);
    setImageError(null);
  }, [pack.id, pack.layers.backdrop]);

  const handleVerifyGlsl = () => {
    const res = verifyCustomGlslInSandbox(glslDraft);
    setGlslCheck(
      res.ok
        ? { ok: true, text: `编译通过（方言：${res.dialect}）` }
        : { ok: false, text: res.error },
    );
  };

  const handleApplyCustomGlsl = () => {
    const res = verifyCustomGlslInSandbox(glslDraft);
    if (!res.ok) {
      setGlslCheck({ ok: false, text: res.error });
      return;
    }
    const dialect =
      res.dialect === "shadertoy" || res.dialect === "ambient" ? res.dialect : "atmosphere";
    setGlslCheck({ ok: true, text: `已应用自定义 Shader（${dialect}）` });
    onPatchPack((cur) => ({
      ...cur,
      layers: {
        ...cur.layers,
        backdrop: {
          kind: "shader",
          dialect,
          preset: "custom",
          customGlsl: glslDraft,
          intensity: cur.layers.backdrop.kind === "shader" ? cur.layers.backdrop.intensity : 0.45,
          speed: cur.layers.backdrop.kind === "shader" ? cur.layers.backdrop.speed : 0.6,
          tintMode: "theme-auto",
          customColors: null,
        },
      },
    }));
  };

  const handleApplyImageUri = () => {
    if (!isSafeBackdropDataUri(imageDraft, false)) {
      setImageError("仅支持安全的 data:image/*（png/webp/jpeg/avif/svg+xml）内联 URI，禁止外链或引号/换行。");
      return;
    }
    setImageError(null);
    onPatchPack((cur) => ({
      ...cur,
      layers: {
        ...cur.layers,
        backdrop: {
          kind: "image",
          source: "data-uri",
          value: imageDraft.trim(),
          fit: cur.layers.backdrop.kind === "image" ? cur.layers.backdrop.fit : "cover",
          opacity: cur.layers.backdrop.kind === "image" ? cur.layers.backdrop.opacity : 0.55,
          blurPx: cur.layers.backdrop.kind === "image" ? cur.layers.backdrop.blurPx : 0,
        },
      },
    }));
  };

  return (
    <div className="flex flex-col gap-3 pt-3">
      <div className="flex flex-wrap gap-1.5">
        {(["none", "shader", "gradient", "image", "svg", "texture"] as const).map((kind) => (
          <Button
            key={kind}
            size="sm"
            variant={backdrop.kind === kind ? "default" : "outline"}
            onClick={() =>
              onPatchPack((cur) => {
                let nextBackdrop: AtmospherePackV1["layers"]["backdrop"];
                if (kind === "none") nextBackdrop = { kind: "none" };
                else if (kind === "shader") {
                  nextBackdrop = {
                    kind: "shader",
                    dialect: "atmosphere",
                    preset: "aurora",
                    customGlsl: null,
                    intensity: 0.82,
                    speed: 0.5,
                    tintMode: "theme-auto",
                    customColors: null,
                  };
                } else if (kind === "gradient") {
                  nextBackdrop = {
                    kind: "gradient",
                    colors: ["#172554", "#312e81", "#0f172a"],
                    angleDeg: 135,
                    animate: true,
                    opacity: 0.55,
                  };
                } else if (kind === "image") {
                  nextBackdrop = {
                    kind: "image",
                    source: "data-uri",
                    value: isSafeBackdropDataUri(imageDraft, false)
                      ? imageDraft.trim()
                      : DEFAULT_IMAGE_URI,
                    fit: "cover",
                    opacity: 0.55,
                    blurPx: 0,
                  };
                } else if (kind === "svg") {
                  nextBackdrop = {
                    kind: "svg",
                    scene: "hanami",
                    customSvgDataUri: null,
                    opacity: 0.55,
                  };
                } else {
                  nextBackdrop = { kind: "texture", filter: "scanlines", opacity: 0.24 };
                }
                return { ...cur, layers: { ...cur.layers, backdrop: nextBackdrop } };
              })
            }
          >
            {kind}
          </Button>
        ))}
      </div>

      {backdrop.kind === "shader" ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            {SHADER_PRESETS.map((preset) => (
              <Button
                key={preset}
                size="sm"
                variant={backdrop.preset === preset ? "default" : "outline"}
                onClick={() =>
                  onPatchPack((cur) => ({
                    ...cur,
                    layers: {
                      ...cur.layers,
                      backdrop:
                        cur.layers.backdrop.kind === "shader"
                          ? { ...cur.layers.backdrop, preset }
                          : cur.layers.backdrop,
                    },
                  }))
                }
              >
                {preset}
              </Button>
            ))}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <Label>可见强度</Label>
              <span className="tabular-nums text-muted-foreground">
                {Math.round(backdrop.intensity * 100)}%
              </span>
            </div>
            <Slider
              min={0.05}
              max={1}
              step={0.05}
              value={[backdrop.intensity]}
              onValueChange={([val]) =>
                onPatchPack((cur) => ({
                  ...cur,
                  layers: {
                    ...cur.layers,
                    backdrop:
                      cur.layers.backdrop.kind === "shader"
                        ? { ...cur.layers.backdrop, intensity: val ?? 0.4 }
                        : cur.layers.backdrop,
                  },
                }))
              }
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs">
              <Label>流动速度</Label>
              <span className="tabular-nums text-muted-foreground">
                {backdrop.speed.toFixed(2)}×
              </span>
            </div>
            <Slider
              min={0}
              max={2}
              step={0.05}
              value={[backdrop.speed]}
              onValueChange={([val]) =>
                onPatchPack((cur) => ({
                  ...cur,
                  layers: {
                    ...cur.layers,
                    backdrop:
                      cur.layers.backdrop.kind === "shader"
                        ? { ...cur.layers.backdrop, speed: val ?? 0.5 }
                        : cur.layers.backdrop,
                  },
                }))
              }
            />
          </div>

          {backdrop.preset === "custom" ? (
            <div className="flex flex-col gap-2 rounded-md border border-border p-2.5">
              <Label htmlFor="atmo-custom-glsl" className="text-xs">
                自定义 GLSL（支持 Atmosphere `main()` / Shadertoy `mainImage` / Ambient `scene(uv, p)`）
              </Label>
              <Textarea
                id="atmo-custom-glsl"
                value={glslDraft}
                onChange={(e) => {
                  setGlslDraft(e.target.value);
                  setGlslCheck(null);
                }}
                rows={5}
                className="font-mono text-xs"
              />
              {glslCheck ? (
                <div className={`text-xs ${glslCheck.ok ? "text-muted-foreground" : "text-destructive"}`}>
                  {glslCheck.text}
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={handleVerifyGlsl}>
                  验证编译
                </Button>
                <Button size="sm" disabled={!glslCheck?.ok} onClick={handleApplyCustomGlsl}>
                  保存并应用
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {backdrop.kind === "image" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="atmo-image-uri" className="text-xs">
            壁纸 Data URI（仅允许内联 data:image/*）
          </Label>
          <div className="flex gap-2">
            <Input
              id="atmo-image-uri"
              value={imageDraft}
              onChange={(e) => setImageDraft(e.target.value)}
              className="h-8 font-mono text-xs"
            />
            <Button size="sm" variant="secondary" onClick={handleApplyImageUri}>
              应用壁纸
            </Button>
          </div>
          {imageError ? <div className="text-xs text-destructive">{imageError}</div> : null}
        </div>
      ) : null}

      {backdrop.kind === "svg" ? (
        <div className="flex flex-wrap gap-1.5">
          {SVG_SCENES.map((scene) => (
            <Button
              key={scene}
              size="sm"
              variant={backdrop.scene === scene ? "default" : "outline"}
              onClick={() =>
                onPatchPack((cur) => ({
                  ...cur,
                  layers: {
                    ...cur.layers,
                    backdrop:
                      cur.layers.backdrop.kind === "svg"
                        ? { ...cur.layers.backdrop, scene }
                        : cur.layers.backdrop,
                  },
                }))
              }
            >
              {scene}
            </Button>
          ))}
        </div>
      ) : null}

      {backdrop.kind === "texture" ? (
        <div className="flex flex-wrap gap-1.5">
          {TEXTURE_FILTERS.map((filter) => (
            <Button
              key={filter}
              size="sm"
              variant={backdrop.filter === filter ? "default" : "outline"}
              onClick={() =>
                onPatchPack((cur) => ({
                  ...cur,
                  layers: {
                    ...cur.layers,
                    backdrop:
                      cur.layers.backdrop.kind === "texture"
                        ? { ...cur.layers.backdrop, filter }
                        : cur.layers.backdrop,
                  },
                }))
              }
            >
              {filter}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
