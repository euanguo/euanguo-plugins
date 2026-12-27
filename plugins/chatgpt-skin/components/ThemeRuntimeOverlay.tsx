import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef } from "react";
import { SKIN_CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applySkinConfigToDom,
  decideHostThemeSync,
  getLocalSkinConfig,
  isChatgptThemeActive,
  isManagedThemeActiveInDom,
  isManagedThemeSyncedInDom,
  publishLocalSkinConfig,
  subscribeLocalSkinConfig,
  type HostThemeSyncState,
} from "../lib/runtime-dom.ts";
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
  const syncStateRef = useRef<HostThemeSyncState>({
    inFlight: false,
    lastAttempt: null,
  });

  const ensureHostThemeSynced = useCallback(
    (cfg: ReturnType<typeof getLocalSkinConfig>) => {
      const now = Date.now();
      const decision = decideHostThemeSync({
        config: cfg,
        chatgptThemeActive: isChatgptThemeActive(),
        managedThemeActive: isManagedThemeActiveInDom(),
        managedThemeSynced: isManagedThemeSyncedInDom(cfg),
        state: syncStateRef.current,
        now,
      });

      if (decision.action === "skip") {
        if (decision.clearLastAttempt) {
          syncStateRef.current.lastAttempt = null;
        }
        return;
      }

      syncStateRef.current.inFlight = true;
      syncStateRef.current.lastAttempt = { hash: decision.hash, at: now };
      void rpc
        .call("syncActiveTheme", {})
        .catch(() => {
          // Keep client runtime override active; cooldown allows clean retry.
        })
        .finally(() => {
          syncStateRef.current.inFlight = false;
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
    // Ignore our own override tag and unrelated <head> nodes (e.g. <title>),
    // and coalesce bursts to one animation frame.
    let rafId = 0;
    const reapply = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const cfg = latestConfigRef.current;
        applySkinConfigToDom(cfg);
        ensureHostThemeSynced(cfg);
      });
    };

    const isRelevantHeadNode = (node: Node | null): boolean => {
      if (!node) return false;
      const el =
        node instanceof Element ? node : node.parentElement;
      if (!el) return false;
      if (el.id === "bb-chatgpt-skin-overrides") return false;
      if (el.id === "bb-app-theme") return true;
      const tag = el.tagName;
      return tag === "STYLE" || tag === "LINK";
    };

    const headObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "characterData") {
          if (isRelevantHeadNode(m.target)) {
            reapply();
            return;
          }
          continue;
        }
        if (isRelevantHeadNode(m.target)) {
          reapply();
          return;
        }
        for (let i = 0; i < m.addedNodes.length; i += 1) {
          if (isRelevantHeadNode(m.addedNodes[i] ?? null)) {
            reapply();
            return;
          }
        }
        for (let i = 0; i < m.removedNodes.length; i += 1) {
          if (isRelevantHeadNode(m.removedNodes[i] ?? null)) {
            reapply();
            return;
          }
        }
      }
    });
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
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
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
