import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ACCOUNT_ACCENT_OPTIONS,
  OFFICIAL_PRESETS,
  createDefaultSkinConfig,
  createVariantFromPreset,
  getPresetsForVariant,
} from "../lib/presets.ts";
import {
  CODEX_THEME_PREFIX,
  compileThemeOverrideCss,
  contrastRatio,
  deriveVariantTokens,
  exportCodexThemeString,
  importCodexThemeString,
  isStockSkinConfig,
  sanitizeFontFamily,
} from "../lib/theme-engine.ts";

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
  assert.notEqual(lowVars["--border"], highVars["--border"]);
  assert.notEqual(lowVars["--canvas"], highVars["--canvas"]);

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
