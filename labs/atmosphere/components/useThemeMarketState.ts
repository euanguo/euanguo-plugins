import { useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import type {
  BbMarketThemePlugin,
  MarketThemeEntry,
  ThemeRepoSource,
} from "../lib/domain/catalog-types.ts";
import type { AtmosphereConfig } from "../lib/domain/pack-schema.ts";
import { publishAtmosphereConfig } from "../lib/runtime/bridge.ts";
import type { atmosphereRpcContract } from "../server/contract.ts";
import type { BbPluginInstallPlanSummary } from "./BbMarketView.tsx";

export type StudioTab = "library" | "market" | "bb-market" | "fx";

export function useThemeMarketState(deps: {
  tab: StudioTab;
  setTab: (tab: StudioTab) => void;
  setConfig: (next: AtmosphereConfig) => void;
  hydrateCore: () => void;
}) {
  const rpc = useRpc<typeof atmosphereRpcContract>();
  const [repos, setRepos] = useState<ThemeRepoSource[]>([]);
  const [marketEntries, setMarketEntries] = useState<MarketThemeEntry[]>([]);
  const [marketErrors, setMarketErrors] = useState<Array<{ repoId: string; message: string }>>([]);
  const [marketStale, setMarketStale] = useState(false);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketLoaded, setMarketLoaded] = useState(false);
  const [selectedRepoId, setSelectedRepoId] = useState("all");

  const [bbPlugins, setBbPlugins] = useState<BbMarketThemePlugin[]>([]);
  const [bbLoading, setBbLoading] = useState(false);
  const [bbLoaded, setBbLoaded] = useState(false);
  const [bbError, setBbError] = useState<string | null>(null);

  const loadThemeMarket = useCallback(
    async (options?: { repoId?: string; forceRefresh?: boolean }) => {
      setMarketLoading(true);
      try {
        const res = await rpc.call("browseThemeMarket", {
          ...(options?.repoId && options.repoId !== "all" ? { repoId: options.repoId } : {}),
          ...(options?.forceRefresh ? { forceRefresh: true } : {}),
        });
        setRepos(res.repos);
        setMarketEntries((prev) => {
          if (options?.repoId && options.repoId !== "all") {
            const others = prev.filter((item) => item.repoId !== options.repoId);
            return [...res.entries, ...others];
          }
          return res.entries;
        });
        setMarketErrors(res.errors);
        setMarketStale(res.stale);
        setMarketLoaded(true);
      } catch (err) {
        setMarketErrors([
          { repoId: "market", message: err instanceof Error ? err.message : String(err) },
        ]);
      } finally {
        setMarketLoading(false);
      }
    },
    [rpc],
  );

  const loadBbMarket = useCallback(async () => {
    setBbLoading(true);
    setBbError(null);
    try {
      const res = await rpc.call("listBbMarketplaceThemes", {});
      setBbPlugins(res.plugins);
      setBbLoaded(true);
    } catch (err) {
      setBbError(err instanceof Error ? err.message : String(err));
    } finally {
      setBbLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    if (deps.tab === "market" && !marketLoaded && !marketLoading) void loadThemeMarket();
    if (deps.tab === "bb-market" && !bbLoaded && !bbLoading) void loadBbMarket();
  }, [bbLoaded, bbLoading, deps.tab, loadBbMarket, loadThemeMarket, marketLoaded, marketLoading]);

  const addRepo = useCallback(
    async (input: { repo: string; label?: string; kind: "t3" | "bb" | "mixed" }) => {
      const res = await rpc.call("addRepoSource", {
        repo: input.repo,
        kind: input.kind,
        ...(input.label ? { label: input.label } : {}),
      });
      setRepos(res.repos);
      setSelectedRepoId(res.repo.id);
      deps.setTab("market");
      await loadThemeMarket({ repoId: res.repo.id, forceRefresh: true });
    },
    [deps, loadThemeMarket, rpc],
  );

  const removeRepo = useCallback(
    (repoId: string) => {
      void rpc.call("removeRepoSource", { repoId }).then((res) => {
        setRepos(res.repos);
        setMarketEntries((prev) => prev.filter((item) => item.repoId !== repoId));
        if (selectedRepoId === repoId) setSelectedRepoId("all");
      });
    },
    [rpc, selectedRepoId],
  );

  const hydrateSwatches = useCallback(
    async (items: ReadonlyArray<{ rawUrl: string; format: "t3-json" | "bb-css" | "glsl" }>) => {
      try {
        const res = await rpc.call("hydrateMarketSwatches", { items: [...items] });
        setMarketEntries((prev) =>
          prev.map((entry) => {
            const meta = res.swatches[entry.rawUrl];
            if (!meta) return entry;
            return {
              ...entry,
              ...(meta.name ? { name: meta.name } : {}),
              ...(meta.author && !entry.author ? { author: meta.author } : {}),
              ...(meta.description && !entry.description ? { description: meta.description } : {}),
              ...(meta.appearance && entry.appearance === "unknown"
                ? { appearance: meta.appearance }
                : {}),
              ...(meta.swatches ? { swatches: meta.swatches } : {}),
            };
          }),
        );
      } catch {
        // Ignore transient swatch pre-fetch failures.
      }
    },
    [rpc],
  );

  const installMarketTheme = useCallback(
    async (entry: MarketThemeEntry, apply: boolean) => {
      const res = await rpc.call("installMarketTheme", {
        rawUrl: entry.rawUrl,
        nameOverride: entry.name.slice(0, 48),
        repo: entry.repoId,
        ...(entry.previewUrl ? { previewUrl: entry.previewUrl } : {}),
        ...(entry.group ? { category: entry.group } : {}),
        apply,
      });
      deps.setConfig(res.config);
      publishAtmosphereConfig(res.config);
      deps.hydrateCore();
    },
    [deps, rpc],
  );

  const fetchBbInstallPlan = useCallback(
    async (entryId: string, marketplace?: string) =>
      (await rpc.call("getBbPluginInstallPlan", {
        entryId,
        ...(marketplace ? { marketplace } : {}),
      })) as BbPluginInstallPlanSummary,
    [rpc],
  );

  const confirmBbInstall = useCallback(
    async (plan: BbPluginInstallPlanSummary) =>
      rpc.call("installBbPlugin", {
        entryId: plan.entryId,
        ...(plan.marketplace ? { marketplace: plan.marketplace } : {}),
        ...(plan.confirmedSource !== undefined ? { confirmedSource: plan.confirmedSource } : {}),
      }),
    [rpc],
  );

  return {
    repos,
    marketEntries,
    marketErrors,
    marketStale,
    marketLoading,
    selectedRepoId,
    setSelectedRepoId,
    bbPlugins,
    bbLoading,
    bbError,
    loadThemeMarket,
    loadBbMarket,
    addRepo,
    removeRepo,
    hydrateSwatches,
    installMarketTheme,
    fetchBbInstallPlan,
    confirmBbInstall,
  };
}
