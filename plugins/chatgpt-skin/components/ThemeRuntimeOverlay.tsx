import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef } from "react";
import { SKIN_CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applySkinConfigToDom,
  getLocalSkinConfig,
  publishLocalSkinConfig,
  subscribeLocalSkinConfig,
} from "../lib/runtime-dom.ts";
import type { chatgptSkinRpcContract } from "../server/contract.ts";

/**
 * Headless app-wide overlay that keeps `<style id="bb-chatgpt-skin-overrides">`
 * synchronized with server-persisted ChatGPT Skin preferences and BB's active
 * palette. Renders nothing into the visual DOM.
 */
export function ThemeRuntimeOverlay() {
  const rpc = useRpc<typeof chatgptSkinRpcContract>();
  const latestConfigRef = useRef(getLocalSkinConfig());

  const syncFromServer = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((serverConfig) => {
        latestConfigRef.current = serverConfig;
        publishLocalSkinConfig(serverConfig, { persistCache: true });
      })
      .catch(() => {
        // Keep cached/default styling if the server is temporarily unreachable.
      });
  }, [rpc]);

  useEffect(() => {
    // Apply cached config immediately on mount to eliminate flash of stock palette.
    applySkinConfigToDom(latestConfigRef.current);
    syncFromServer();

    const unsubLocal = subscribeLocalSkinConfig((nextConfig) => {
      latestConfigRef.current = nextConfig;
      applySkinConfigToDom(nextConfig);
    });

    // Watch BB's theme style tag and root dataset so toggling palettes in
    // Settings -> Appearance immediately attaches or removes our override layer.
    const reapply = () => {
      applySkinConfigToDom(latestConfigRef.current);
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
  }, [syncFromServer]);

  useRealtime(SKIN_CONFIG_CHANNEL, () => {
    syncFromServer();
  });

  return null;
}
