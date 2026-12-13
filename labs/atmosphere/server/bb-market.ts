import { ATMOSPHERE_MANAGED_THEME_ID, ATMOSPHERE_PLUGIN_ID } from "../lib/constants.ts";
import {
  classifyBbVisualPlugin,
  extractGitHubRepoSlug,
  type BbMarketThemePlugin,
  type HostThemeEntry,
} from "../lib/domain/catalog-types.ts";

const BB_BUILTIN_THEMES: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly description: string;
}> = [
  { id: "default", name: "Default", description: "BB 标准默认外观" },
  { id: "nord", name: "Nord", description: "冷调北极蓝配色" },
  { id: "dracula", name: "Dracula", description: "高对比暗紫粉配色" },
  { id: "solarized", name: "Solarized", description: "均衡明暗经典配色" },
  { id: "gruvbox", name: "Gruvbox", description: "暖调复古大地色系" },
  { id: "catppuccin", name: "Catppuccin", description: "柔和粉彩（Latte / Mocha）" },
];

interface RawCatalogSearchEntry {
  entryId: string;
  pluginId: string;
  displayName: string;
  description: string;
  categoryId?: string | null;
  category?: string | null;
  marketplace: string;
  marketplaceDisplayName?: string;
  official?: boolean;
  author?: { name?: string | null; url?: string | null } | null;
  repositoryUrl?: string | null;
  screenshots?: ReadonlyArray<string>;
  installs?: number | null;
  installed?: boolean;
  source?: string;
}

export interface BbMarketSdkLike {
  theme?: {
    catalog(): Promise<{
      active?: { themeId?: string | null } | null;
      builtInThemes?: ReadonlyArray<{ id: string; name: string; description?: string }>;
      custom?: ReadonlyArray<string>;
      plugins?: ReadonlyArray<{
        id: string;
        pluginId?: string;
        name: string;
        description?: string | null;
      }>;
    }>;
    set(themeId: string): Promise<unknown>;
  };
  plugins?: {
    list(): Promise<{
      plugins: ReadonlyArray<{ id: string; name: string; enabled: boolean }>;
    }>;
    catalog?: {
      search(args: { query: string }): Promise<
        { results?: ReadonlyArray<RawCatalogSearchEntry> } | ReadonlyArray<RawCatalogSearchEntry>
      >;
      installPlan(args: { entryId: string; marketplace?: string }): Promise<unknown>;
      startInstall(args: {
        entryId: string;
        marketplace?: string;
        confirmedSource?: unknown;
      }): Promise<{ id: string; displayName: string; state: string }>;
    };
  };
}

export async function listHostThemesFromSdk(sdk: BbMarketSdkLike): Promise<{
  activeThemeId: string | null;
  themes: HostThemeEntry[];
}> {
  if (!sdk.theme) {
    return { activeThemeId: null, themes: [] };
  }
  const catalog = await sdk.theme.catalog();
  const activeThemeId = catalog.active?.themeId ?? null;
  const themes: HostThemeEntry[] = [];

  const builtins =
    catalog.builtInThemes && catalog.builtInThemes.length > 0
      ? catalog.builtInThemes
      : BB_BUILTIN_THEMES;
  for (const b of builtins) {
    themes.push({
      id: b.id,
      name: b.name,
      description: b.description ?? "BB 内置主题",
      kind: "builtin",
      active: activeThemeId === b.id,
    });
  }

  for (const p of catalog.plugins ?? []) {
    themes.push({
      id: p.id,
      name: p.name,
      description: p.description ?? "BB 插件提供的主题",
      kind: "plugin",
      ...(p.pluginId ? { pluginId: p.pluginId } : {}),
      active: activeThemeId === p.id,
    });
  }

  for (const customId of catalog.custom ?? []) {
    if (customId === ATMOSPHERE_MANAGED_THEME_ID) continue;
    themes.push({
      id: customId,
      name: customId,
      description: "本地 BB 自定义主题目录",
      kind: "custom",
      active: activeThemeId === customId,
    });
  }

  return { activeThemeId, themes };
}

export async function listBbMarketplaceThemesFromSdk(
  sdk: BbMarketSdkLike,
): Promise<BbMarketThemePlugin[]> {
  if (!sdk.plugins?.catalog) return [];

  const [rawSearch, listed] = await Promise.all([
    sdk.plugins.catalog.search({ query: "" }),
    sdk.plugins.list().catch(() => ({ plugins: [] as Array<{ id: string; enabled: boolean }> })),
  ]);

  const entries: ReadonlyArray<RawCatalogSearchEntry> = Array.isArray(rawSearch)
    ? rawSearch
    : rawSearch && typeof rawSearch === "object" && "results" in rawSearch && Array.isArray(rawSearch.results)
      ? rawSearch.results
      : [];

  const installedMap = new Map(listed.plugins.map((p) => [p.id, p.enabled]));
  const result: BbMarketThemePlugin[] = [];

  for (const item of entries) {
    const isThemeCategory =
      item.categoryId === "themes-appearance" ||
      item.categoryId === "themes-and-appearance" ||
      item.category === "Themes & Appearance";
    if (!isThemeCategory) continue;
    if (item.pluginId === ATMOSPHERE_PLUGIN_ID) continue;

    const installed = Boolean(item.installed) || installedMap.has(item.pluginId);
    const enabled = installedMap.get(item.pluginId) ?? false;
    const repoUrl = item.repositoryUrl ?? null;

    result.push({
      entryId: item.entryId,
      pluginId: item.pluginId,
      displayName: item.displayName,
      description: item.description,
      subCategory: classifyBbVisualPlugin({
        pluginId: item.pluginId,
        displayName: item.displayName,
        description: item.description,
      }),
      marketplace: item.marketplace,
      marketplaceDisplayName: item.marketplaceDisplayName ?? item.marketplace,
      official: Boolean(item.official),
      authorName: item.author?.name ?? "Community",
      authorUrl: item.author?.url ?? null,
      repositoryUrl: repoUrl,
      repoSlug: extractGitHubRepoSlug(repoUrl),
      screenshots: (item.screenshots ?? []).slice(0, 6),
      installs: typeof item.installs === "number" ? item.installs : null,
      installed,
      enabled,
      source: item.source ?? item.entryId,
    });
  }

  result.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    const ia = a.installs ?? -1;
    const ib = b.installs ?? -1;
    if (ia !== ib) return ib - ia;
    return a.displayName.localeCompare(b.displayName);
  });

  return result;
}
