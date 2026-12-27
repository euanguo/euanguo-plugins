import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect } from "react";
import { CONFIG_CHANNEL } from "../lib/constants.ts";
import {
  applySnapshotToDom,
  readCachedSnapshot,
  removeInjectedStyle,
  writeCachedSnapshot,
} from "../lib/runtime-dom.ts";
import type { cssSnippetsRpcContract } from "../server/contract.ts";

/**
 * Headless app-wide injector. It renders nothing: its only job is to keep the
 * single `<style id="bb-css-snippets">` element equal to the server snapshot
 * (external sources + local snippets), and to follow updates pushed over realtime.
 */
export function SnippetsOverlay() {
  const rpc = useRpc<typeof cssSnippetsRpcContract>();

  const syncFromServer = useCallback(() => {
    void rpc
      .call("getSnapshot", {})
      .then((snapshot) => {
        writeCachedSnapshot(snapshot);
        applySnapshotToDom(snapshot);
      })
      .catch(() => {
        // The cached copy is already injected; a transient RPC failure is fine.
      });
  }, [rpc]);

  useEffect(() => {
    applySnapshotToDom(readCachedSnapshot());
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
