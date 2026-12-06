#!/usr/bin/env node
/**
 * Single-source-of-truth generator for `plugins/chatgpt-skin`:
 * Compiles stock `themes/chatgpt.css` Sections 2–4 (Light, Dark, Markdown
 * `.bb-code-highlight`) and `themes/chatgpt-code-{light,dark}.json` directly
 * from `lib/theme-engine.ts` so static plugin assets and runtime presets never
 * drift apart.
 *
 * Usage:
 *   node --experimental-strip-types scripts/sync-theme-tokens.mjs          # write
 *   node --experimental-strip-types scripts/sync-theme-tokens.mjs --check  # verify 0 drift
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createDefaultSkinConfig } from "../lib/presets.ts";
import {
  compileBaseThemeTokenSections,
  compileVscodeCodeTheme,
} from "../lib/theme-engine.ts";

const BEGIN_MARKER = "/* @generated:tokens:begin */";
const END_MARKER = "/* @generated:tokens:end */";

const pluginRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const cssPath = path.join(pluginRoot, "themes/chatgpt.css");
const lightCodePath = path.join(pluginRoot, "themes/chatgpt-code-light.json");
const darkCodePath = path.join(pluginRoot, "themes/chatgpt-code-dark.json");

const checkOnly = process.argv.includes("--check");

const defaults = createDefaultSkinConfig();
const generatedCssBlock = compileBaseThemeTokenSections(defaults);
const expectedLightCode = `${JSON.stringify(compileVscodeCodeTheme(defaults.light, "light"), null, 2)}\n`;
const expectedDarkCode = `${JSON.stringify(compileVscodeCodeTheme(defaults.dark, "dark"), null, 2)}\n`;

const currentCss = await readFile(cssPath, "utf8");
const beginIdx = currentCss.indexOf(BEGIN_MARKER);
const endIdx = currentCss.indexOf(END_MARKER);
if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) {
  console.error(
    `Missing ${BEGIN_MARKER} ... ${END_MARKER} markers in themes/chatgpt.css`,
  );
  process.exit(1);
}

const expectedCss =
  currentCss.slice(0, beginIdx + BEGIN_MARKER.length) +
  "\n" +
  generatedCssBlock +
  "\n" +
  currentCss.slice(endIdx);

const [currentLightCode, currentDarkCode] = await Promise.all([
  readFile(lightCodePath, "utf8"),
  readFile(darkCodePath, "utf8"),
]);

const drifts = [];
if (currentCss !== expectedCss) drifts.push("themes/chatgpt.css");
if (currentLightCode !== expectedLightCode) {
  drifts.push("themes/chatgpt-code-light.json");
}
if (currentDarkCode !== expectedDarkCode) {
  drifts.push("themes/chatgpt-code-dark.json");
}

if (checkOnly) {
  if (drifts.length > 0) {
    console.error(
      `[theme-tokens] Drift detected in: ${drifts.join(", ")}. Run: npm run sync:tokens`,
    );
    process.exit(1);
  }
  console.log("[theme-tokens] Passed (3 generated theme files in sync, 0 drift).");
  process.exit(0);
}

await Promise.all([
  writeFile(cssPath, expectedCss, "utf8"),
  writeFile(lightCodePath, expectedLightCode, "utf8"),
  writeFile(darkCodePath, expectedDarkCode, "utf8"),
]);
console.log(
  `[theme-tokens] Synced ${drifts.length} file(s)${drifts.length > 0 ? `: ${drifts.join(", ")}` : " (already up to date)"}.`,
);
