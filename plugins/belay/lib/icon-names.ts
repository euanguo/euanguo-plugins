/**
 * Icon names registered by Belay, kept free of React so any layer can share them.
 */

export const BELAY_ICON_NAMES = {
  mark: "belay-mark",
  node: "belay-node",
  play: "belay-play",
  stop: "belay-stop",
  sparkles: "belay-sparkles",
  gate: "belay-gate",
  retry: "belay-retry",
  shield: "belay-shield",
  save: "belay-save",
} as const;

export type BelayIconName = (typeof BELAY_ICON_NAMES)[keyof typeof BELAY_ICON_NAMES];

export const BELAY_MARK_ICON: BelayIconName = BELAY_ICON_NAMES.mark;
export const BELAY_NODE_ICON: BelayIconName = BELAY_ICON_NAMES.node;
export const BELAY_PLAY_ICON: BelayIconName = BELAY_ICON_NAMES.play;
export const BELAY_STOP_ICON: BelayIconName = BELAY_ICON_NAMES.stop;
export const BELAY_SPARKLES_ICON: BelayIconName = BELAY_ICON_NAMES.sparkles;
export const BELAY_GATE_ICON: BelayIconName = BELAY_ICON_NAMES.gate;
export const BELAY_RETRY_ICON: BelayIconName = BELAY_ICON_NAMES.retry;
export const BELAY_SHIELD_ICON: BelayIconName = BELAY_ICON_NAMES.shield;
export const BELAY_SAVE_ICON: BelayIconName = BELAY_ICON_NAMES.save;
