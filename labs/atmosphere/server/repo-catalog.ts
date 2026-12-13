import type { Database } from "better-sqlite3";
import {
  CURATED_T3_REPOS,
  humanizeThemeFileName,
  parseGitHubRepoInput,
  themeRepoSourceSchema,
  type MarketThemeEntry,
  type ThemeRepoSource,
} from "../lib/domain/catalog-types.ts";
import {
  extractSwatchMetaFromRaw,
  fetchGitHubPublicText,
  isAllowedCatalogHost,
  scanGitHubRepoTree,
  tryFetchMakoIndex,
  type ExtractedSwatchMeta,
} from "./repo-fetcher.ts";

const CUSTOM_REPOS_KEY = "atmosphere_custom_repos_v1";
const REPO_CACHE_PREFIX = "atmosphere_repo_cache_v1:";
const SWATCH_CACHE_PREFIX = "atmosphere_swatch_cache_v1:";
const REPO_CACHE_TTL_MS = 30 * 60 * 1000;
const SWATCH_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CUSTOM_REPOS = 20;

interface CachedRepoPayload {
  fetchedAt: number;
  entries: MarketThemeEntry[];
}

interface SwatchCacheRecord extends ExtractedSwatchMeta {
  cachedAt: number;
}

export interface RepoBrowseResult {
  readonly entries: MarketThemeEntry[];
  readonly errors: Array<{ repoId: string; message: string }>;
  readonly stale: boolean;
}

export interface RepoCatalogLogger {
  warn(message: string): void;
}

export interface RepoCatalogService {
  listRepos(): ThemeRepoSource[];
  addCustomRepo(input: {
    repo: string;
    label?: string;
    kind?: "t3" | "bb" | "mixed";
  }): ThemeRepoSource;
  removeCustomRepo(repoId: string): ThemeRepoSource[];
  browseRepos(options?: { repoId?: string; forceRefresh?: boolean }): Promise<RepoBrowseResult>;
  hydrateSwatches(
    items: ReadonlyArray<{ rawUrl: string; format: "t3-json" | "bb-css" | "glsl" }>,
  ): Promise<Record<string, ExtractedSwatchMeta>>;
}

export function createRepoCatalogService(deps: {
  db: Database;
  log?: RepoCatalogLogger;
  fetchImpl?: typeof fetch;
}): RepoCatalogService {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const selectStmt = deps.db.prepare("SELECT value FROM atmosphere_kv WHERE key = ?");
  const upsertStmt = deps.db.prepare(
    `INSERT INTO atmosphere_kv (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );

  function readCustomRepos(): ThemeRepoSource[] {
    const row = selectStmt.get(CUSTOM_REPOS_KEY) as { value: string } | undefined;
    if (!row) return [];
    try {
      const parsed: unknown = JSON.parse(row.value);
      if (!Array.isArray(parsed)) return [];
      const repos: ThemeRepoSource[] = [];
      for (const item of parsed) {
        const res = themeRepoSourceSchema.safeParse(item);
        if (res.success && !res.data.builtin) repos.push(res.data);
      }
      return repos;
    } catch {
      return [];
    }
  }

  function writeCustomRepos(repos: ThemeRepoSource[]): void {
    const now = Date.now();
    upsertStmt.run(CUSTOM_REPOS_KEY, JSON.stringify(repos.slice(0, MAX_CUSTOM_REPOS)), now);
  }

  function listRepos(): ThemeRepoSource[] {
    const custom = readCustomRepos();
    const seen = new Set(CURATED_T3_REPOS.map((r) => r.id.toLowerCase()));
    return [...CURATED_T3_REPOS, ...custom.filter((r) => !seen.has(r.id.toLowerCase()))];
  }

  function readCachedSwatch(rawUrl: string): SwatchCacheRecord | null {
    const row = selectStmt.get(`${SWATCH_CACHE_PREFIX}${rawUrl}`) as
      | { value: string }
      | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as SwatchCacheRecord;
      if (Date.now() - parsed.cachedAt <= SWATCH_CACHE_TTL_MS) return parsed;
    } catch {
      // Ignore corrupt swatch entry.
    }
    return null;
  }

  function saveCachedSwatch(rawUrl: string, meta: ExtractedSwatchMeta): void {
    const now = Date.now();
    const payload: SwatchCacheRecord = { cachedAt: now, ...meta };
    upsertStmt.run(`${SWATCH_CACHE_PREFIX}${rawUrl}`, JSON.stringify(payload), now);
  }

  function mergeCachedSwatches(entries: MarketThemeEntry[]): MarketThemeEntry[] {
    return entries.map((entry) => {
      const cached = readCachedSwatch(entry.rawUrl);
      if (!cached) return entry;
      return {
        ...entry,
        ...(cached.name && entry.name === humanizeThemeFileName(entry.filePath)
          ? { name: cached.name }
          : {}),
        ...(cached.author && !entry.author ? { author: cached.author } : {}),
        ...(cached.description && !entry.description
          ? { description: cached.description }
          : {}),
        ...(cached.appearance && entry.appearance === "unknown"
          ? { appearance: cached.appearance }
          : {}),
        ...(cached.swatches && !entry.swatches ? { swatches: cached.swatches } : {}),
      };
    });
  }

  async function hydrateSwatches(
    items: ReadonlyArray<{ rawUrl: string; format: "t3-json" | "bb-css" | "glsl" }>,
  ): Promise<Record<string, ExtractedSwatchMeta>> {
    const out: Record<string, ExtractedSwatchMeta> = {};
    const toFetch: Array<{ rawUrl: string; format: "t3-json" | "bb-css" | "glsl" }> = [];
    for (const item of items.slice(0, 16)) {
      if (!isAllowedCatalogHost(item.rawUrl)) continue;
      const cached = readCachedSwatch(item.rawUrl);
      if (cached) {
        const { cachedAt: _, ...rest } = cached;
        out[item.rawUrl] = rest;
      } else {
        toFetch.push(item);
      }
    }

    const CONCURRENCY = 6;
    for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
      const slice = toFetch.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        slice.map(async (item) => {
          const fetched = await fetchGitHubPublicText(
            item.rawUrl,
            fetchImpl,
            256 * 1024,
            7000,
          );
          if (!fetched.ok) return null;
          const meta = extractSwatchMetaFromRaw(fetched.text, item.format);
          saveCachedSwatch(item.rawUrl, meta);
          return { rawUrl: item.rawUrl, meta };
        }),
      );
      for (const r of results) {
        if (r) out[r.rawUrl] = r.meta;
      }
    }
    return out;
  }

  async function fetchOneRepo(
    repo: ThemeRepoSource,
    forceRefresh: boolean,
  ): Promise<{ entries: MarketThemeEntry[]; error?: string; stale: boolean }> {
    const cacheKey = `${REPO_CACHE_PREFIX}${repo.id}`;
    let cached: CachedRepoPayload | null = null;
    const row = selectStmt.get(cacheKey) as { value: string } | undefined;
    if (row) {
      try {
        cached = JSON.parse(row.value) as CachedRepoPayload;
      } catch {
        cached = null;
      }
    }

    if (!forceRefresh && cached && Date.now() - cached.fetchedAt <= REPO_CACHE_TTL_MS) {
      return { entries: mergeCachedSwatches(cached.entries), stale: false };
    }

    const makoEntries = await tryFetchMakoIndex(repo, fetchImpl);
    if (makoEntries) {
      const now = Date.now();
      upsertStmt.run(
        cacheKey,
        JSON.stringify({ fetchedAt: now, entries: makoEntries }),
        now,
      );
      return { entries: mergeCachedSwatches(makoEntries), stale: false };
    }

    const scanned = await scanGitHubRepoTree(repo, fetchImpl);
    if (scanned.ok) {
      if (scanned.entries.length > 0 && scanned.entries.length <= 12) {
        await hydrateSwatches(
          scanned.entries.map((e) => ({ rawUrl: e.rawUrl, format: e.format })),
        );
      }
      const merged = mergeCachedSwatches(scanned.entries);
      const now = Date.now();
      upsertStmt.run(cacheKey, JSON.stringify({ fetchedAt: now, entries: merged }), now);
      return { entries: merged, stale: false };
    }

    if (cached) {
      deps.log?.warn(`atmosphere: using stale cache for ${repo.id}: ${scanned.message}`);
      return {
        entries: mergeCachedSwatches(cached.entries),
        error: scanned.message,
        stale: true,
      };
    }
    return { entries: [], error: scanned.message, stale: false };
  }

  return {
    listRepos,
    addCustomRepo({ repo, label, kind }) {
      const parsed = parseGitHubRepoInput(repo);
      if (!parsed) {
        throw new Error(
          "E_REPO_INVALID: 请输入有效的 GitHub 仓库地址（如 owner/repo 或 https://github.com/owner/repo）",
        );
      }
      const existing = listRepos().find(
        (r) => r.id.toLowerCase() === parsed.id.toLowerCase(),
      );
      if (existing) return existing;

      const nextRepo: ThemeRepoSource = {
        id: parsed.id,
        owner: parsed.owner,
        repo: parsed.repo,
        branch: parsed.branch,
        ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
        label: (label?.trim() || `${parsed.owner}/${parsed.repo}`).slice(0, 64),
        kind: kind ?? "mixed",
        builtin: false,
      };
      const custom = readCustomRepos();
      writeCustomRepos([nextRepo, ...custom]);
      return nextRepo;
    },
    removeCustomRepo(repoId) {
      if (CURATED_T3_REPOS.some((r) => r.id.toLowerCase() === repoId.toLowerCase())) {
        throw new Error(`E_BUILTIN_IMMUTABLE: 内置策展市场源 "${repoId}" 不可移除`);
      }
      const next = readCustomRepos().filter(
        (r) => r.id.toLowerCase() !== repoId.toLowerCase(),
      );
      writeCustomRepos(next);
      return listRepos();
    },
    async browseRepos(options) {
      const allRepos = listRepos();
      const targetRepos = options?.repoId
        ? allRepos.filter((r) => r.id.toLowerCase() === options.repoId!.toLowerCase())
        : allRepos;

      const results = await Promise.all(
        targetRepos.map(async (repo) => ({
          repoId: repo.id,
          ...(await fetchOneRepo(repo, Boolean(options?.forceRefresh))),
        })),
      );

      const entries: MarketThemeEntry[] = [];
      const errors: Array<{ repoId: string; message: string }> = [];
      let stale = false;
      for (const r of results) {
        entries.push(...r.entries);
        if (r.error) errors.push({ repoId: r.repoId, message: r.error });
        if (r.stale) stale = true;
      }
      return { entries, errors, stale };
    },
    hydrateSwatches,
  };
}
