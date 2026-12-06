/**
 * Official preset skin tokens and account accent definitions extracted from
 * the ChatGPT desktop application's built-in theme registry (29 presets,
 * 8 named account accents, light & dark base defaults).
 */
import type {
  AccountAccentId,
  ChatgptSkinConfig,
  OfficialPresetDefinition,
  PresetThemeId,
  ThemePalette6,
  ThemeVariant,
  VariantThemeConfig,
} from "./types.ts";

export const DEFAULT_CONTRAST: Record<ThemeVariant, number> = {
  light: 45,
  dark: 60,
};

export const BASE_VARIANT_DEFAULTS: Record<
  ThemeVariant,
  {
    surface: string;
    ink: string;
    accent: string;
    contrast: number;
    opaqueWindows: boolean;
    semanticColors: {
      diffAdded: string;
      diffRemoved: string;
      skill: string;
    };
  }
> = {
  light: {
    surface: "#ffffff",
    ink: "#1a1c1f",
    accent: "#339cff",
    contrast: 45,
    opaqueWindows: false,
    semanticColors: {
      diffAdded: "#00a240",
      diffRemoved: "#ba2623",
      skill: "#924ff7",
    },
  },
  dark: {
    surface: "#181818",
    ink: "#ffffff",
    accent: "#339cff",
    contrast: 60,
    opaqueWindows: false,
    semanticColors: {
      diffAdded: "#40c977",
      diffRemoved: "#fa423e",
      skill: "#ad7bf9",
    },
  },
};

export interface AccountAccentOption {
  id: AccountAccentId;
  label: string;
  swatch: string;
  light: {
    accent: string;
    text: string;
    submitBackground: string;
    submitText: string;
  };
  dark: {
    accent: string;
    text: string;
    submitBackground: string;
    submitText: string;
  };
}

export const ACCOUNT_ACCENT_OPTIONS: readonly AccountAccentOption[] = [
  {
    id: "default",
    label: "Default",
    swatch: "#339cff",
    light: {
      accent: "#339cff",
      text: "#2c67c5",
      submitBackground: "#1a1c1f",
      submitText: "#f6f6f6",
    },
    dark: {
      accent: "#339cff",
      text: "#539af8",
      submitBackground: "#ffffff",
      submitText: "#181818",
    },
  },
  {
    id: "blue",
    label: "Blue",
    swatch: "#3a83f7",
    light: {
      accent: "#3a83f7",
      text: "#2c67c5",
      submitBackground: "#2c67c5",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#3a83f7",
      text: "#63a8f8",
      submitBackground: "#2c67c5",
      submitText: "#ffffff",
    },
  },
  {
    id: "green",
    label: "Green",
    swatch: "#53b559",
    light: {
      accent: "#53b559",
      text: "#3a843f",
      submitBackground: "#3a843f",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#53b559",
      text: "#83d197",
      submitBackground: "#48a04c",
      submitText: "#ffffff",
    },
  },
  {
    id: "yellow",
    label: "Yellow",
    swatch: "#f6c543",
    light: {
      accent: "#f6c543",
      text: "#b8802b",
      submitBackground: "#f6c543",
      submitText: "#000000",
    },
    dark: {
      accent: "#f6c543",
      text: "#f9dc78",
      submitBackground: "#d9a337",
      submitText: "#000000",
    },
  },
  {
    id: "pink",
    label: "Pink",
    swatch: "#f077af",
    light: {
      accent: "#f077af",
      text: "#ab4f7a",
      submitBackground: "#ab4f7a",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#f077af",
      text: "#f8a6c8",
      submitBackground: "#f077af",
      submitText: "#0d0d0d",
    },
  },
  {
    id: "orange",
    label: "Orange",
    swatch: "#ee7c37",
    light: {
      accent: "#ee7c37",
      text: "#ac4f23",
      submitBackground: "#ac4f23",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#ee7c37",
      text: "#f1a275",
      submitBackground: "#d25e28",
      submitText: "#ffffff",
    },
  },
  {
    id: "purple",
    label: "Purple",
    swatch: "#a67df2",
    light: {
      accent: "#8952ee",
      text: "#643cae",
      submitBackground: "#8952ee",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#a67df2",
      text: "#b897f4",
      submitBackground: "#7849d1",
      submitText: "#ffffff",
    },
  },
  {
    id: "black",
    label: "Monochrome",
    swatch: "#1a1c1f",
    light: {
      accent: "#1a1c1f",
      text: "#1a1c1f",
      submitBackground: "#000000",
      submitText: "#ffffff",
    },
    dark: {
      accent: "#e5e5e5",
      text: "#ffffff",
      submitBackground: "#ffffff",
      submitText: "#000000",
    },
  },
];

export const ACCOUNT_ACCENT_MAP: Readonly<Record<AccountAccentId, AccountAccentOption>> =
  Object.fromEntries(
    ACCOUNT_ACCENT_OPTIONS.map((item) => [item.id, item]),
  ) as Record<AccountAccentId, AccountAccentOption>;

/**
 * All 29 official presets shipped in the ChatGPT desktop app, sorted with
 * ChatGPT / Codex first followed alphabetically by display label.
 */
export const OFFICIAL_PRESETS: readonly OfficialPresetDefinition[] = [
  {
    id: "codex",
    label: "ChatGPT Default",
    variants: ["light", "dark"],
    light: {
      surface: "#ffffff",
      ink: "#1a1c1f",
      accent: "#339cff",
      contrast: 45,
      opaqueWindows: false,
      semanticColors: {
        diffAdded: "#00a240",
        diffRemoved: "#ba2623",
        skill: "#924ff7",
      },
    },
    dark: {
      surface: "#181818",
      ink: "#ffffff",
      accent: "#339cff",
      contrast: 60,
      opaqueWindows: false,
      semanticColors: {
        diffAdded: "#40c977",
        diffRemoved: "#fa423e",
        skill: "#ad7bf9",
      },
    },
  },
  {
    id: "absolutely",
    label: "Absolutely",
    variants: ["light", "dark"],
    light: {
      accent: "#cc7d5e",
      ink: "#2d2d2b",
      surface: "#f9f9f7",
      semanticColors: { diffAdded: "#00c853", diffRemoved: "#ff5f38" },
    },
    dark: {
      accent: "#cc7d5e",
      ink: "#f9f9f7",
      surface: "#2d2d2b",
      semanticColors: { diffAdded: "#00c853", diffRemoved: "#ff5f38" },
    },
  },
  {
    id: "ayu",
    label: "Ayu",
    variants: ["dark"],
    dark: {
      accent: "#e6b450",
      ink: "#bfbdb6",
      surface: "#10141c",
      semanticColors: { diffAdded: "#70bf56", diffRemoved: "#f26d78" },
    },
  },
  {
    id: "catppuccin",
    label: "Catppuccin",
    variants: ["light", "dark"],
    light: {
      accent: "#8839ef",
      ink: "#4c4f69",
      surface: "#eff1f5",
      semanticColors: { diffAdded: "#40a02b", diffRemoved: "#d20f39" },
      palette: {
        blue: "#1e66f5",
        green: "#40a02b",
        orange: "#fe640b",
        purple: "#8839ef",
        red: "#d20f39",
        yellow: "#df8e1d",
      },
    },
    dark: {
      accent: "#cba6f7",
      ink: "#cdd6f4",
      surface: "#1e1e2e",
      semanticColors: { diffAdded: "#a6e3a1", diffRemoved: "#f38ba8" },
      palette: {
        blue: "#89b4fa",
        green: "#a6e3a1",
        orange: "#fab387",
        purple: "#cba6f7",
        red: "#f38ba8",
        yellow: "#f9e2af",
      },
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    variants: ["dark"],
    dark: {
      accent: "#ff79c6",
      ink: "#f8f8f2",
      surface: "#282a36",
      semanticColors: { diffAdded: "#50fa7b", diffRemoved: "#ff5555" },
    },
  },
  {
    id: "everforest",
    label: "Everforest",
    variants: ["light", "dark"],
    light: {
      accent: "#93b259",
      ink: "#5c6a72",
      surface: "#fdf6e3",
      semanticColors: { diffAdded: "#8da101", diffRemoved: "#f85552" },
      palette: {
        blue: "#3a94c5",
        green: "#8da101",
        orange: "#f57d26",
        purple: "#df69ba",
        red: "#f85552",
        yellow: "#dfa000",
      },
    },
    dark: {
      accent: "#a7c080",
      ink: "#d3c6aa",
      surface: "#2d353b",
      semanticColors: { diffAdded: "#a7c080", diffRemoved: "#e67e80" },
      palette: {
        blue: "#7fbbb3",
        green: "#a7c080",
        orange: "#e69875",
        purple: "#d699b6",
        red: "#e67e80",
        yellow: "#dbbc7f",
      },
    },
  },
  {
    id: "github",
    label: "GitHub",
    variants: ["light", "dark"],
    light: {
      accent: "#0969da",
      ink: "#1f2328",
      surface: "#ffffff",
      semanticColors: { diffAdded: "#1a7f37", diffRemoved: "#cf222e" },
    },
    dark: {
      accent: "#1f6feb",
      ink: "#e6edf3",
      surface: "#0d1117",
      semanticColors: { diffAdded: "#3fb950", diffRemoved: "#f85149" },
    },
  },
  {
    id: "gruvbox",
    label: "Gruvbox",
    variants: ["light", "dark"],
    light: {
      accent: "#458588",
      ink: "#3c3836",
      surface: "#fbf1c7",
      semanticColors: { diffAdded: "#3c3836", diffRemoved: "#cc241d" },
    },
    dark: {
      accent: "#458588",
      ink: "#ebdbb2",
      surface: "#282828",
      semanticColors: { diffAdded: "#ebdbb2", diffRemoved: "#cc241d" },
    },
  },
  {
    id: "linear",
    label: "Linear",
    variants: ["light", "dark"],
    light: {
      accent: "#5e6ad2",
      ink: "#1b1b1b",
      surface: "#fcfcfd",
      fonts: { ui: "Inter" },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#52a450", diffRemoved: "#c94446" },
    },
    dark: {
      accent: "#606acc",
      ink: "#e3e4e6",
      surface: "#0f0f11",
      fonts: { ui: "Inter" },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#69c967", diffRemoved: "#ff7e78" },
    },
  },
  {
    id: "lobster",
    label: "Lobster",
    variants: ["dark"],
    dark: {
      accent: "#ff5c5c",
      ink: "#e4e4e7",
      surface: "#111827",
      fonts: { ui: "Satoshi" },
      semanticColors: { diffAdded: "#22c55e", diffRemoved: "#ff5c5c" },
    },
  },
  {
    id: "material",
    label: "Material",
    variants: ["dark"],
    dark: {
      accent: "#80cbc4",
      ink: "#eeffff",
      surface: "#212121",
      semanticColors: { diffAdded: "#c3e88d", diffRemoved: "#f07178" },
    },
  },
  {
    id: "matrix",
    label: "Matrix",
    variants: ["dark"],
    dark: {
      accent: "#1eff5a",
      ink: "#b8ffca",
      surface: "#040805",
      fonts: {
        code: null,
        ui: 'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#1eff5a" },
    },
  },
  {
    id: "monokai",
    label: "Monokai",
    variants: ["dark"],
    dark: {
      accent: "#99947c",
      ink: "#f8f8f2",
      surface: "#272822",
      semanticColors: { diffAdded: "#86b42b", diffRemoved: "#c4265e" },
    },
  },
  {
    id: "night-owl",
    label: "Night Owl",
    variants: ["dark"],
    dark: {
      accent: "#44596b",
      ink: "#d6deeb",
      surface: "#011627",
      semanticColors: { diffAdded: "#c5e478", diffRemoved: "#ef5350" },
    },
  },
  {
    id: "nord",
    label: "Nord",
    variants: ["dark"],
    dark: {
      accent: "#88c0d0",
      ink: "#d8dee9",
      surface: "#2e3440",
      semanticColors: { diffAdded: "#a3be8c", diffRemoved: "#bf616a" },
      palette: {
        blue: "#81a1c1",
        green: "#a3be8c",
        orange: "#d08770",
        purple: "#b48ead",
        red: "#bf616a",
        yellow: "#ebcb8b",
      },
    },
  },
  {
    id: "notion",
    label: "Notion",
    variants: ["light", "dark"],
    light: {
      accent: "#3183d8",
      ink: "#37352f",
      surface: "#ffffff",
      opaqueWindows: true,
      semanticColors: { diffAdded: "#008000", diffRemoved: "#a31515" },
    },
    dark: {
      accent: "#3183d8",
      ink: "#d9d9d8",
      surface: "#191919",
      opaqueWindows: true,
      semanticColors: { diffAdded: "#4ec9b0" },
    },
  },
  {
    id: "og",
    label: "OG",
    variants: ["dark"],
    dark: {
      accent: "#10a37f",
      ink: "#d1d5db",
      surface: "#343541",
      fonts: { ui: "Arial, sans-serif", content: "Arial, sans-serif", code: null },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#65c99a", diffRemoved: "#f28b82" },
    },
  },
  {
    id: "one",
    label: "One",
    variants: ["light", "dark"],
    light: {
      accent: "#526fff",
      ink: "#383a42",
      surface: "#fafafa",
      semanticColors: { diffAdded: "#3bba54", diffRemoved: "#e45649" },
    },
    dark: {
      accent: "#4d78cc",
      ink: "#abb2bf",
      surface: "#282c34",
      semanticColors: { diffAdded: "#8cc265", diffRemoved: "#e05561" },
    },
  },
  {
    id: "oscurange",
    label: "Oscurange",
    variants: ["dark"],
    dark: {
      accent: "#f9b98c",
      ink: "#e6e6e6",
      surface: "#0b0b0f",
    },
  },
  {
    id: "proof",
    label: "Proof",
    variants: ["light"],
    light: {
      accent: "#3d755d",
      ink: "#2f312d",
      surface: "#f5f3ed",
      opaqueWindows: false,
      semanticColors: { diffAdded: "#3d755d" },
    },
  },
  {
    id: "raycast",
    label: "Raycast",
    variants: ["light", "dark"],
    light: {
      accent: "#ff6363",
      ink: "#030303",
      surface: "#ffffff",
      fonts: { code: '"JetBrains Mono"', ui: "Inter" },
      opaqueWindows: false,
      semanticColors: { diffAdded: "#006b4f", diffRemoved: "#b12424" },
    },
    dark: {
      accent: "#ff6363",
      ink: "#fefefe",
      surface: "#101010",
      fonts: { code: '"JetBrains Mono"', ui: "Inter" },
      opaqueWindows: false,
      semanticColors: { diffAdded: "#59d499", diffRemoved: "#ff6363" },
    },
  },
  {
    id: "rose-pine",
    label: "Rose Pine",
    variants: ["light", "dark"],
    light: {
      accent: "#d7827e",
      ink: "#575279",
      surface: "#faf4ed",
      semanticColors: { diffAdded: "#56949f", diffRemoved: "#797593" },
      palette: {
        blue: "#56949f",
        green: "#286983",
        orange: "#d7827e",
        purple: "#907aa9",
        red: "#b4637a",
        yellow: "#ea9d34",
      },
    },
    dark: {
      accent: "#ea9a97",
      ink: "#e0def4",
      surface: "#232136",
      semanticColors: { diffAdded: "#9ccfd8", diffRemoved: "#908caa" },
      palette: {
        blue: "#9ccfd8",
        green: "#3e8fb0",
        orange: "#ea9a97",
        purple: "#c4a7e7",
        red: "#eb6f92",
        yellow: "#f6c177",
      },
    },
  },
  {
    id: "sentry",
    label: "Sentry",
    variants: ["dark"],
    dark: {
      accent: "#7055f6",
      ink: "#e6dff9",
      surface: "#2d2935",
      semanticColors: { diffAdded: "#8ee6d7" },
    },
  },
  {
    id: "solarized",
    label: "Solarized",
    variants: ["light", "dark"],
    light: {
      accent: "#b58900",
      ink: "#657b83",
      surface: "#fdf6e3",
      semanticColors: { diffAdded: "#859900", diffRemoved: "#dc322f" },
    },
    dark: {
      accent: "#d30102",
      ink: "#839496",
      surface: "#002b36",
      semanticColors: { diffAdded: "#859900", diffRemoved: "#dc322f" },
    },
  },
  {
    id: "temple",
    label: "Temple",
    variants: ["dark"],
    dark: {
      accent: "#e4f222",
      ink: "#c7e6da",
      surface: "#02120c",
    },
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    variants: ["dark"],
    dark: {
      accent: "#3d59a1",
      ink: "#a9b1d6",
      surface: "#1a1b26",
      semanticColors: { diffAdded: "#449dab", diffRemoved: "#914c54" },
      palette: {
        blue: "#7aa2f7",
        green: "#41a6b5",
        orange: "#ff9e64",
        purple: "#9d7cd8",
        red: "#f7768e",
        yellow: "#e0af68",
      },
    },
  },
  {
    id: "vercel",
    label: "Vercel",
    variants: ["light", "dark"],
    light: {
      accent: "#006aff",
      ink: "#171717",
      surface: "#ffffff",
      contrast: 40,
      fonts: {
        code: '"Geist Mono", ui-monospace, "SFMono-Regular"',
        ui: "Geist, Inter",
      },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#28a948", diffRemoved: "#eb001d" },
    },
    dark: {
      accent: "#006efe",
      ink: "#ededed",
      surface: "#000000",
      contrast: 50,
      fonts: {
        code: '"Geist Mono", ui-monospace, "SFMono-Regular"',
        ui: "Geist, Inter",
      },
      opaqueWindows: true,
      semanticColors: { diffAdded: "#00ad3a", diffRemoved: "#f13342" },
    },
  },
  {
    id: "vscode-plus",
    label: "VS Code Plus",
    variants: ["light", "dark"],
    light: {
      accent: "#007acc",
      ink: "#000000",
      surface: "#ffffff",
      semanticColors: { diffAdded: "#008000", diffRemoved: "#ee0000" },
    },
    dark: {
      accent: "#007acc",
      ink: "#d4d4d4",
      surface: "#1e1e1e",
      semanticColors: { diffAdded: "#369432", diffRemoved: "#f44747" },
    },
  },
  {
    id: "xcode",
    label: "Xcode",
    variants: ["light", "dark"],
    light: {
      accent: "#0e0eff",
      ink: "#000000",
      surface: "#ffffff",
      fonts: { code: '"SFMono-Regular"' },
      semanticColors: { diffRemoved: "#c41a16" },
    },
    dark: {
      accent: "#5482ff",
      ink: "#ffffff",
      surface: "#1f1f24",
      fonts: { code: '"SFMono-Medium"' },
      semanticColors: { diffAdded: "#67b7a4", diffRemoved: "#fc6a5d" },
    },
  },
];

export const OFFICIAL_PRESET_MAP: Readonly<
  Record<PresetThemeId, OfficialPresetDefinition>
> = Object.fromEntries(
  OFFICIAL_PRESETS.map((preset) => [preset.id, preset]),
) as Record<PresetThemeId, OfficialPresetDefinition>;

export function isOfficialPresetId(value: string): value is PresetThemeId {
  return Object.hasOwn(OFFICIAL_PRESET_MAP, value);
}

export function getPresetsForVariant(
  variant: ThemeVariant,
): OfficialPresetDefinition[] {
  return OFFICIAL_PRESETS.filter((preset) => preset.variants.includes(variant));
}

export function resolvePresetPalette(
  presetId: string,
  variant: ThemeVariant,
): ThemePalette6 | undefined {
  if (!isOfficialPresetId(presetId)) return undefined;
  const preset = OFFICIAL_PRESET_MAP[presetId];
  return (
    preset[variant]?.palette ??
    preset[variant === "light" ? "dark" : "light"]?.palette
  );
}

export function createVariantFromPreset(
  presetId: PresetThemeId,
  variant: ThemeVariant,
  accountAccent: AccountAccentId = "default",
): VariantThemeConfig {
  const base = BASE_VARIANT_DEFAULTS[variant];
  const preset = OFFICIAL_PRESET_MAP[presetId];
  const spec = preset?.[variant];

  if (!spec || presetId === "codex") {
    const accentEntry = ACCOUNT_ACCENT_MAP[accountAccent] ?? ACCOUNT_ACCENT_MAP.default;
    return {
      presetId: "codex",
      accentSource: "chatgpt",
      accountAccent: accentEntry.id,
      surface: base.surface,
      ink: base.ink,
      accent: accentEntry[variant].accent,
      contrast: base.contrast,
      opaqueWindows: base.opaqueWindows,
      semanticColors: { ...base.semanticColors },
      fonts: { ui: null, code: null },
    };
  }

  return {
    presetId,
    accentSource: "custom",
    accountAccent: "default",
    surface: spec.surface.toLowerCase(),
    ink: spec.ink.toLowerCase(),
    accent: spec.accent.toLowerCase(),
    contrast: spec.contrast ?? base.contrast,
    opaqueWindows: spec.opaqueWindows ?? base.opaqueWindows,
    semanticColors: {
      diffAdded: (spec.semanticColors?.diffAdded ?? base.semanticColors.diffAdded).toLowerCase(),
      diffRemoved: (spec.semanticColors?.diffRemoved ?? base.semanticColors.diffRemoved).toLowerCase(),
      skill: (spec.semanticColors?.skill ?? base.semanticColors.skill).toLowerCase(),
    },
    fonts: {
      ui: spec.fonts?.ui ?? null,
      code: spec.fonts?.code ?? null,
    },
    ...(spec.palette ? { palette: { ...spec.palette } } : {}),
  };
}

export function createDefaultSkinConfig(): ChatgptSkinConfig {
  return {
    version: 1,
    light: createVariantFromPreset("codex", "light", "default"),
    dark: createVariantFromPreset("codex", "dark", "default"),
    customThemes: [],
    updatedAt: 0,
  };
}
