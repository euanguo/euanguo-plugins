import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState } from "react";
import { ATMOSPHERE_CONFIG_CHANNEL } from "../lib/constants.ts";
import type { HostThemeEntry } from "../lib/domain/catalog-types.ts";
import type { FxPluginConflict } from "../lib/domain/conflict-detector.ts";
import {
  BUILTIN_PACKS,
  resolveActivePack,
  type AtmosphereConfig,
  type AtmospherePackV1,
  type FxSlotId,
} from "../lib/domain/pack-schema.ts";
import {
  flushPackKeepalive,
  publishAtmosphereConfig,
  readCachedAtmosphereConfig,
} from "../lib/runtime/bridge.ts";
import type { atmosphereRpcContract } from "../server/contract.ts";
import { useThemeMarketState, type StudioTab } from "./useThemeMarketState.ts";

export type { StudioTab };

export function useAtmosphereStudioState() {
  const rpc = useRpc<typeof atmosphereRpcContract>();
  const [tab, setTab] = useState<StudioTab>("library");
  const [config, setConfig] = useState<AtmosphereConfig>(() => readCachedAtmosphereConfig());
  const [conflicts, setConflicts] = useState<FxPluginConflict[]>([]);
  const [hostThemes, setHostThemes] = useState<HostThemeEntry[]>([]);
  const [activeHostThemeId, setActiveHostThemeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const localRevRef = useRef(0);
  const pendingPackRef = useRef<AtmospherePackV1 | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const flushPendingPack = useCallback(
    async (options?: { activate?: boolean; useKeepalive?: boolean }) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const pack = pendingPackRef.current;
      if (!pack) return;
      pendingPackRef.current = null;

      const activate = options?.activate ?? true;
      if (options?.useKeepalive) {
        flushPackKeepalive(pack, activate);
        return;
      }

      const revAtRequest = localRevRef.current;
      try {
        const next = await rpc.call("savePack", { pack, activate });
        if (localRevRef.current !== revAtRequest) return;
        setConfig(next);
        publishAtmosphereConfig(next);
      } catch {
        // Ignore transient save failure; local cache keeps draft.
      }
    },
    [rpc],
  );

  useEffect(() => {
    const flushUnload = () => void flushPendingPack({ activate: true, useKeepalive: true });
    const onVisibility = () => {
      if (document.hidden) flushUnload();
    };
    window.addEventListener("pagehide", flushUnload);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushUnload);
      document.removeEventListener("visibilitychange", onVisibility);
      flushUnload();
    };
  }, [flushPendingPack]);

  const hydrateCore = useCallback(() => {
    const revAtRequest = localRevRef.current;
    void rpc
      .call("getConfig", {})
      .then((next) => {
        if (localRevRef.current !== revAtRequest) return;
        setConfig(next);
        publishAtmosphereConfig(next);
      })
      .catch(() => {});

    void rpc
      .call("getConflicts", {})
      .then((res) => {
        setConflicts(res.conflicts);
        if (res.detectedThemeId !== undefined) setActiveHostThemeId(res.detectedThemeId);
      })
      .catch(() => {});

    void rpc
      .call("listHostThemes", {})
      .then((res) => {
        setHostThemes(res.themes);
        setActiveHostThemeId(res.activeThemeId);
      })
      .catch(() => {});
  }, [rpc]);

  useEffect(() => {
    hydrateCore();
  }, [hydrateCore]);

  useRealtime(ATMOSPHERE_CONFIG_CHANNEL, () => {
    hydrateCore();
  });

  const market = useThemeMarketState({ tab, setTab, setConfig, hydrateCore });

  const runConfigRpc = useCallback(
    async (task: () => Promise<AtmosphereConfig>, afterSuccess?: () => void) => {
      localRevRef.current += 1;
      const rev = localRevRef.current;
      setBusy(true);
      try {
        const next = await task();
        if (localRevRef.current === rev) {
          setConfig(next);
          publishAtmosphereConfig(next);
          afterSuccess?.();
        }
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const applyPack = useCallback(
    (packId: string) =>
      void runConfigRpc(async () => {
        await flushPendingPack({ activate: false });
        return rpc.call("applyPack", { packId, activateTheme: true });
      }, hydrateCore),
    [flushPendingPack, hydrateCore, rpc, runConfigRpc],
  );

  const applyHostTheme = useCallback(
    (themeId: string) => {
      void runConfigRpc(async () => {
        await flushPendingPack({ activate: false });
        const res = await rpc.call("applyHostTheme", { themeId });
        setActiveHostThemeId(res.activeThemeId);
        return res.config;
      }, hydrateCore);
    },
    [flushPendingPack, hydrateCore, rpc, runConfigRpc],
  );

  const toggleMute = useCallback(
    (enabled: boolean) => void runConfigRpc(() => rpc.call("setMuted", { muted: !enabled })),
    [rpc, runConfigRpc],
  );

  const setYieldSlot = useCallback(
    (slot: FxSlotId, yielded: boolean) =>
      void runConfigRpc(() => rpc.call("toggleYieldSlot", { slot, yielded }), hydrateCore),
    [hydrateCore, rpc, runConfigRpc],
  );

  const deletePack = useCallback(
    (packId: string) =>
      void runConfigRpc(() => rpc.call("deletePack", { packId }), hydrateCore),
    [hydrateCore, rpc, runConfigRpc],
  );

  const exportShareCode = useCallback(
    async (packId: string) => {
      const res = await rpc.call("exportShareCode", { packId });
      try {
        await navigator.clipboard.writeText(res.shareCode);
      } catch {
        // Ignore clipboard permission restrictions.
      }
    },
    [rpc],
  );

  const patchActivePack = useCallback(
    (updater: (current: AtmospherePackV1) => AtmospherePackV1) => {
      localRevRef.current += 1;
      setConfig((prev) => {
        const current = resolveActivePack(prev);
        const isBuiltin = BUILTIN_PACKS.some((p) => p.id === current.id);
        const updated = updater(current);
        const customized: AtmospherePackV1 = isBuiltin
          ? {
              ...updated,
              id: "custom-fx-overlay",
              name: "自定义叠加层",
              author: "user",
              description: "在当前 BB 主题上叠加的自定义视觉特效层",
            }
          : updated;
        const nextSaved = [
          customized,
          ...prev.savedPacks.filter((p) => p.id !== customized.id),
        ];
        const nextConfig: AtmosphereConfig = {
          ...prev,
          activePackId: customized.id,
          savedPacks: nextSaved,
          updatedAt: Date.now(),
        };
        publishAtmosphereConfig(nextConfig);
        pendingPackRef.current = customized;
        if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = window.setTimeout(() => {
          void flushPendingPack({ activate: true });
        }, 200);
        return nextConfig;
      });
    },
    [flushPendingPack],
  );

  const importDirectText = useCallback(
    async (input: { rawText: string; nameOverride?: string; apply: boolean }) => {
      const res = await rpc.call("importPack", {
        rawText: input.rawText,
        ...(input.nameOverride ? { nameOverride: input.nameOverride } : {}),
        apply: input.apply,
        activateTheme: input.apply,
      });
      setConfig(res.config);
      publishAtmosphereConfig(res.config);
      hydrateCore();
      return {
        config: res.config,
        summary: {
          format: res.format,
          packName: res.pack.name,
          cssRulesTranslated: res.diagnostics.cssRulesTranslated,
          colorsMapped: res.diagnostics.colorsMapped,
        },
      };
    },
    [hydrateCore, rpc],
  );

  const importDirectUrl = useCallback(
    async (input: { url: string; nameOverride?: string; apply: boolean }) => {
      const res = await rpc.call("fetchRemotePack", {
        url: input.url,
        ...(input.nameOverride ? { nameOverride: input.nameOverride } : {}),
        apply: input.apply,
        activateTheme: input.apply,
      });
      setConfig(res.config);
      publishAtmosphereConfig(res.config);
      hydrateCore();
      return {
        config: res.config,
        summary: {
          format: res.format,
          packName: res.pack.name,
          cssRulesTranslated: res.diagnostics.cssRulesTranslated,
          colorsMapped: res.diagnostics.colorsMapped,
        },
      };
    },
    [hydrateCore, rpc],
  );

  return {
    tab,
    setTab,
    config,
    conflicts,
    hostThemes,
    activeHostThemeId,
    busy,
    ...market,
    applyPack,
    applyHostTheme,
    toggleMute,
    setYieldSlot,
    deletePack,
    exportShareCode,
    patchActivePack,
    importDirectText,
    importDirectUrl,
  };
}
