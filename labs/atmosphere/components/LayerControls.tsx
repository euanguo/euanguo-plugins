import { Button } from "@bb-ui/button";
import { Label } from "@bb-ui/label";
import { Slider } from "@bb-ui/slider";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import type { AtmospherePackV1 } from "../lib/domain/pack-schema.ts";
import { BackdropLayerTab } from "./BackdropLayerTab.tsx";
import { ComposerLayerTab } from "./ComposerLayerTab.tsx";

interface LayerControlsProps {
  pack: AtmospherePackV1;
  onPatchPack: (updater: (current: AtmospherePackV1) => AtmospherePackV1) => void;
}

export function LayerControls({ pack, onPatchPack }: LayerControlsProps) {
  const frost = pack.layers.frost;
  const frame = pack.layers.frame;

  const frostOpacityFields = [
    { key: "canvasOpacity" as const, label: "对话画布不透明度", min: 0.58 },
    { key: "sidebarOpacity" as const, label: "侧边栏不透明度", min: 0.58 },
    { key: "composerOpacity" as const, label: "输入框不透明度", min: 0.8 },
    { key: "popoverOpacity" as const, label: "弹窗/浮层不透明度", min: 0.88 },
  ];

  return (
    <Tabs defaultValue="backdrop" className="w-full">
      <TabsList className="grid min-h-8 h-auto w-full grid-cols-4">
        <TabsTrigger value="backdrop">背景</TabsTrigger>
        <TabsTrigger value="frost">玻璃</TabsTrigger>
        <TabsTrigger value="frame">边框</TabsTrigger>
        <TabsTrigger value="composerFx">输入框</TabsTrigger>
      </TabsList>

      <TabsContent value="backdrop">
        <BackdropLayerTab pack={pack} onPatchPack={onPatchPack} />
      </TabsContent>

      <TabsContent value="frost" className="flex flex-col gap-3 pt-3">
        <div className="flex items-center justify-between">
          <Label htmlFor="atmo-frost-toggle" className="text-xs">
            启用磨砂透底（移动端与减少透明偏好自动锁回不透明）
          </Label>
          <Switch
            id="atmo-frost-toggle"
            checked={frost.enabled}
            onCheckedChange={(enabled) =>
              onPatchPack((cur) => ({
                ...cur,
                layers: { ...cur.layers, frost: { ...cur.layers.frost, enabled } },
              }))
            }
          />
        </div>

        {frost.enabled ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <Label>背景透出度</Label>
                <span className="tabular-nums text-muted-foreground">
                  {Math.round(frost.showThrough * 100)}%
                </span>
              </div>
              <Slider
                min={0}
                max={0.85}
                step={0.05}
                value={[frost.showThrough]}
                onValueChange={([val]) =>
                  onPatchPack((cur) => ({
                    ...cur,
                    layers: {
                      ...cur.layers,
                      frost: { ...cur.layers.frost, showThrough: val ?? 0.35 },
                    },
                  }))
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <Label>毛玻璃模糊半径</Label>
                <span className="tabular-nums text-muted-foreground">{frost.blurPx}px</span>
              </div>
              <Slider
                min={0}
                max={28}
                step={1}
                value={[frost.blurPx]}
                onValueChange={([val]) =>
                  onPatchPack((cur) => ({
                    ...cur,
                    layers: {
                      ...cur.layers,
                      frost: { ...cur.layers.frost, blurPx: Math.round(val ?? 12) },
                    },
                  }))
                }
              />
            </div>

            {frostOpacityFields.map(({ key, label, min }) => (
              <div key={key} className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs">
                  <Label>{label}</Label>
                  <span className="tabular-nums text-muted-foreground">
                    {Math.round(frost[key] * 100)}%
                  </span>
                </div>
                <Slider
                  min={min}
                  max={1}
                  step={0.02}
                  value={[frost[key]]}
                  onValueChange={([val]) =>
                    onPatchPack((cur) => ({
                      ...cur,
                      layers: {
                        ...cur.layers,
                        frost: { ...cur.layers.frost, [key]: val ?? frost[key] },
                      },
                    }))
                  }
                />
              </div>
            ))}
          </div>
        ) : null}
      </TabsContent>

      <TabsContent value="frame" className="flex flex-col gap-3 pt-3">
        <div className="flex items-center justify-between">
          <Label htmlFor="atmo-sheen-toggle" className="text-xs">
            窗口外框柔和流光（Frame Sheen）
          </Label>
          <Switch
            id="atmo-sheen-toggle"
            checked={frame.sheen.enabled}
            onCheckedChange={(enabled) =>
              onPatchPack((cur) => ({
                ...cur,
                layers: {
                  ...cur.layers,
                  frame: {
                    ...cur.layers.frame,
                    sheen: { ...cur.layers.frame.sheen, enabled },
                  },
                },
              }))
            }
          />
        </div>

        {frame.sheen.enabled ? (
          <div className="flex flex-wrap gap-1.5">
            {(["still", "slow", "flowing"] as const).map((motion) => (
              <Button
                key={motion}
                size="sm"
                variant={frame.sheen.motion === motion ? "default" : "outline"}
                onClick={() =>
                  onPatchPack((cur) => ({
                    ...cur,
                    layers: {
                      ...cur.layers,
                      frame: {
                        ...cur.layers.frame,
                        sheen: { ...cur.layers.frame.sheen, motion },
                      },
                    },
                  }))
                }
              >
                {motion}
              </Button>
            ))}
          </div>
        ) : null}

        <div className="flex items-center justify-between">
          <Label htmlFor="atmo-rim-toggle" className="text-xs">
            Agent 状态响应边框（Streaming / Waiting / Error）
          </Label>
          <Switch
            id="atmo-rim-toggle"
            checked={frame.agentRim.enabled}
            onCheckedChange={(enabled) =>
              onPatchPack((cur) => ({
                ...cur,
                layers: {
                  ...cur.layers,
                  frame: {
                    ...cur.layers.frame,
                    agentRim: { ...cur.layers.frame.agentRim, enabled },
                  },
                },
              }))
            }
          />
        </div>

        {frame.agentRim.enabled ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs">
              <Label>流光边框透明度</Label>
              <span className="tabular-nums text-muted-foreground">
                {Math.round(frame.agentRim.opacity * 100)}%
              </span>
            </div>
            <Slider
              min={0.1}
              max={1}
              step={0.05}
              value={[frame.agentRim.opacity]}
              onValueChange={([val]) =>
                onPatchPack((cur) => ({
                  ...cur,
                  layers: {
                    ...cur.layers,
                    frame: {
                      ...cur.layers.frame,
                      agentRim: { ...cur.layers.frame.agentRim, opacity: val ?? 0.75 },
                    },
                  },
                }))
              }
            />
          </div>
        ) : null}
      </TabsContent>

      <TabsContent value="composerFx">
        <ComposerLayerTab pack={pack} onPatchPack={onPatchPack} />
      </TabsContent>
    </Tabs>
  );
}
