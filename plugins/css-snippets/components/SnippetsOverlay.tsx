import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect } from "react";
import { CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applyConfigToDom,
  readCachedConfig,
  removeInjectedStyle,
  writeCachedConfig,
} from "../lib/runtime-dom.ts";
import type { cssSnippetsRpcContract } from "../server/contract.ts";

/**
 * Headless app-wide injector. It renders nothing: its only job is to keep the
 * single `<style id="bb-css-snippets">` element equal to the server config, and
 * to follow changes made in another window. The settings page applies edits
 * optimistically on its own, so this overlay only handles boot and fan-out.
 */
export function SnippetsOverlay() {
  const rpc = useRpc<typeof cssSnippetsRpcContract>();

  const syncFromServer = useCallback(() => {
    void rpc
      .call("getConfig", {})
      .then((config) => {
        writeCachedConfig(config);
        applyConfigToDom(config);
      })
      .catch(() => {
        // The cached copy is already injected; a transient RPC failure is fine.
      });
  }, [rpc]);

  useEffect(() => {
    applyConfigToDom(readCachedConfig());
    syncFromServer();
    // Disabling or removing the plugin must take its stylesheet with it.
    return () => {
      removeInjectedStyle();
    };
  }, [syncFromServer]);

  useRealtime(CONFIG_CHANNEL, () => {
    syncFromServer();
  });

  return null;
}
