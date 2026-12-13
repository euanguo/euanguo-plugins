import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect } from "react";
import { CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applyConfigToDom,
  readCachedConfig,
  removeInjectedStyle,
  writeCachedConfig,
} from "../lib/runtime-dom.ts";
import type { inlineMentionsRpcContract } from "../server/contract.ts";

/**
 * Headless app-wide injector. Owns `<style id="bb-inline-mentions">` and keeps
 * it synchronized with SQLite config + realtime updates across windows.
 */
export function InlineMentionsOverlay() {
  const rpc = useRpc<typeof inlineMentionsRpcContract>();

  const syncFromServer = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((config) => {
        writeCachedConfig(config);
        applyConfigToDom(config);
      })
      .catch(() => {
        // Cached config is already applied; ignore transient RPC errors.
      });
  }, [rpc]);

  useEffect(() => {
    applyConfigToDom(readCachedConfig());
    syncFromServer();
    return () => {
      removeInjectedStyle();
    };
  }, [syncFromServer]);

  useRealtime(CONFIG_CHANNEL, () => {
    syncFromServer();
  });

  return null;
}
