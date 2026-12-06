import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function walkTsFiles(dirs: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) out.push(fullPath);
    }
  };
  for (const rel of dirs) walk(path.join(pluginRoot, rel));
  return out.sort();
}

describe("Evolve BB UI component & clipboard hygiene", () => {
  const uiFiles = walkTsFiles(["components", "lib/ui"]);

  it("uses @bb-ui primitives and SDK clipboard bridge without raw HTML form fallbacks", () => {
    const violations: string[] = [];
    for (const file of uiFiles) {
      const rel = path.relative(pluginRoot, file).replaceAll(path.sep, "/");
      const src = readFileSync(file, "utf8");
      if (/<(?:button|select|input|textarea|table|label)\b/.test(src)) {
        violations.push(`${rel}: raw HTML form/button element`);
      }
      if (/navigator\.clipboard|execCommand\s*\(\s*["']copy["']/.test(src)) {
        violations.push(`${rel}: manual clipboard helper instead of experimental_copyToClipboard`);
      }
    }
    assert.deepEqual(violations, []);
  });
});
