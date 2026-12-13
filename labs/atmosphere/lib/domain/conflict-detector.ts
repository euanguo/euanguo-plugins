import type { FxSlotId } from "./pack-schema.ts";

export interface InstalledPluginSummary {
  id: string;
  name: string | null;
  enabled: boolean;
}

export interface FxPluginConflict {
  pluginId: string;
  pluginName: string;
  slot: FxSlotId;
  severity: "warn";
  recommendation: string;
}

const KNOWN_VISUAL_PLUGIN_SLOTS: Readonly<Record<string, readonly FxSlotId[]>> = {
  ambient: ["backdrop", "frost"],
  glass: ["backdrop", "frost"],
  "theme-glass": ["frost"],
  haze: ["backdrop", "frost"],
  aura: ["backdrop"],
  "aura-motion": ["backdrop", "frost"],
  "prism-frame": ["frame"],
  calm: ["composerFx"],
  "gone-fishing": ["composerFx"],
  "zen-koi": ["composerFx"],
  breathe: ["composerFx"],
};

export function detectVisualPluginConflicts(
  installed: readonly InstalledPluginSummary[],
  activeSlots: ReadonlySet<FxSlotId>,
): FxPluginConflict[] {
  const conflicts: FxPluginConflict[] = [];
  for (const plugin of installed) {
    if (!plugin.enabled) continue;
    const claimedSlots = KNOWN_VISUAL_PLUGIN_SLOTS[plugin.id];
    if (!claimedSlots) continue;
    for (const slot of claimedSlots) {
      if (!activeSlots.has(slot)) continue;
      conflicts.push({
        pluginId: plugin.id,
        pluginName: plugin.name ?? plugin.id,
        slot,
        severity: "warn",
        recommendation: `Pause Atmosphere "${slot}" slot or disable "${plugin.name ?? plugin.id}" to prevent DOM/GPU overlap.`,
      });
    }
  }
  return conflicts;
}
