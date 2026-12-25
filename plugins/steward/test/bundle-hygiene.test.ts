import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "../..");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");
const CHUNKS_DIR = path.join(DIST_DIR, "chunks");

const FORBIDDEN_ZOD_MARKERS = [
  "Zod" + "Error",
  "$Zod" + "Type",
  "Zod" + "Object",
  "safeParse" + "Async",
];

const FORBIDDEN_SLOTS = [
  "experimental_" + "threadList",
  "experimental_" + "sidebarNavigation",
];

const FORBIDDEN_LEGACY_NAMES = [
  "bb-plugin-" + "bots",
  "bb " + "bot",
];

const RAW_HTML_CONTROL_RE = /<(?:button|input|select|textarea)(?=[\s/>])/g;

function collectJsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(full);
    }
  }
  return results;
}

function collectPluginSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "bb-ui" ||
      entry.name === ".git"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectPluginSourceFiles(full, out);
    } else if (
      entry.isFile() &&
      /\.(?:ts|tsx|js|mjs|json|md)$/i.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

function collectFrontendTsxFiles(): string[] {
  const results: string[] = [];
  const appPath = path.join(PLUGIN_ROOT, "app.tsx");
  if (existsSync(appPath)) results.push(appPath);
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.tsx?$/i.test(entry.name)) {
        results.push(full);
      }
    }
  };
  walk(path.join(PLUGIN_ROOT, "components"));
  return results;
}

describe("Steward frontend bundle & repository hygiene", () => {
  it("emits dist/app.js with zero runtime Zod internals across all browser chunks", () => {
    const appBundlePath = path.join(DIST_DIR, "app.js");
    assert.equal(existsSync(appBundlePath), true, "dist/app.js must exist (run build before test)");

    const browserFiles = [appBundlePath, ...collectJsFiles(CHUNKS_DIR)];
    for (const file of browserFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(PLUGIN_ROOT, file);
      for (const marker of FORBIDDEN_ZOD_MARKERS) {
        assert.equal(
          content.includes(marker),
          false,
          `Frontend bundle ${rel} must not contain runtime Zod marker "${marker}"`,
        );
      }
    }
  });

  it("uses @bb-ui/* exclusively with zero raw HTML form controls in app.tsx or components/", () => {
    const files = collectFrontendTsxFiles();
    assert.ok(files.length > 0, "Expected frontend TSX files to exist");
    for (const file of files) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      const matches = content.match(RAW_HTML_CONTROL_RE) ?? [];
      assert.equal(
        matches.length,
        0,
        `File ${rel} must not contain raw HTML control tags (found: ${matches.join(", ")})`,
      );
    }
  });

  it("keeps plugins/steward/server/ completely untouched relative to Wave 2 baseline 3d45e48", () => {
    let baselineAvailable = true;
    try {
      execFileSync("git", ["cat-file", "-e", "3d45e48^{commit}"], {
        cwd: REPO_ROOT,
        stdio: "ignore",
      });
    } catch {
      baselineAvailable = false;
    }
    if (!baselineAvailable) return;

    const diff = execFileSync("git", ["diff", "--name-only", "3d45e48"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const touchedServer = diff
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("plugins/steward/server/") || line === "plugins/steward/server.ts");
    assert.deepEqual(touchedServer, [], "Wave 3 must not modify plugins/steward/server/**");
  });

  it("never registers exclusive Harbor-conflicting slots or retains legacy naming", () => {
    const files = collectPluginSourceFiles(PLUGIN_ROOT);
    for (const file of files) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      for (const slot of FORBIDDEN_SLOTS) {
        if (rel === "docs/ARCHITECTURE.md" || rel === "PLUGIN_OVERVIEW.md") {
          continue;
        }
        assert.equal(
          content.includes(slot),
          false,
          `File ${rel} must not reference forbidden slot "${slot}"`,
        );
      }
      for (const legacy of FORBIDDEN_LEGACY_NAMES) {
        assert.equal(
          content.toLowerCase().includes(legacy),
          false,
          `File ${rel} must not contain legacy identifier "${legacy}"`,
        );
      }
    }
  });
});
