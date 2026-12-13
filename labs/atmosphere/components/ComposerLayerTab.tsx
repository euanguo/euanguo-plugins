import { Button } from "@bb-ui/button";
import { Label } from "@bb-ui/label";
import { Switch } from "@bb-ui/switch";
import type {
  AtmospherePackV1,
  CaretInteractionStrength,
  ParticlePreset,
} from "../lib/domain/pack-schema.ts";

interface ComposerLayerTabProps {
  pack: AtmospherePackV1;
  onPatchPack: (updater: (current: AtmospherePackV1) => AtmospherePackV1) => void;
}

const PRESET_OPTIONS: ReadonlyArray<{ id: ParticlePreset; label: string }> = [
  { id: "snow", label: "降雪 Snow" },
  { id: "sakura", label: "落樱 Sakura" },
  { id: "rain", label: "细雨 Rain" },
  { id: "firefly", label: "萤火 Firefly" },
  { id: "embers", label: "余烬 Embers" },
];

const DENSITY_OPTIONS = [
  { id: "light" as const, label: "轻盈" },
  { id: "gentle" as const, label: "适中" },
  { id: "heavy" as const, label: "丰沛" },
];

const EDGE_OPTIONS = [
  { id: "none" as const, label: "无" },
  { id: "frost" as const, label: "霜边" },
  { id: "bloom" as const, label: "柔光" },
  { id: "dew" as const, label: "水露" },
  { id: "glow" as const, label: "主题辉光" },
];

const CARET_OPTIONS: ReadonlyArray<{ id: CaretInteractionStrength; label: string }> = [
  { id: "off", label: "关闭" },
  { id: "gentle", label: "轻柔" },
  { id: "normal", label: "标准" },
  { id: "strong", label: "强烈" },
];

export function ComposerLayerTab({ pack, onPatchPack }: ComposerLayerTabProps) {
  const fx = pack.layers.composerFx;
  const enabled = fx.kind === "particles";

  const toggleEnabled = (nextEnabled: boolean) => {
    onPatchPack((cur) => ({
      ...cur,
      layers: {
        ...cur.layers,
        composerFx: nextEnabled
          ? {
              kind: "particles",
              preset: "snow",
              density: "gentle",
              surfaceAccumulation: true,
              edgeOverlay: "frost",
              caretInteraction: "normal",
            }
          : { kind: "none" },
      },
    }));
  };

  const patchParticles = (
    patch: Partial<Extract<AtmospherePackV1["layers"]["composerFx"], { kind: "particles" }>>,
  ) => {
    onPatchPack((cur) => {
      if (cur.layers.composerFx.kind !== "particles") return cur;
      return {
        ...cur,
        layers: {
          ...cur.layers,
          composerFx: {
            ...cur.layers.composerFx,
            ...patch,
          },
        },
      };
    });
  };

  return (
    <div className="flex flex-col gap-3 pt-3">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="atmo-composer-particles-toggle" className="text-xs">
          启用输入框前景粒子（移动端与减少动态偏好自动关闭）
        </Label>
        <Switch
          id="atmo-composer-particles-toggle"
          checked={enabled}
          onCheckedChange={toggleEnabled}
        />
      </div>

      {fx.kind === "particles" ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">粒子氛围预设</Label>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  size="sm"
                  variant={fx.preset === opt.id ? "default" : "outline"}
                  onClick={() => patchParticles({ preset: opt.id })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">粒子密度</Label>
            <div className="flex flex-wrap gap-1.5">
              {DENSITY_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  size="sm"
                  variant={fx.density === opt.id ? "default" : "outline"}
                  onClick={() => patchParticles({ density: opt.id })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="atmo-composer-accum-toggle" className="text-xs">
              输入框圆角顶缘积聚（适用于降雪 / 落樱）
            </Label>
            <Switch
              id="atmo-composer-accum-toggle"
              checked={fx.surfaceAccumulation}
              onCheckedChange={(surfaceAccumulation) =>
                patchParticles({ surfaceAccumulation })
              }
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">顶角边缘覆盖层</Label>
            <div className="flex flex-wrap gap-1.5">
              {EDGE_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  size="sm"
                  variant={fx.edgeOverlay === opt.id ? "default" : "outline"}
                  onClick={() => patchParticles({ edgeOverlay: opt.id })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">打字光标交互冲量（自动兼容中文输入法）</Label>
            <div className="flex flex-wrap gap-1.5">
              {CARET_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  size="sm"
                  variant={fx.caretInteraction === opt.id ? "default" : "outline"}
                  onClick={() => patchParticles({ caretInteraction: opt.id })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">
          当前已关闭输入框前景粒子，聊天与输入区域保持零画布开销。
        </span>
      )}
    </div>
  );
}
