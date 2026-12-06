export type ThemeVariant = "light" | "dark";

export type AccountAccentId =
  | "default"
  | "blue"
  | "green"
  | "yellow"
  | "pink"
  | "orange"
  | "purple"
  | "black";

export type PresetThemeId =
  | "codex"
  | "absolutely"
  | "ayu"
  | "catppuccin"
  | "dracula"
  | "everforest"
  | "github"
  | "gruvbox"
  | "linear"
  | "lobster"
  | "material"
  | "matrix"
  | "monokai"
  | "night-owl"
  | "nord"
  | "notion"
  | "og"
  | "one"
  | "oscurange"
  | "proof"
  | "raycast"
  | "rose-pine"
  | "sentry"
  | "solarized"
  | "temple"
  | "tokyo-night"
  | "vercel"
  | "vscode-plus"
  | "xcode";

export interface ThemeSemanticColors {
  diffAdded: string;
  diffRemoved: string;
  skill: string;
}

export interface ThemeFonts {
  ui: string | null;
  code: string | null;
}

export interface ThemePalette6 {
  blue: string;
  green: string;
  orange: string;
  purple: string;
  red: string;
  yellow: string;
}

export interface PresetVariantSpec {
  surface: string;
  ink: string;
  accent: string;
  contrast?: number;
  opaqueWindows?: boolean;
  fonts?: {
    ui?: string | null;
    code?: string | null;
    content?: string | null;
  };
  semanticColors?: Partial<ThemeSemanticColors>;
  palette?: ThemePalette6;
}

export interface OfficialPresetDefinition {
  id: PresetThemeId;
  label: string;
  variants: readonly ThemeVariant[];
  light?: PresetVariantSpec;
  dark?: PresetVariantSpec;
}

export interface VariantThemeConfig {
  /** Official preset id, or "custom" when detached from a preset. */
  presetId: string;
  /** When presetId === "codex", allows picking one of ChatGPT's 8 named accents. */
  accentSource: "chatgpt" | "custom";
  accountAccent: AccountAccentId;
  surface: string;
  ink: string;
  accent: string;
  /** 0..100 contrast dial (ChatGPT defaults: 45 light, 60 dark). */
  contrast: number;
  opaqueWindows: boolean;
  semanticColors: ThemeSemanticColors;
  fonts: ThemeFonts;
  /** Optional 6-color syntax/semantic palette carried by rich presets. */
  palette?: ThemePalette6;
}

export interface SavedCustomTheme {
  id: string;
  name: string;
  variant: ThemeVariant;
  theme: VariantThemeConfig;
  updatedAt: number;
}

export interface ChatgptSkinConfig {
  version: 1;
  light: VariantThemeConfig;
  dark: VariantThemeConfig;
  customThemes: SavedCustomTheme[];
  updatedAt: number;
}
