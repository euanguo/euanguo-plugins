import {
  experimental_useSidebarThreads,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { ATMOSPHERE_CONFIG_CHANNEL } from "../lib/constants.ts";
import { deriveAgentActivitySnapshot } from "../lib/domain/agent-state.ts";
import {
  publishAgentSnapshot,
  publishAtmosphereConfig,
  readCachedAtmosphereConfig,
} from "../lib/runtime/bridge.ts";
import type { atmosphereRpcContract } from "../server/contract.ts";

/**
 * Always-mounted zero-DOM state bridge in `experimental_appOverlay`.
 * 1. Forwards live BB thread lifecycle (`experimental_useSidebarThreads()`) to contentScript.
 * 2. Keeps `bb.realtime` config updates flowing (from CLI or sibling windows) even when Studio UI is closed.
 */
export function AtmosphereAgentBridge() {
  const rpc = useRpc<typeof atmosphereRpcContract>();
  const { status, threads } = experimental_useSidebarThreads();

  useEffect(() => {
    if (status !== "ready") return;
    publishAgentSnapshot(deriveAgentActivitySnapshot(threads));
  }, [status, threads]);

  useRealtime(ATMOSPHERE_CONFIG_CHANNEL, () => {
    void rpc
      .call("getConfig", {})
      .then((next) => {
        const cached = readCachedAtmosphereConfig();
        if (next.updatedAt >= cached.updatedAt) {
          publishAtmosphereConfig(next);
        }
      })
      .catch(() => {});
  });

  return null;
}
