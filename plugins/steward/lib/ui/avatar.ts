import type { StewardAvatarSpec } from "../domain/types.ts";

export {
  buildSymbolAvatarPatch,
  coerceDotcraftAppearance,
  normalizeStewardAvatarSpec,
  type AvatarNormalizationFallback,
  type SymbolAvatarPatchFallback,
  type SymbolAvatarPatchInput,
} from "./avatar-spec.ts";

export interface StewardTonePreset {
  readonly id: string;
  readonly label: string;
  readonly avatarClass: string;
  readonly bandClass: string;
  readonly swatchClass: string;
}

export const STEWARD_TONE_PRESETS: readonly StewardTonePreset[] = [
  {
    id: "blue",
    label: "Sky",
    avatarClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/25",
    bandClass: "from-sky-500/20 via-sky-500/5 to-transparent",
    swatchClass: "bg-sky-500",
  },
  {
    id: "amber",
    label: "Amber",
    avatarClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25",
    bandClass: "from-amber-500/20 via-amber-500/5 to-transparent",
    swatchClass: "bg-amber-500",
  },
  {
    id: "violet",
    label: "Violet",
    avatarClass: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/25",
    bandClass: "from-violet-500/20 via-violet-500/5 to-transparent",
    swatchClass: "bg-violet-500",
  },
  {
    id: "rose",
    label: "Rose",
    avatarClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/25",
    bandClass: "from-rose-500/20 via-rose-500/5 to-transparent",
    swatchClass: "bg-rose-500",
  },
  {
    id: "emerald",
    label: "Emerald",
    avatarClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
    bandClass: "from-emerald-500/20 via-emerald-500/5 to-transparent",
    swatchClass: "bg-emerald-500",
  },
  {
    id: "neutral",
    label: "Slate",
    avatarClass: "bg-muted text-foreground border-border",
    bandClass: "from-muted via-muted/40 to-transparent",
    swatchClass: "bg-muted-foreground",
  },
];

export const STEWARD_AVATAR_GLYPHS = ["ST", "PR", "RL", "RC", "IS", "CS", "AI", "WK", "✦", "◆"] as const;

export function resolveTonePreset(tone: string | undefined): StewardTonePreset {
  return (
    STEWARD_TONE_PRESETS.find((preset) => preset.id === tone) ??
    STEWARD_TONE_PRESETS[0]
  );
}

export function resolveStewardInitials(name: string, avatar?: StewardAvatarSpec): string {
  const glyph = avatar?.glyph?.trim();
  if (glyph) return glyph.slice(0, 2);
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "ST";
}
