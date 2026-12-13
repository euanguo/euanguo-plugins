import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const uiFiles = [
  "app.tsx",
  "components/ui-plan-card.tsx",
  "components/ui-tool-renderer.tsx",
  "components/ui-artifacts-tab.tsx",
  "components/ui-telemetry-primitives.tsx",
  "components/ui-telemetry-slots.tsx",
];

test("antigravity-pro UI modules subscribe to @bb-ui/* and avoid raw native controls", () => {
  const manifest = JSON.parse(readFileSync(path.join(pluginRoot, "bb-ui.json"), "utf8"));
  assert.ok(Array.isArray(manifest.items) && manifest.items.length > 0);
  for (const item of manifest.items) {
    assert.ok(
      existsSync(path.join(pluginRoot, "bb-ui/components/ui", `${item}.tsx`)),
      `Missing synced @bb-ui primitive: ${item}`,
    );
  }

  const violations = [];
  for (const rel of uiFiles) {
    const src = readFileSync(path.join(pluginRoot, rel), "utf8");
    if (/<button\b/.test(src)) violations.push(`${rel}: raw <button>`);
    if (/<select\b/.test(src)) violations.push(`${rel}: raw <select>`);
    if (/<input\b/.test(src)) violations.push(`${rel}: raw <input>`);
    if (/<table\b/.test(src)) violations.push(`${rel}: raw <table>`);
    if (/<label\b/.test(src)) violations.push(`${rel}: raw <label>`);
    if (/RefreshGlyph/.test(src)) violations.push(`${rel}: custom RefreshGlyph SVG`);
    if (/navigator\.clipboard|execCommand\s*\(\s*["']copy["']/.test(src)) {
      violations.push(`${rel}: manual clipboard fallback`);
    }
    for (const match of src.matchAll(/<TabsList\b[^>]*>/g)) {
      if (/\bh-(?:7|8|9|10)\b/.test(match[0]) && !/\bh-auto\b/.test(match[0])) {
        violations.push(`${rel}: fixed height <TabsList> without h-auto`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
