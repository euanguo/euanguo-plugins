import type {
  MarketThemeEntry,
  MarketThemeSwatches,
  ThemeRepoSource,
} from "../lib/domain/catalog-types.ts";
import { classifyRepoThemeFile, humanizeThemeFileName } from "../lib/domain/catalog-types.ts";
import { cssColorToHex } from "../lib/domain/t3-adapter.ts";

const MAX_REPO_ENTRIES = 240;

export interface ExtractedSwatchMeta {
  name?: string;
  author?: string;
  description?: string;
  appearance?: "dark" | "light" | "dual";
  swatches?: MarketThemeSwatches;
}

function encodePathSegments(filePath: string): string {
  return filePath
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export function isAllowedCatalogHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return host === "api.github.com" || host === "raw.githubusercontent.com";
  } catch {
    return false;
  }
}

export async function fetchGitHubPublicText(
  url: string,
  fetchImpl: typeof fetch,
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 12_000,
): Promise<
  | { ok: true; text: string; status: number }
  | { ok: false; status: number; message: string }
> {
  if (!isAllowedCatalogHost(url)) {
    return { ok: false, status: 400, message: "Only GitHub public endpoints are permitted." };
  }
  const attempt = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        signal: controller.signal,
        redirect: "follow",
        headers: {
          Accept: "application/vnd.github+json, application/json, text/plain, */*",
          "User-Agent": "bb-plugin-atmosphere/0.2",
        },
      });
      if (!isAllowedCatalogHost(res.url || url)) {
        return { ok: false as const, status: 403, message: "Redirected outside GitHub endpoints." };
      }
      if (!res.ok) {
        return { ok: false as const, status: res.status, message: `HTTP ${res.status}` };
      }
      const text = await res.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        return { ok: false as const, status: 413, message: "Remote index exceeded size budget." };
      }
      return { ok: true as const, text, status: res.status };
    } catch (error) {
      return {
        ok: false as const,
        status: 0,
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attempt();
  if (first.ok || (first.status !== 0 && first.status < 500)) {
    return first;
  }
  await new Promise((r) => setTimeout(r, 350));
  return attempt();
}

function extractCssVar(css: string, names: readonly string[]): string | undefined {
  for (const name of names) {
    const re = new RegExp(
      `${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:\\s*([^;\\n}]+)`,
      "i",
    );
    const m = re.exec(css);
    if (m?.[1]) {
      const hex = cssColorToHex(m[1].replace(/!important/i, "").trim(), "");
      if (hex) return hex;
    }
  }
  return undefined;
}

export function extractSwatchMetaFromRaw(
  rawText: string,
  format: "t3-json" | "bb-css" | "glsl",
): ExtractedSwatchMeta {
  if (format === "t3-json") {
    try {
      const obj = JSON.parse(rawText) as Record<string, unknown>;
      const colors =
        obj.colors && typeof obj.colors === "object"
          ? (obj.colors as Record<string, string>)
          : {};
      const variants =
        obj.variants && typeof obj.variants === "object"
          ? (obj.variants as { light?: unknown; dark?: unknown })
          : undefined;
      const appRaw =
        obj.appearance === "light"
          ? "light"
          : obj.appearance === "dark"
            ? "dark"
            : undefined;
      const hasBoth = Boolean(
        (appRaw === "dark" && variants?.light) ||
          (appRaw === "light" && variants?.dark),
      );
      const canvas = cssColorToHex(
        (colors.canvas ??
          (typeof obj.canvas === "string" ? obj.canvas : undefined)) as
          | string
          | undefined,
        "",
      );
      const accent = cssColorToHex(
        (colors.accent ??
          (typeof obj.accent === "string" ? obj.accent : undefined) ??
          colors.focus) as string | undefined,
        "",
      );
      const sidebar = cssColorToHex(colors.sidebar ?? colors.chrome, "");
      const card = cssColorToHex(
        colors.surface ?? colors.surfaceRaised ?? colors.messageSurface,
        "",
      );
      const ink = cssColorToHex(colors.text ?? colors.messageForeground, "");

      return {
        ...(typeof obj.name === "string" && obj.name.trim()
          ? { name: obj.name.trim().slice(0, 80) }
          : {}),
        ...(typeof obj.author === "string" && obj.author.trim()
          ? { author: obj.author.trim().slice(0, 64) }
          : {}),
        ...(typeof obj.description === "string" && obj.description.trim()
          ? { description: obj.description.trim().slice(0, 240) }
          : {}),
        ...(hasBoth ? { appearance: "dual" } : appRaw ? { appearance: appRaw } : {}),
        ...(canvas && accent
          ? {
              swatches: {
                canvas,
                accent,
                ...(sidebar ? { sidebar } : {}),
                ...(card ? { card } : {}),
                ...(ink ? { ink } : {}),
              },
            }
          : {}),
      };
    } catch {
      return {};
    }
  }

  if (format === "bb-css") {
    const canvas = extractCssVar(rawText, ["--canvas", "--background"]);
    const accent = extractCssVar(rawText, ["--primary", "--accent", "--ring"]);
    const sidebar = extractCssVar(rawText, ["--sidebar"]);
    const card = extractCssVar(rawText, ["--card"]);
    const ink = extractCssVar(rawText, ["--ink", "--foreground"]);
    const hasDark = /\.dark\b|prefers-color-scheme\s*:\s*dark/i.test(rawText);
    const hasLight = /:root\b|\.light\b/i.test(rawText);
    return {
      appearance: hasDark && hasLight ? "dual" : hasDark ? "dark" : "light",
      ...(canvas && accent
        ? {
            swatches: {
              canvas,
              accent,
              ...(sidebar ? { sidebar } : {}),
              ...(card ? { card } : {}),
              ...(ink ? { ink } : {}),
            },
          }
        : {}),
    };
  }

  return {};
}

export async function tryFetchMakoIndex(
  repo: ThemeRepoSource,
  fetchImpl: typeof fetch,
): Promise<MarketThemeEntry[] | null> {
  if (repo.subpath) return null;
  const indexUrl = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.branch}/themes.json`;
  const res = await fetchGitHubPublicText(indexUrl, fetchImpl, 1024 * 1024, 8000);
  if (!res.ok) return null;
  try {
    const parsed = JSON.parse(res.text);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const entries: MarketThemeEntry[] = [];
    for (const item of parsed.slice(0, MAX_REPO_ENTRIES)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const file = typeof rec.file === "string" ? rec.file.replace(/^\/+/, "") : "";
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      if (!file || !name) continue;
      const rawUrl = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.branch}/${encodePathSegments(file)}`;
      const preview =
        typeof rec.preview === "string" && rec.preview.trim()
          ? `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.branch}/${encodePathSegments(rec.preview.replace(/^\/+/, ""))}`
          : undefined;
      const appearance =
        rec.appearance === "light"
          ? "light"
          : rec.appearance === "dark"
            ? "dark"
            : "unknown";
      entries.push({
        id: `${repo.id}:${typeof rec.id === "string" ? rec.id : file}`.slice(0, 160),
        name: name.slice(0, 80),
        author: (typeof rec.author === "string" ? rec.author : repo.owner).slice(0, 64),
        description: (
          typeof rec.about === "string"
            ? rec.about
            : typeof rec.description === "string"
              ? rec.description
              : ""
        ).slice(0, 240),
        repoId: repo.id,
        repoLabel: repo.label,
        format: "t3-json",
        appearance,
        ...(typeof rec.group === "string" && rec.group.trim()
          ? { group: rec.group.trim().slice(0, 48) }
          : {}),
        rawUrl,
        ...(preview ? { previewUrl: preview } : {}),
        filePath: file,
      });
    }
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

export async function scanGitHubRepoTree(
  repo: ThemeRepoSource,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; entries: MarketThemeEntry[] } | { ok: false; message: string }> {
  let branch = repo.branch || "main";
  let treeUrl = `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  let res = await fetchGitHubPublicText(treeUrl, fetchImpl, 4 * 1024 * 1024, 10_000);

  if (!res.ok && (res.status === 404 || res.status === 409)) {
    const metaRes = await fetchGitHubPublicText(
      `https://api.github.com/repos/${repo.owner}/${repo.repo}`,
      fetchImpl,
      256 * 1024,
      7000,
    );
    if (metaRes.ok) {
      try {
        const meta = JSON.parse(metaRes.text) as { default_branch?: string };
        if (meta.default_branch && meta.default_branch !== branch) {
          branch = meta.default_branch;
          treeUrl = `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
          res = await fetchGitHubPublicText(treeUrl, fetchImpl, 4 * 1024 * 1024, 10_000);
        }
      } catch {
        // Keep original failure.
      }
    }
  }

  if (!res.ok) {
    return { ok: false, message: `无法读取 ${repo.owner}/${repo.repo} (${res.message})` };
  }

  let treeItems: Array<{ path?: string; type?: string }> = [];
  try {
    const body = JSON.parse(res.text) as { tree?: Array<{ path?: string; type?: string }> };
    treeItems = Array.isArray(body.tree) ? body.tree : [];
  } catch {
    return { ok: false, message: `仓库索引 JSON 解析失败 (${repo.id})` };
  }

  const entries: MarketThemeEntry[] = [];
  for (const node of treeItems) {
    if (node.type !== "blob" || !node.path) continue;
    const format = classifyRepoThemeFile(node.path, repo.subpath);
    if (!format) continue;
    const rawUrl = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${encodeURIComponent(branch)}/${encodePathSegments(node.path)}`;
    entries.push({
      id: `${repo.id}:${node.path}`.slice(0, 160),
      name: humanizeThemeFileName(node.path),
      author: "",
      description: "",
      repoId: repo.id,
      repoLabel: repo.label,
      format,
      appearance: "unknown",
      rawUrl,
      filePath: node.path,
    });
    if (entries.length >= MAX_REPO_ENTRIES) break;
  }

  return { ok: true, entries };
}
