import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { Database } from "better-sqlite3";
import {
  CHATGPT_THEME_ID,
  LEGACY_MANAGED_CUSTOM_THEME_ID,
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
import { decideHostThemeSync } from "../lib/runtime-dom.ts";
import {
  CODEX_THEME_PREFIX,
  compileBaseThemeTokenSections,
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
  pickOnAccentForeground,
  relativeLuminance,
  sanitizeFontFamily,
} from "../lib/theme-engine.ts";
import { createSkinConfigStore } from "../server/store.ts";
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

    // Verify bundle helper parity (marker contains configHash-baseCssHash)
    const bundle = compileManagedThemeBundle(baseCss, gruvboxConfig);
    assert.equal(writtenCss, bundle.css);
    assert.match(
      bundle.marker,
      new RegExp(`^${MANAGED_THEME_MARKER_PREFIX}[0-9a-f]{8}-[0-9a-f]{8}$`),
    );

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

    // 4. Legacy lowercase `chatgpt-skin` dir migrates to `ChatGPT-Skin` and gets cleaned up.
    const legacyDir = path.join(tmpRoot, LEGACY_MANAGED_CUSTOM_THEME_ID);
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "theme.css"), "/* legacy */", "utf8");
    activeThemeId = LEGACY_MANAGED_CUSTOM_THEME_ID;
    const migrated = await sync.syncConfig(gruvboxConfig);
    assert.equal(migrated.synced, true);
    assert.equal(migrated.activeThemeId, MANAGED_CUSTOM_THEME_ID);
    assert.equal(fs.existsSync(legacyDir), false, "legacy dir must be deleted after migration");
    assert.equal(fs.existsSync(managedDir), true);

    // 5. Resetting to stock switches back to plugin theme FIRST and deletes managed dir.
    const stock = createDefaultSkinConfig();
    const resetResult = await sync.syncConfig(stock);
    assert.equal(resetResult.synced, true);
    assert.equal(resetResult.activeThemeId, CHATGPT_THEME_ID);
    assert.equal(fs.existsSync(managedDir), false, "stock reset must delete managed dir");

    // 6. Lazy config reader resolves the latest saved state inside the serialized queue.
    let latestCfg = gruvboxConfig;
    const solarizedConfig = createDefaultSkinConfig();
    solarizedConfig.light = createVariantFromPreset("solarized", "light");
    const firstQueued = sync.syncConfig(() => latestCfg, { forceActivate: true });
    latestCfg = solarizedConfig;
    const secondQueued = sync.syncConfig(() => latestCfg);
    const [r1, r2] = await Promise.all([firstQueued, secondQueued]);
    assert.equal(r1.activeThemeId, MANAGED_CUSTOM_THEME_ID);
    assert.equal(r2.activeThemeId, MANAGED_CUSTOM_THEME_ID);
    const finalLight = JSON.parse(
      fs.readFileSync(path.join(managedDir, "pierre-light.json"), "utf8"),
    );
    assert.equal(finalLight.colors["editor.background"], "#fdf6e3");

    // 7. Transient sdk.theme.set failure returns structured error without throwing uncaught.
    const failingSync = createManagedThemeSync({
      baseCssPath,
      sdk: {
        theme: {
          async catalog() {
            return { dir: tmpRoot, active: { themeId: CHATGPT_THEME_ID } };
          },
          async set() {
            throw new Error("simulated host theme lock");
          },
        },
      },
    });
    const failed = await failingSync.syncConfig(gruvboxConfig);
    assert.equal(failed.synced, false);
    assert.match(failed.error ?? "", /simulated host theme lock/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("static themes/chatgpt.css and code theme JSON files have zero drift from theme-engine", () => {
  const defaults = createDefaultSkinConfig();
  const baseCss = fs.readFileSync(path.join(root, "themes/chatgpt.css"), "utf8");
  const beginMarker = "/* @generated:tokens:begin */";
  const endMarker = "/* @generated:tokens:end */";
  const start = baseCss.indexOf(beginMarker);
  const end = baseCss.indexOf(endMarker);
  assert.ok(start !== -1 && end > start, "missing @generated:tokens markers");

  const actualSections = baseCss.slice(start + beginMarker.length, end).trim();
  const expectedSections = compileBaseThemeTokenSections(defaults).trim();
  assert.equal(
    actualSections,
    expectedSections,
    "themes/chatgpt.css generated sections drifted from theme-engine; run npm run sync:tokens",
  );

  const staticLight = JSON.parse(
    fs.readFileSync(path.join(root, "themes/chatgpt-code-light.json"), "utf8"),
  );
  const staticDark = JSON.parse(
    fs.readFileSync(path.join(root, "themes/chatgpt-code-dark.json"), "utf8"),
  );
  assert.deepEqual(staticLight, compileVscodeCodeTheme(defaults.light, "light"));
  assert.deepEqual(staticDark, compileVscodeCodeTheme(defaults.dark, "dark"));
});

test("all 44 official preset variants and 8 accents clear WCAG contrast, polarity, syntax, and field-border invariants", () => {
  // P0-2: Cobalt blue #339cff must not return #ffffff (2.86:1).
  const cobaltFg = pickOnAccentForeground("#339cff");
  assert.ok(
    contrastRatio(cobaltFg, "#339cff") >= 4.5,
    `cobalt #339cff foreground ${cobaltFg} must clear 4.5:1`,
  );

  for (const preset of OFFICIAL_PRESETS) {
    for (const variant of preset.variants) {
      const cfg = createVariantFromPreset(preset.id, variant);
      const { cssVars, codeHighlightVars } = deriveVariantTokens(cfg, variant);
      const canvas = cssVars["--canvas"];
      const sidebar = cssVars["--sidebar"];
      const ink = cssVars["--ink"];

      // Primary accent foreground clears WCAG AA (>= 4.5:1)
      const accentContrast = contrastRatio(
        cssVars["--primary-foreground"],
        cssVars["--primary"],
      );
      assert.ok(
        accentContrast >= 4.5,
        `${preset.id}.${variant}: --primary-foreground (${cssVars["--primary-foreground"]}) on --primary (${cssVars["--primary"]}) = ${accentContrast.toFixed(2)}:1 < 4.5`,
      );

      // Text contrast ladder is strictly monotonic and meets AA on standard presets
      const inkC = contrastRatio(ink, canvas);
      const mutedC = contrastRatio(cssVars["--muted-foreground"], canvas);
      const readbackC = contrastRatio(cssVars["--readback-foreground"], canvas);
      const subtleC = contrastRatio(cssVars["--subtle-foreground"], canvas);
      assert.ok(
        inkC >= mutedC - 0.05 && mutedC >= readbackC - 0.05 && readbackC >= subtleC - 0.05,
        `${preset.id}.${variant}: text ladder not monotonic (${inkC.toFixed(2)}, ${mutedC.toFixed(2)}, ${readbackC.toFixed(2)}, ${subtleC.toFixed(2)})`,
      );
      if (inkC >= 6.5) {
        assert.ok(
          subtleC >= 4.5,
          `${preset.id}.${variant}: --subtle-foreground (${subtleC.toFixed(2)}:1) < 4.5`,
        );
      }

      // Semantic status & diff tokens clear AA (>= 4.5:1); attention & ring clear 1.4.11 (>= 3.0:1)
      for (const token of [
        "--diff-added",
        "--diff-removed",
        "--pr-merged",
        "--timeline-accent",
        "--destructive-text",
        "--success-foreground",
        "--warning-text",
      ]) {
        const c = contrastRatio(cssVars[token], canvas);
        assert.ok(
          c >= 4.5,
          `${preset.id}.${variant}: ${token} (${cssVars[token]}) on ${canvas} = ${c.toFixed(2)}:1 < 4.5`,
        );
      }
      assert.ok(
        contrastRatio(cssVars["--attention"], canvas) >= 3.0,
        `${preset.id}.${variant}: --attention must clear 3:1`,
      );
      const ringBg = variant === "light" ? sidebar : canvas;
      assert.ok(
        contrastRatio(cssVars["--ring"], ringBg) >= 3.0,
        `${preset.id}.${variant}: --ring (${cssVars["--ring"]}) on ${ringBg} must clear 3:1`,
      );

      // Selected tint beats hover wash via primary color-mix
      assert.match(cssVars["--surface-selected"], /var\(--primary\)/);
      assert.match(cssVars["--surface-selected-border"], /var\(--primary\)/);

      // Dark & light inputs always keep visible hairline border
      assert.equal(cssVars["--chatgpt-field-border"], "var(--input)");
      assert.notEqual(cssVars["--input"], "transparent");

      // Syntax keyword and property never collide
      assert.notEqual(
        codeHighlightVars["--sh-keyword"].toLowerCase(),
        codeHighlightVars["--sh-property"].toLowerCase(),
        `${preset.id}.${variant}: --sh-keyword collided with --sh-property`,
      );
    }
  }

  // All 8 ChatGPT Account Accents clear AA on both primary and submitActionOverride
  for (const variant of ["light", "dark"] as const) {
    for (const acc of ACCOUNT_ACCENT_OPTIONS) {
      const cfg = createVariantFromPreset("codex", variant, acc.id);
      const derived = deriveVariantTokens(cfg, variant);
      assert.ok(
        contrastRatio(
          derived.cssVars["--primary-foreground"],
          derived.cssVars["--primary"],
        ) >= 4.5,
        `accountAccent ${acc.id}.${variant} --primary-foreground < 4.5`,
      );
      if (derived.submitActionOverride) {
        assert.ok(
          contrastRatio(
            derived.submitActionOverride.fg,
            derived.submitActionOverride.bg,
          ) >= 4.5,
          `accountAccent ${acc.id}.${variant} submitActionOverride < 4.5`,
        );
      }
    }
  }
});

test("code comments stay readable across contrast 0..100 and TextMate themes cover all core scopes", () => {
  for (const [presetId, variant] of [
    ["solarized", "light"],
    ["solarized", "dark"],
    ["codex", "light"],
    ["codex", "dark"],
    ["gruvbox", "light"],
    ["oscurange", "dark"],
  ] as const) {
    for (const contrast of [0, 45, 60, 100]) {
      const cfg = { ...createVariantFromPreset(presetId, variant), contrast };
      const { cssVars, codeHighlightVars } = deriveVariantTokens(cfg, variant);
      const recessed = cssVars["--surface-recessed-solid"];
      const inkOnRecessed = contrastRatio(cssVars["--ink"], recessed);
      const commentContrast = contrastRatio(
        codeHighlightVars["--sh-comment"],
        recessed,
      );
      const expectedFloor = Math.min(4.4, Math.max(3.0, inkOnRecessed * 0.82));
      assert.ok(
        commentContrast >= expectedFloor,
        `${presetId}.${variant} contrast=${contrast}: --sh-comment (${codeHighlightVars["--sh-comment"]}) on recessed (${recessed}) = ${commentContrast.toFixed(2)}:1 < ${expectedFloor.toFixed(2)}`,
      );
    }
  }

  // Dark contrast=0 still separates --chatgpt-control from --card
  const darkZero = deriveVariantTokens(
    { ...createVariantFromPreset("codex", "dark"), contrast: 0 },
    "dark",
  ).cssVars;
  assert.notEqual(darkZero["--chatgpt-control"], darkZero["--card"]);

  // TextMate theme covers variable, constant, inline code, attributes, invalid, markup.deleted/italic/bold
  const theme = compileVscodeCodeTheme(
    createVariantFromPreset("codex", "dark"),
    "dark",
  );
  const allScopes = new Set<string>();
  let deletedColor: string | undefined;
  let addedColor: string | undefined;
  for (const rule of theme.tokenColors) {
    const scopes = Array.isArray(rule.scope)
      ? rule.scope
      : rule.scope
        ? [rule.scope]
        : [];
    for (const s of scopes) {
      allScopes.add(s);
      if (s === "markup.deleted") deletedColor = rule.settings.foreground;
      if (s === "markup.inserted") addedColor = rule.settings.foreground;
    }
  }
  for (const requiredScope of [
    "variable",
    "constant",
    "markup.inline.raw",
    "meta.attribute",
    "support.type.property-name.json",
    "invalid",
    "invalid.illegal",
    "message.error",
    "markup.deleted",
    "markup.italic",
    "markup.bold",
  ]) {
    assert.ok(
      allScopes.has(requiredScope),
      `compileVscodeCodeTheme missing TextMate scope: ${requiredScope}`,
    );
  }
  assert.ok(
    deletedColor && addedColor && deletedColor !== addedColor,
    "markup.deleted must map to diffRemoved instead of diffAdded",
  );
});

test("ThemeRuntimeOverlay sync state machine recovers when toggling plugin <-> managed themes or after RPC errors", () => {
  const customCfg = createDefaultSkinConfig();
  customCfg.light = createVariantFromPreset("gruvbox", "light");
  const stockCfg = createDefaultSkinConfig();
  const hash = computeThemeConfigHash(customCfg);

  // 1. Synced managed theme clears lastAttempt so switching back to plugin theme immediately re-upgrades.
  const syncedDecision = decideHostThemeSync({
    config: customCfg,
    chatgptThemeActive: true,
    managedThemeActive: true,
    managedThemeSynced: true,
    state: { inFlight: false, lastAttempt: { hash, at: 1000 } },
    now: 1100,
  });
  assert.deepEqual(syncedDecision, { action: "skip", clearLastAttempt: true });

  // After clearing lastAttempt, user switches back to plugin:chatgpt-skin:chatgpt -> immediate sync!
  const afterToggle = decideHostThemeSync({
    config: customCfg,
    chatgptThemeActive: true,
    managedThemeActive: false,
    managedThemeSynced: false,
    state: { inFlight: false, lastAttempt: null },
    now: 1200,
  });
  assert.deepEqual(afterToggle, { action: "sync", hash });

  // 2. Within retry cooldown -> skip without clearing; after cooldown -> retry!
  const throttled = decideHostThemeSync({
    config: customCfg,
    chatgptThemeActive: true,
    managedThemeActive: false,
    managedThemeSynced: false,
    state: { inFlight: false, lastAttempt: { hash, at: 1200 } },
    now: 2000,
  });
  assert.deepEqual(throttled, { action: "skip", clearLastAttempt: false });

  const retried = decideHostThemeSync({
    config: customCfg,
    chatgptThemeActive: true,
    managedThemeActive: false,
    managedThemeSynced: false,
    state: { inFlight: false, lastAttempt: { hash, at: 1200 } },
    now: 4000,
  });
  assert.deepEqual(retried, { action: "sync", hash });

  // 3. Stock config with stale managed theme active triggers downgrade sync.
  const stockDowngrade = decideHostThemeSync({
    config: stockCfg,
    chatgptThemeActive: true,
    managedThemeActive: true,
    managedThemeSynced: false,
    state: { inFlight: false, lastAttempt: null },
    now: 5000,
  });
  assert.equal(stockDowngrade.action, "sync");

  // 4. Non-ChatGPT theme (e.g. Nord) skips and clears lastAttempt.
  const inactive = decideHostThemeSync({
    config: customCfg,
    chatgptThemeActive: false,
    managedThemeActive: false,
    managedThemeSynced: false,
    state: { inFlight: false, lastAttempt: { hash, at: 1200 } },
    now: 5000,
  });
  assert.deepEqual(inactive, { action: "skip", clearLastAttempt: true });
});

test("Account accent selection preserves custom edits and custom surface/ink keeps ChatGPT accent source", () => {
  const customWithChatgptAccent = {
    ...createVariantFromPreset("codex", "dark", "purple"),
    presetId: "custom",
    surface: "#121218",
  };
  const derived = deriveVariantTokens(customWithChatgptAccent, "dark");
  assert.ok(
    derived.submitActionOverride,
    "accentSource='chatgpt' must still drive submitActionOverride even after tweaking surface/ink",
  );

  const settingsSrc = fs.readFileSync(
    path.join(root, "components/ChatgptSkinSettings.tsx"),
    "utf8",
  );
  const accentHandlerBlock = settingsSrc.slice(
    settingsSrc.indexOf("const handleSelectAccountAccent"),
    settingsSrc.indexOf("const handleSaveCustomTheme"),
  );
  assert.doesNotMatch(
    accentHandlerBlock,
    /createVariantFromPreset\(/,
    "handleSelectAccountAccent must patch accent onto prev instead of resetting custom settings",
  );
});

test("skin config store backs up corrupt JSON rows before falling back to stock defaults", () => {
  const table = new Map<string, { value: string; updated_at: number }>();
  const mockDb = {
    prepare(sql: string) {
      if (sql.startsWith("SELECT value FROM skin_kv WHERE key = ?")) {
        return {
          get(key: string) {
            const row = table.get(key);
            return row ? { value: row.value } : undefined;
          },
        };
      }
      if (sql.includes("WHERE key LIKE ? AND value = ?")) {
        return {
          get(prefixLike: string, value: string) {
            const prefix = prefixLike.replace(/%$/, "");
            for (const [k, v] of table.entries()) {
              if (k.startsWith(prefix) && v.value === value) return { key: k };
            }
            return undefined;
          },
        };
      }
      return {
        run(key: string, value: string, updatedAt: number) {
          table.set(key, { value, updated_at: updatedAt });
        },
      };
    },
  } as unknown as Database;

  table.set("skin_config_v1", { value: "{corrupt json", updated_at: 1 });
  const warnings: string[] = [];
  const store = createSkinConfigStore(mockDb, {
    warn(msg) {
      warnings.push(msg);
    },
  });

  const first = store.getConfig();
  assert.equal(isStockSkinConfig(first), true);
  assert.equal(warnings.length, 1);
  const backupKeys = [...table.keys()].filter((k) =>
    k.startsWith("skin_config_v1__corrupt_"),
  );
  assert.equal(backupKeys.length, 1);
  assert.equal(table.get(backupKeys[0])?.value, "{corrupt json");

  // Repeated reads do not duplicate identical corrupt backups.
  store.getConfig();
  const backupKeysAfterSecondRead = [...table.keys()].filter((k) =>
    k.startsWith("skin_config_v1__corrupt_"),
  );
  assert.equal(backupKeysAfterSecondRead.length, 1);
});

test("Concierge active tab and segmented pills use semantic var(--background) instead of hardcoded #ffffff", () => {
  const conciergeCssPath = path.resolve(
    root,
    "../concierge/components/ui/semantic-tones.css",
  );
  if (!fs.existsSync(conciergeCssPath)) return;
  const conciergeCss = fs.readFileSync(conciergeCssPath, "utf8");
  assert.doesNotMatch(
    conciergeCss,
    /\[role="tab"\]\[data-state="active"\][\s\S]*?light-dark\(\s*#ffffff/,
    "Concierge active tab pill must use var(--background) so warm light skins like Gruvbox Light stay cohesive",
  );
  assert.doesNotMatch(
    conciergeCss,
    /\.concierge-segmented\s+\[data-state="on"\][\s\S]*?light-dark\(\s*#ffffff/,
    "Concierge segmented active pill must use var(--background) instead of hardcoded #ffffff",
  );
  assert.match(
    conciergeCss,
    /\[role="tab"\]\[data-state="active"\][\s\S]*?light-dark\(\s*var\(--background\)/,
  );
  assert.match(
    conciergeCss,
    /\.concierge-segmented\s+\[data-state="on"\][\s\S]*?light-dark\(\s*var\(--background\)/,
  );
});
