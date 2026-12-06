import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef } from "react";
import { SKIN_CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applySkinConfigToDom,
  getLocalSkinConfig,
  isChatgptThemeActive,
  isManagedThemeSyncedInDom,
  publishLocalSkinConfig,
  subscribeLocalSkinConfig,
} from "../lib/runtime-dom.ts";
import {
  computeThemeConfigHash,
  isStockSkinConfig,
} from "../lib/theme-engine.ts";
import type { chatgptSkinRpcContract } from "../server/contract.ts";

/**
 * Headless app-wide overlay that keeps ChatGPT Skin synchronized with
 * server-persisted preferences and BB's active palette. Provides 0ms preview
 * overrides during live edits and upgrades `plugin:chatgpt-skin:chatgpt` into
 * the managed BB theme so Monaco, `@pierre/diffs`, xterm, and Mermaid stay
 * synchronized in real time. Renders nothing into the visual DOM.
 */
export function ThemeRuntimeOverlay() {
  const rpc = useRpc<typeof chatgptSkinRpcContract>();
  const latestConfigRef = useRef(getLocalSkinConfig());
  const syncedRevisionAttemptRef = useRef<string | null>(null);

  const ensureHostThemeSynced = useCallback(
    (cfg: ReturnType<typeof getLocalSkinConfig>) => {
      if (!isChatgptThemeActive()) {
        syncedRevisionAttemptRef.current = null;
        return;
      }
      if (isStockSkinConfig(cfg)) return;
      if (isManagedThemeSyncedInDom(cfg)) {
        syncedRevisionAttemptRef.current = computeThemeConfigHash(cfg);
        return;
      }
      const hash = computeThemeConfigHash(cfg);
      if (syncedRevisionAttemptRef.current === hash) return;
      syncedRevisionAttemptRef.current = hash;
      void rpc.call("syncActiveTheme", {}).catch(() => {
        // Keep client runtime override active if sync RPC fails transiently.
      });
    },
    [rpc],
  );

  const syncFromServer = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((serverConfig) => {
        latestConfigRef.current = serverConfig;
        publishLocalSkinConfig(serverConfig, { persistCache: true });
        ensureHostThemeSynced(serverConfig);
      })
      .catch(() => {
        // Keep cached/default styling if the server is temporarily unreachable.
      });
  }, [ensureHostThemeSynced, rpc]);

  useEffect(() => {
    // Apply cached config immediately on mount to eliminate flash of stock palette.
    applySkinConfigToDom(latestConfigRef.current);
    syncFromServer();

    const unsubLocal = subscribeLocalSkinConfig((nextConfig) => {
      latestConfigRef.current = nextConfig;
      applySkinConfigToDom(nextConfig);
    });

    // Watch BB's theme style tag and root dataset so toggling palettes in
    // Settings -> Appearance immediately attaches, upgrades, or removes overrides.
    const reapply = () => {
      const cfg = latestConfigRef.current;
      applySkinConfigToDom(cfg);
      ensureHostThemeSynced(cfg);
    };

    const headObserver = new MutationObserver(reapply);
    headObserver.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const htmlObserver = new MutationObserver(reapply);
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "class",
        "data-bb-code-theme-dark",
        "data-bb-code-theme-light",
      ],
    });

    return () => {
      unsubLocal();
      headObserver.disconnect();
      htmlObserver.disconnect();
    };
  }, [ensureHostThemeSynced, syncFromServer]);

  useRealtime(SKIN_CONFIG_CHANNEL, () => {
    syncFromServer();
  });

  return null;
}
