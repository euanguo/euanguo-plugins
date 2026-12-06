import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHATGPT_THEME_ID,
  MANAGED_CUSTOM_THEME_ID,
  MANAGED_THEME_MARKER_PREFIX,
} from "../lib/constants.ts";
import {
  ACCOUNT_ACCENT_OPTIONS,
  OFFICIAL_PRESETS,
  createDefaultSkinConfig,
  createVariantFromPreset,
  getPresetsForVariant,
} from "../lib/presets.ts";
import {
  CODEX_THEME_PREFIX,
  compileManagedThemeBundle,
  compileThemeOverrideCss,
  compileVscodeCodeTheme,
  computeThemeConfigHash,
  contrastRatio,
  deriveVariantTokens,
  exportCodexThemeString,
  hexToRgb,
  importCodexThemeString,
  isStockSkinConfig,
  relativeLuminance,
  sanitizeFontFamily,
} from "../lib/theme-engine.ts";
import { createManagedThemeSync } from "../server/theme-sync.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("official preset catalog matches all 29 ChatGPT desktop presets and 8 accents", () => {
  assert.equal(OFFICIAL_PRESETS.length, 29);
  assert.equal(getPresetsForVariant("light").length, 16);
  assert.equal(getPresetsForVariant("dark").length, 28);
  assert.equal(ACCOUNT_ACCENT_OPTIONS.length, 8);

  const hexPattern = /^#[0-9a-f]{6}$/i;
  for (const preset of OFFICIAL_PRESETS) {
    assert.ok(preset.variants.length >= 1, `${preset.id} must declare variants`);
    for (const variant of preset.variants) {
      const resolved = createVariantFromPreset(preset.id, variant);
      assert.match(resolved.surface, hexPattern, `${preset.id}.${variant}.surface`);
      assert.match(resolved.ink, hexPattern, `${preset.id}.${variant}.ink`);
      assert.match(resolved.accent, hexPattern, `${preset.id}.${variant}.accent`);
      assert.match(
        resolved.semanticColors.diffAdded,
        hexPattern,
        `${preset.id}.${variant}.diffAdded`,
      );
      assert.match(
        resolved.semanticColors.diffRemoved,
        hexPattern,
        `${preset.id}.${variant}.diffRemoved`,
      );

      const derived = deriveVariantTokens(resolved, variant);
      for (const [k, v] of Object.entries(derived.cssVars)) {
        assert.ok(
          !v.includes("NaN") && !v.includes("undefined"),
          `${preset.id}.${variant} produced invalid value for ${k}: ${v}`,
        );
      }
    }
  }
});

test("stock ChatGPT Default config emits empty override CSS", () => {
  const defaults = createDefaultSkinConfig();
  assert.equal(isStockSkinConfig(defaults), true);
  assert.equal(compileThemeOverrideCss(defaults), "");
});

test("non-default preset produces symmetric light/dark override CSS and honors opaqueWindows", () => {
  const cfg = createDefaultSkinConfig();
  cfg.dark = createVariantFromPreset("vercel", "dark");
  cfg.light = createVariantFromPreset("catppuccin", "light");

  const css = compileThemeOverrideCss(cfg);
  assert.ok(css.length > 500, "override CSS should be generated");
  assert.match(css, /:root,\n\.light \{/);
  assert.match(css, /\.dark \{/);
  assert.match(css, /\.bb-app-shell \.bb-code-highlight/);
  assert.match(css, /\.dark \.bb-app-shell \.bb-code-highlight/);

  // Vercel dark sets opaqueWindows: true -> overlay blur collapses to 0px and popover is opaque.
  const darkVars = deriveVariantTokens(cfg.dark, "dark").cssVars;
  assert.equal(darkVars["--chatgpt-overlay-blur"], "0px");
  assert.ok(
    !darkVars["--chatgpt-elevated"].includes("transparent"),
    "opaqueWindows should not emit translucent elevated background",
  );
  assert.match(darkVars["--font-sans"], /Geist/);

  // Light and dark custom property keys stay strictly symmetric.
  const lightKeys = Object.keys(deriveVariantTokens(cfg.light, "light").cssVars).sort();
  const darkKeys = Object.keys(darkVars).sort();
  assert.deepEqual(lightKeys, darkKeys);
});

test("contrast dial shifts surface/border separation and preserves readable status text", () => {
  const lowCfg = { ...createVariantFromPreset("codex", "dark"), contrast: 5 };
  const highCfg = { ...createVariantFromPreset("codex", "dark"), contrast: 95 };
  const lowVars = deriveVariantTokens(lowCfg, "dark").cssVars;
  const highVars = deriveVariantTokens(highCfg, "dark").cssVars;
  assert.equal(lowVars["--canvas"], lowCfg.surface);
  assert.equal(highVars["--canvas"], highCfg.surface);
  assert.notEqual(lowVars["--border"], highVars["--border"]);
  assert.notEqual(lowVars["--sidebar"], highVars["--sidebar"]);
  assert.notEqual(
    lowVars["--surface-recessed-solid"],
    highVars["--surface-recessed-solid"],
  );

  // Even a low-contrast light-on-light custom semantic color is lifted to WCAG AA.
  const harshLight = {
    ...createVariantFromPreset("codex", "light"),
    surface: "#ffffff",
    semanticColors: {
      diffAdded: "#d9f99d",
      diffRemoved: "#fecaca",
      skill: "#e9d5ff",
    },
  };
  const derived = deriveVariantTokens(harshLight, "light").cssVars;
  assert.ok(
    contrastRatio(derived["--success-foreground"], derived["--canvas"]) >= 4.5,
    "success-foreground must clear WCAG AA",
  );
  assert.ok(
    contrastRatio(derived["--destructive-text"], derived["--canvas"]) >= 4.5,
    "destructive-text must clear WCAG AA",
  );
});

test("ChatGPT account accents override submit action when non-default", () => {
  const greenDark = createVariantFromPreset("codex", "dark", "green");
  const derived = deriveVariantTokens(greenDark, "dark");
  assert.ok(derived.submitActionOverride, "green account accent sets submit override");
  const cfg = createDefaultSkinConfig();
  cfg.dark = greenDark;
  const css = compileThemeOverrideCss(cfg);
  assert.match(css, /\[data-promptbox-submit-action\]:not\(:disabled\)/);
});

test("codex-theme-v1 export and import round-trip raw and URI-encoded strings", () => {
  const rosePine = createVariantFromPreset("rose-pine", "dark");
  rosePine.contrast = 72;
  rosePine.opaqueWindows = true;
  rosePine.fonts.ui = "Inter";

  const exported = exportCodexThemeString("dark", rosePine);
  assert.ok(exported.startsWith(CODEX_THEME_PREFIX));

  const parsedRaw = importCodexThemeString(exported);
  assert.equal(parsedRaw.variant, "dark");
  assert.equal(parsedRaw.theme.presetId, "rose-pine");
  assert.equal(parsedRaw.theme.surface, rosePine.surface);
  assert.equal(parsedRaw.theme.ink, rosePine.ink);
  assert.equal(parsedRaw.theme.accent, rosePine.accent);
  assert.equal(parsedRaw.theme.contrast, 72);
  assert.equal(parsedRaw.theme.opaqueWindows, true);
  assert.equal(parsedRaw.theme.fonts.ui, "Inter");

  // URI-encoded format supported by ChatGPT Desktop share strings
  const encoded = `${CODEX_THEME_PREFIX}${encodeURIComponent(
    exported.slice(CODEX_THEME_PREFIX.length),
  )}`;
  const parsedEncoded = importCodexThemeString(encoded);
  assert.equal(parsedEncoded.theme.surface, rosePine.surface);

  assert.throws(() => importCodexThemeString("invalid-prefix:{}"));
  assert.throws(() => importCodexThemeString(`${CODEX_THEME_PREFIX}{not-json}`));
  assert.throws(() =>
    importCodexThemeString(`${CODEX_THEME_PREFIX}{"variant":"sepia","theme":{}}`),
  );
});

test("sanitizeFontFamily strips CSS injection characters", () => {
  assert.equal(
    sanitizeFontFamily('Inter; } body { display: none }'),
    "Inter  body  display: none",
  );
  assert.equal(sanitizeFontFamily("   "), null);
});

test("browser modules never runtime-import root @get-bb/plugin-sdk", () => {
  const filesToCheck = [
    "app.tsx",
    "components/ThemeRuntimeOverlay.tsx",
    "components/ThemeMiniPreview.tsx",
    "components/ChatgptSkinSettings.tsx",
    "lib/runtime-dom.ts",
    "lib/presets.ts",
    "lib/theme-engine.ts",
  ];
  for (const rel of filesToCheck) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.doesNotMatch(
      src,
      /import\s+(?!type\b)[^;\n]*from\s+["']@get-bb\/plugin-sdk["']/,
      `${rel} must import from @get-bb/plugin-sdk/app, not root @get-bb/plugin-sdk`,
    );
  }
});

test("selected preset cards do not stack border-primary with ring-1 double outline", () => {
  const settingsSrc = fs.readFileSync(
    path.join(root, "components/ChatgptSkinSettings.tsx"),
    "utf8",
  );
  assert.doesNotMatch(settingsSrc, /border-primary[^"'\n]*ring-1/);
});

test("all 29 presets preserve monotonic surface hierarchy and translucent surface washes", () => {
  for (const preset of OFFICIAL_PRESETS) {
    for (const variant of preset.variants) {
      const cfg = createVariantFromPreset(preset.id, variant);
      const { cssVars } = deriveVariantTokens(cfg, variant);

      assert.equal(
        cssVars["--canvas"],
        cfg.surface.toLowerCase(),
        `${preset.id}.${variant} --canvas must match preset surface`,
      );
      assert.match(
        cssVars["--surface-raised"],
        /^rgba\(\d+, \d+, \d+, 0\.\d+\)$/,
        `${preset.id}.${variant} --surface-raised must be translucent`,
      );
      assert.match(
        cssVars["--surface-recessed"],
        /^rgba\(\d+, \d+, \d+, 0\.\d+\)$/,
        `${preset.id}.${variant} --surface-recessed must be translucent`,
      );

      const lCanvas = relativeLuminance(hexToRgb(cssVars["--canvas"]));
      const lSidebar = relativeLuminance(hexToRgb(cssVars["--sidebar"]));
      const lRaised = relativeLuminance(hexToRgb(cssVars["--surface-raised-solid"]));
      const lRecessed = relativeLuminance(
        hexToRgb(cssVars["--surface-recessed-solid"]),
      );

      if (variant === "light") {
        assert.ok(
          lCanvas >= lSidebar && lSidebar >= lRecessed,
          `${preset.id}.light expected canvas (${lCanvas.toFixed(4)}) >= sidebar (${lSidebar.toFixed(4)}) >= recessed (${lRecessed.toFixed(4)})`,
        );
        assert.ok(
          lCanvas >= lRaised && lRaised >= lRecessed,
          `${preset.id}.light expected canvas (${lCanvas.toFixed(4)}) >= raised-solid (${lRaised.toFixed(4)}) >= recessed (${lRecessed.toFixed(4)})`,
        );
      } else {
        assert.ok(
          lCanvas <= lSidebar,
          `${preset.id}.dark expected canvas (${lCanvas.toFixed(4)}) <= sidebar (${lSidebar.toFixed(4)})`,
        );
        assert.ok(
          lCanvas <= lRaised && lRaised <= lRecessed,
          `${preset.id}.dark expected canvas (${lCanvas.toFixed(4)}) <= raised-solid (${lRaised.toFixed(4)}) <= recessed (${lRecessed.toFixed(4)})`,
        );
      }
    }
  }
});

test("all 29 presets derive full --ansi-0..15 pairs and --font-terminal", () => {
  const hexPattern = /^#[0-9a-f]{6}$/i;
  const gruvboxLight = deriveVariantTokens(
    createVariantFromPreset("gruvbox", "light"),
    "light",
  ).cssVars;
  const codexLight = deriveVariantTokens(
    createVariantFromPreset("codex", "light"),
    "light",
  ).cssVars;

  for (let i = 0; i < 16; i += 1) {
    assert.match(gruvboxLight[`--ansi-${i}`], hexPattern, `gruvbox --ansi-${i}`);
    assert.match(
      gruvboxLight[`--ansi-bg-fg-${i}`],
      hexPattern,
      `gruvbox --ansi-bg-fg-${i}`,
    );
  }
  assert.equal(gruvboxLight["--ansi-15"], "#fbf1c7");
  assert.notEqual(gruvboxLight["--ansi-1"], codexLight["--ansi-1"]);

  const customCodeFont = {
    ...createVariantFromPreset("dracula", "dark"),
    fonts: { ui: null, code: "Maple Mono" },
  };
  const customVars = deriveVariantTokens(customCodeFont, "dark").cssVars;
  assert.match(customVars["--font-mono"], /^Maple Mono,/);
  assert.match(customVars["--font-terminal"], /^Maple Mono,.*JetBrainsMono Nerd Font Mono/);
});

test("compileVscodeCodeTheme follows preset canvas background and Monaco hex contract", () => {
  const hexColor = /^#([0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

  for (const [presetId, variant] of [
    ["gruvbox", "light"],
    ["solarized", "light"],
    ["dracula", "dark"],
    ["lobster", "dark"],
  ] as const) {
    const cfg = createVariantFromPreset(presetId, variant);
    const theme = compileVscodeCodeTheme(cfg, variant);
    assert.equal(theme.type, variant);
    assert.equal(theme.colors["editor.background"], cfg.surface.toLowerCase());
    assert.equal(theme.colors["editor.foreground"], cfg.ink.toLowerCase());
    assert.equal(theme.tokenColors[0]?.settings.background, cfg.surface.toLowerCase());
    assert.ok(theme.tokenColors.length >= 8);
    for (const [key, value] of Object.entries(theme.colors)) {
      assert.match(value, hexColor, `${presetId}.${variant}.colors[${key}]`);
    }
    for (const [index, rule] of theme.tokenColors.entries()) {
      if (rule.settings.foreground) {
        assert.match(
          rule.settings.foreground,
          hexColor,
          `${presetId}.${variant}.tokenColors[${index}].foreground`,
        );
      }
    }
  }
});

test("managed theme sync writes theme.css and pierre code themes and respects active palette", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bb-chatgpt-skin-sync-"));
  const baseCssPath = path.join(root, "themes/chatgpt.css");
  const baseCss = fs.readFileSync(baseCssPath, "utf8");

  try {
    let activeThemeId: string = CHATGPT_THEME_ID;
    const setCalls: string[] = [];
    const sync = createManagedThemeSync({
      baseCssPath,
      sdk: {
        theme: {
          async catalog() {
            return { dir: tmpRoot, active: { themeId: activeThemeId } };
          },
          async set(themeId) {
            setCalls.push(themeId);
            activeThemeId = themeId;
          },
        },
      },
    });

    const gruvboxConfig = createDefaultSkinConfig();
    gruvboxConfig.light = createVariantFromPreset("gruvbox", "light");
    gruvboxConfig.dark = createVariantFromPreset("lobster", "dark");

    // 1. Active plugin theme upgrades to managed custom theme on non-stock save.
    const first = await sync.syncConfig(gruvboxConfig);
    assert.equal(first.synced, true);
    assert.equal(first.filesWritten, true);
    assert.equal(first.activeThemeId, MANAGED_CUSTOM_THEME_ID);
    assert.deepEqual(setCalls, [MANAGED_CUSTOM_THEME_ID]);

    const managedDir = path.join(tmpRoot, MANAGED_CUSTOM_THEME_ID);
    const writtenCss = fs.readFileSync(path.join(managedDir, "theme.css"), "utf8");
    const writtenLight = JSON.parse(
      fs.readFileSync(path.join(managedDir, "pierre-light.json"), "utf8"),
    );
    const writtenDark = JSON.parse(
      fs.readFileSync(path.join(managedDir, "pierre-dark.json"), "utf8"),
    );
    assert.ok(writtenCss.length < 256 * 1024);
    assert.ok(
      writtenCss.includes(
        `${MANAGED_THEME_MARKER_PREFIX}${computeThemeConfigHash(gruvboxConfig)}`,
      ),
    );
    assert.equal(writtenLight.colors["editor.background"], "#fbf1c7");
    assert.equal(writtenDark.colors["editor.background"], "#111827");

    // Verify bundle helper parity
    const bundle = compileManagedThemeBundle(baseCss, gruvboxConfig);
    assert.equal(writtenCss, bundle.css);

    // 2. Re-syncing identical config is idempotent and does not spam sdk.theme.set.
    const second = await sync.syncConfig(gruvboxConfig);
    assert.equal(second.synced, true);
    assert.equal(second.filesWritten, false);
    assert.deepEqual(setCalls, [MANAGED_CUSTOM_THEME_ID]);

    // 3. When user switches to Nord, sync never hijacks active theme unless forceActivate=true.
    activeThemeId = "nord";
    const nordCheck = await sync.syncConfig(gruvboxConfig);
    assert.equal(nordCheck.synced, false);
    assert.equal(nordCheck.activeThemeId, "nord");
    assert.deepEqual(setCalls, [MANAGED_CUSTOM_THEME_ID]);

    // 4. Explicit activation switches to managed theme; resetting to stock switches back to plugin theme.
    const activated = await sync.syncConfig(gruvboxConfig, { forceActivate: true });
    assert.equal(activated.synced, true);
    assert.equal(activated.activeThemeId, MANAGED_CUSTOM_THEME_ID);
    const stock = createDefaultSkinConfig();
    const resetResult = await sync.syncConfig(stock);
    assert.equal(resetResult.synced, true);
    assert.equal(resetResult.activeThemeId, CHATGPT_THEME_ID);
    assert.deepEqual(setCalls, [
      MANAGED_CUSTOM_THEME_ID,
      MANAGED_CUSTOM_THEME_ID,
      CHATGPT_THEME_ID,
    ]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
