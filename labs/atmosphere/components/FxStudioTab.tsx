import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import type { FxPluginConflict } from "../lib/domain/conflict-detector.ts";
import type {
  AtmosphereConfig,
  AtmospherePackV1,
  FxSlotId,
} from "../lib/domain/pack-schema.ts";
import { LayerControls } from "./LayerControls.tsx";

interface FxStudioTabProps {
  readonly config: AtmosphereConfig;
  readonly activePack: AtmospherePackV1;
  readonly conflicts: readonly FxPluginConflict[];
  readonly busy: boolean;
  readonly onSetYieldSlot: (slot: FxSlotId, yielded: boolean) => void;
  readonly onPatchPack: (updater: (current: AtmospherePackV1) => AtmospherePackV1) => void;
}

export function FxStudioTab({
  config,
  activePack,
  conflicts,
  busy,
  onSetYieldSlot,
  onPatchPack,
}: FxStudioTabProps) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <CardTitle className="text-sm">可选视觉叠加层微调</CardTitle>
            <CardDescription className="text-xs">
              作用于当前主题「{activePack.name}」。默认全部关闭，仅在你主动开启毛玻璃、着色器背景、边框流光或输入框粒子时介入渲染。
            </CardDescription>
          </div>
          {conflicts.length > 0 ? (
            <Badge variant="outline" className="text-xs">
              检测到 {conflicts.length} 项同槽位插件冲突
            </Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {conflicts.length > 0 ? (
          <div className="flex flex-col gap-2 rounded-md border border-border/80 bg-muted/40 p-3">
            <span className="text-xs font-medium">视觉槽位冲突协商</span>
            {conflicts.map((item) => (
              <div
                key={`${item.pluginId}:${item.slot}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span className="text-muted-foreground">
                  {item.pluginName} 占用了 {item.slot} 槽位：{item.recommendation}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onSetYieldSlot(item.slot, true)}
                >
                  让出 {item.slot}
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {config.yieldedSlots.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>已主动让出的槽位：</span>
            {config.yieldedSlots.map((slot) => (
              <Button
                key={slot}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onSetYieldSlot(slot, false)}
              >
                恢复 {slot}
              </Button>
            ))}
          </div>
        ) : null}

        <LayerControls
          pack={activePack}
          onPatchPack={onPatchPack}
        />
      </CardContent>
    </Card>
  );
}
