import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { STEWARD_CUSTOM_ICON_NAMES } from "../lib/ui/icons.ts";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

const PROVEN_BB_ICONS = new Set([
  "Activity",
  "AlertCircle",
  "AlertTriangle",
  "Archive",
  "ArchiveRestore",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowTurnBackward",
  "ArrowUp",
  "Briefcase",
  "Bug",
  "Calendar",
  "Check",
  "ChevronDown",
  "ChevronLeft",
  "ChevronRight",
  "ChevronUp",
  "Circle",
  "CircleQuestion",
  "CircleX",
  "Clock",
  "Cloud",
  "Code",
  "Columns2",
  "Copy",
  "CornerUpLeft",
  "Download",
  "Edit",
  "ExternalLink",
  "Eye",
  "File",
  "FileText",
  "Folder",
  "FolderGit",
  "FolderSync",
  "GitBranch",
  "GitMerge",
  "GitPullRequest",
  "GitPullRequestClosed",
  "GitPullRequestDraft",
  "GridView",
  "GripVertical",
  "Home",
  "Info",
  "Laptop",
  "Layers",
  "Link",
  "ListTodo",
  "Loading",
  "Lock",
  "Maximize2",
  "MessageSquare",
  "MessageSquarePlus",
  "Monitor",
  "MoreHorizontal",
  "Palette",
  "PanelRight",
  "Paperclip",
  "Pause",
  "Pin",
  "Play",
  "Plus",
  "Puzzle",
  "Repeat",
  "RotateCcw",
  "Search",
  "Settings",
  "ShieldCheck",
  "SlidersHorizontal",
  "Star",
  "Target",
  "Terminal",
  "Trash2",
  "Upload",
  "UserRound",
  "UserRoundPlus",
  "Users",
  "Workflow",
  "X",
  "Zap",
]);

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

function collectServerTsFiles(): string[] {
  const results: string[] = [];
  const serverEntry = path.join(PLUGIN_ROOT, "server.ts");
  if (existsSync(serverEntry)) results.push(serverEntry);
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.ts$/i.test(entry.name)) {
        results.push(full);
      }
    }
  };
  walk(path.join(PLUGIN_ROOT, "server"));
  return results;
}

function collectUiSourceFiles(): string[] {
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
  walk(path.join(PLUGIN_ROOT, "lib", "ui"));
  return results;
}

const REQUIRED_STEWARD_ICONS = [
  "steward-inbox",
  "steward-routines",
  "steward-console",
  "steward-channel",
  "steward-mecha",
  "steward-handoff",
  "steward-pause",
] as const;

const HARDCODED_HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g;

describe("Steward frontend bundle & repository hygiene", () => {
  it("emits dist/app.js with zero runtime Zod internals across all browser chunks", (t) => {
    const appBundlePath = path.join(DIST_DIR, "app.js");
    if (!existsSync(appBundlePath)) {
      t.skip("dist/app.js not built (run `bb plugin build .` locally)");
      return;
    }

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

  it("uses only proven built-in BB icons or registered steward-* icons so icons never silently fall back to Zap", () => {
    const allowed = new Set<string>([
      ...PROVEN_BB_ICONS,
      ...STEWARD_CUSTOM_ICON_NAMES,
    ]);
    const files = collectFrontendTsxFiles();
    const invalid: string[] = [];
    for (const file of files) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/<Icon\b[^>]*\bname="([A-Za-z0-9-]+)"/g)) {
        const iconName = match[1];
        if (iconName && !allowed.has(iconName)) {
          invalid.push(`${rel}:<Icon name="${iconName}">`);
        }
      }
      for (const match of content.matchAll(/\bicon:\s*"([A-Za-z0-9-]+)"/g)) {
        const iconName = match[1];
        if (iconName && !allowed.has(iconName)) {
          invalid.push(`${rel}:icon:"${iconName}"`);
        }
      }
      for (const match of content.matchAll(
        /<Icon\b[^>]*\bname=\{[^}]*\}/g,
      )) {
        for (const str of match[0].matchAll(/[?:]\s*"([A-Za-z0-9-]+)"/g)) {
          const iconName = str[1];
          if (iconName && !allowed.has(iconName)) {
            invalid.push(`${rel}:<Icon name={... "${iconName}"}>`);
          }
        }
      }
    }
    for (const file of collectServerTsFiles()) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/\bicon:\s*"([A-Za-z0-9-]+)"/g)) {
        const iconName = match[1];
        if (iconName && !allowed.has(iconName)) {
          invalid.push(`${rel}:icon:"${iconName}"`);
        }
      }
      for (const match of content.matchAll(/\bglyph:\s*"([A-Za-z0-9-]+)"/g)) {
        const iconName = match[1];
        if (iconName && !allowed.has(iconName)) {
          invalid.push(`${rel}:glyph:"${iconName}"`);
        }
      }
    }
    assert.deepEqual(invalid, [], `Unrecognized BB icon names found: ${invalid.join(", ")}`);
  });

  it("registers only namespaced steward-* custom icons and includes the required navigation/avatar set", () => {
    const names = [...STEWARD_CUSTOM_ICON_NAMES];
    assert.equal(new Set(names).size, names.length, "steward icon names must be unique");
    for (const name of names) {
      assert.equal(
        name.startsWith("steward-"),
        true,
        `Custom icon "${name}" must stay in the steward-* namespace`,
      );
    }
    for (const required of REQUIRED_STEWARD_ICONS) {
      assert.equal(
        names.includes(required),
        true,
        `Missing required custom icon "${required}"`,
      );
    }
    const iconsSource = readFileSync(path.join(PLUGIN_ROOT, "lib/ui/icons.ts"), "utf8");
    assert.equal(
      iconsSource.includes("app.experimental_icons.register"),
      true,
      "icons.ts must register custom icons via app.experimental_icons.register",
    );
  });

  it("has zero hardcoded hex colors in app.tsx, components/**, and lib/ui/**", () => {
    const violations: string[] = [];
    for (const file of collectUiSourceFiles()) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      const matches = content.match(HARDCODED_HEX_COLOR_RE) ?? [];
      if (matches.length > 0) {
        violations.push(`${rel}: ${matches.join(", ")}`);
      }
    }
    assert.deepEqual(violations, [], `Hardcoded hex colors found: ${violations.join("; ")}`);
  });
});
