import { z } from "zod";

const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const SAFE_SUBPATH_RE = /^[A-Za-z0-9_./-]+$/;

export const themeRepoSourceSchema = z.object({
  id: z.string().min(3).max(160),
  owner: z.string().min(1).max(64),
  repo: z.string().min(1).max(100),
  branch: z.string().min(1).max(80).default("main"),
  subpath: z.string().max(160).optional(),
  label: z.string().min(1).max(64),
  kind: z.enum(["t3", "bb", "mixed"]),
  builtin: z.boolean(),
  description: z.string().max(180).optional(),
});
export type ThemeRepoSource = z.infer<typeof themeRepoSourceSchema>;

export const marketThemeSwatchesSchema = z.object({
  canvas: z.string(),
  sidebar: z.string().optional(),
  card: z.string().optional(),
  accent: z.string(),
  ink: z.string().optional(),
});
export type MarketThemeSwatches = z.infer<typeof marketThemeSwatchesSchema>;

export const marketThemeEntrySchema = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(80),
  author: z.string().max(64),
  description: z.string().max(240),
  repoId: z.string().min(1).max(160),
  repoLabel: z.string().min(1).max(64),
  format: z.enum(["t3-json", "bb-css", "glsl"]),
  appearance: z.enum(["dark", "light", "dual", "unknown"]),
  group: z.string().max(48).optional(),
  rawUrl: z.string().url().max(512),
  previewUrl: z.string().url().max(512).optional(),
  swatches: marketThemeSwatchesSchema.optional(),
  filePath: z.string().max(240),
});
export type MarketThemeEntry = z.infer<typeof marketThemeEntrySchema>;

export const hostThemeEntrySchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(80),
  description: z.string().max(240),
  kind: z.enum(["builtin", "custom", "plugin"]),
  pluginId: z.string().max(80).optional(),
  active: z.boolean(),
});
export type HostThemeEntry = z.infer<typeof hostThemeEntrySchema>;

export const bbMarketSubCategorySchema = z.enum(["theme-skin", "backdrop-fx", "icons-ui"]);
export type BbMarketSubCategory = z.infer<typeof bbMarketSubCategorySchema>;

export const bbMarketThemePluginSchema = z.object({
  entryId: z.string(),
  pluginId: z.string(),
  displayName: z.string(),
  description: z.string(),
  subCategory: bbMarketSubCategorySchema,
  marketplace: z.string(),
  marketplaceDisplayName: z.string(),
  official: z.boolean(),
  authorName: z.string(),
  authorUrl: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  repoSlug: z.string().nullable(),
  screenshots: z.array(z.string()).max(6),
  installs: z.number().int().nonnegative().nullable(),
  installed: z.boolean(),
  enabled: z.boolean(),
  source: z.string(),
});
export type BbMarketThemePlugin = z.infer<typeof bbMarketThemePluginSchema>;

export const CURATED_T3_REPOS: readonly ThemeRepoSource[] = [
  {
    id: "mako-code/t3code-themes",
    owner: "mako-code",
    repo: "t3code-themes",
    branch: "main",
    label: "Somnus 主题集",
    kind: "t3",
    builtin: true,
    description: "160+ 套带场景动效与官方预览图的 Somnus T3 主题集合",
  },
  {
    id: "SunkenInTime/t3-themes",
    owner: "SunkenInTime",
    repo: "t3-themes",
    branch: "main",
    subpath: "themes",
    label: "T3 社区市场",
    kind: "t3",
    builtin: true,
    description: "T3 Code 社区投稿市场，含 Antigravity Winter、Axolotl Pond 等",
  },
  {
    id: "Dave93/t3code-themes",
    owner: "Dave93",
    repo: "t3code-themes",
    branch: "main",
    subpath: "dist",
    label: "Dave93 精选",
    kind: "t3",
    builtin: true,
    description: "Blueprint、Canopy、Orbit、Pixel Quest、Sage Paper 等高完成度主题",
  },
  {
    id: "dracula/t3code",
    owner: "dracula",
    repo: "t3code",
    branch: "main",
    label: "Dracula 官方",
    kind: "t3",
    builtin: true,
    description: "Dracula 官方 T3 Code 配色主题",
  },
];

export interface ParsedGitHubRepoRef {
  readonly id: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly subpath?: string;
}

/**
 * Parses `owner/repo`, `https://github.com/owner/repo`, or
 * `https://github.com/owner/repo/tree/<branch>/<subpath>` safely.
 */
export function parseGitHubRepoInput(raw: string): ParsedGitHubRepoRef | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed.length > 300 || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return null;
  }

  let owner = "";
  let repo = "";
  let branch = "main";
  let subpath: string | undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== "github.com") return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    owner = segments[0]!;
    repo = segments[1]!.replace(/\.git$/i, "");
    if (segments[2] === "tree" && segments.length >= 4) {
      branch = segments[3]!;
      const rest = segments.slice(4).join("/");
      if (rest) subpath = rest;
    }
  } else {
    const clean = trimmed.replace(/^github\.com\//i, "");
    const parts = clean.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    owner = parts[0]!;
    repo = parts[1]!.replace(/\.git$/i, "");
    if (parts.length > 2) {
      subpath = parts.slice(2).join("/");
    }
  }

  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  if (!REPO_SEGMENT_RE.test(branch) || branch === "." || branch === "..") return null;
  if (subpath !== undefined) {
    if (!SAFE_SUBPATH_RE.test(subpath) || subpath.split("/").some((s) => s === "." || s === "..")) {
      return null;
    }
  }

  const id = subpath ? `${owner}/${repo}/${subpath}` : `${owner}/${repo}`;
  return {
    id,
    owner,
    repo,
    branch,
    ...(subpath ? { subpath } : {}),
  };
}

export function extractGitHubRepoSlug(url: string | null | undefined): string | null {
  if (!url) return null;
  const parsed = parseGitHubRepoInput(url);
  if (!parsed) return null;
  return parsed.subpath ? `${parsed.owner}/${parsed.repo}/${parsed.subpath}` : `${parsed.owner}/${parsed.repo}`;
}

export function classifyBbVisualPlugin(input: {
  pluginId: string;
  displayName: string;
  description: string;
}): BbMarketSubCategory {
  const title = `${input.pluginId} ${input.displayName}`.toLowerCase();
  const haystack = `${title} ${input.description}`.toLowerCase();
  if (/\b(skin|theme|palette|monokai|ayu|dracula|nord|catppuccin|gruvbox|solarized|tokyo)\b/.test(title)) {
    if (!/\b(glass|transparen|ambient|aura|backdrop|haze|prism|preview)\b/.test(title)) {
      return "theme-skin";
    }
  }
  if (
    /\b(icon|icons|emoji|asciimoji|vim|bbium|auto-hide|panel|painting|art day|favicon|monogram|fonts?)\b/.test(
      title,
    ) ||
    /\b(icon|icons|emoji|asciimoji|vim|bbium|auto-hide|painting|favicon|monogram)\b/.test(haystack)
  ) {
    return "icons-ui";
  }
  if (
    /\b(shader|ambient|aura|backdrop|haze|glass|transparen|prism|frame|motion|video|gif|particle|snow|rain|sakura|blur|frosted)\b/.test(
      haystack,
    )
  ) {
    return "backdrop-fx";
  }
  return "theme-skin";
}

const IGNORED_JSON_NAMES = new Set([
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "jsconfig.json",
  "manifest.json",
  "knip.json",
  "bb-ui.json",
  "themes.json",
  "biome.json",
  "vercel.json",
  "components.json",
  "deno.json",
  "composer.json",
  "pierre-light.json",
  "pierre-dark.json",
  "config.json",
  "settings.json",
  "schema.json",
]);

/**
 * Classifies a repository tree path into an importable Atmosphere theme asset format,
 * filtering out build configs, tests, node_modules, and lockfiles.
 */
export function classifyRepoThemeFile(
  filePath: string,
  subpathFilter?: string,
): "t3-json" | "bb-css" | "glsl" | null {
  const norm = filePath.replace(/^\/+/, "");
  if (subpathFilter) {
    const prefix = subpathFilter.replace(/^\/+|\/+$/g, "");
    if (norm !== prefix && !norm.startsWith(`${prefix}/`)) return null;
  }

  const lower = norm.toLowerCase();
  const segments = lower.split("/");
  if (
    segments.some(
      (s) =>
        s.startsWith(".") ||
        s === "node_modules" ||
        s === "test" ||
        s === "tests" ||
        s === "__tests__" ||
        s === "fixtures" ||
        s === "vendor" ||
        s === "convex" ||
        s === "scripts" ||
        s === "public",
    )
  ) {
    return null;
  }

  const filename = segments[segments.length - 1] ?? "";
  if (!filename) return null;

  if (filename.endsWith(".glsl") || filename.endsWith(".frag") || filename.endsWith(".fs")) {
    return "glsl";
  }

  if (filename === "theme.css" || (filename.endsWith(".css") && segments.some((s) => s.includes("theme")))) {
    if (filename === "global.css" || filename === "app.css" || filename === "index.css") return null;
    return "bb-css";
  }

  if (filename.endsWith(".json")) {
    if (IGNORED_JSON_NAMES.has(filename)) return null;
    if (filename.endsWith(".meta.json") || filename.startsWith("tsconfig.")) return null;
    if (segments.includes("src") && !segments.includes("themes")) return null;
    return "t3-json";
  }

  return null;
}

export function humanizeThemeFileName(filePath: string): string {
  const segments = filePath.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? filePath;
  const stem = last.replace(/\.(json|css|glsl|frag|fs)$/i, "");
  const effective =
    stem.toLowerCase() === "theme" && segments.length >= 2
      ? segments[segments.length - 2]!
      : stem;
  return effective
    .replace(/[-_]+/g, " ")
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .trim()
    .slice(0, 64) || "Untitled Theme";
}
