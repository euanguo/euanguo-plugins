import {
  ATMOSPHERE_AGENT_EVENT,
  ATMOSPHERE_LOCAL_STORAGE_KEY,
  ATMOSPHERE_PLUGIN_ID,
  ATMOSPHERE_STATE_EVENT,
} from "../constants.ts";
import type { AgentActivitySnapshot } from "../domain/agent-state.ts";
import {
  atmosphereConfigSchema,
  createDefaultAtmosphereConfig,
  type AtmosphereConfig,
  type AtmospherePackV1,
} from "../domain/pack-schema.ts";

export { verifyCustomGlslInSandbox } from "./glsl-probe.ts";

export function readCachedAtmosphereConfig(): AtmosphereConfig {
  if (typeof window === "undefined") return createDefaultAtmosphereConfig();
  try {
    const raw = window.localStorage.getItem(ATMOSPHERE_LOCAL_STORAGE_KEY);
    if (!raw) return createDefaultAtmosphereConfig();
    const parsed = atmosphereConfigSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return createDefaultAtmosphereConfig();
}

export function publishAtmosphereConfig(config: AtmosphereConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ATMOSPHERE_LOCAL_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors.
  }
  window.dispatchEvent(new CustomEvent(ATMOSPHERE_STATE_EVENT, { detail: config }));
}

export function publishAgentSnapshot(snapshot: AgentActivitySnapshot): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ATMOSPHERE_AGENT_EVENT, { detail: snapshot }));
}

/**
 * Unload-safe `keepalive: true` flush used on `pagehide` so debounced slider edits
 * survive tab closure without relying on an in-flight RPC promise (`WEB-002`).
 */
export function flushPackKeepalive(pack: AtmospherePackV1, activate: boolean): void {
  if (typeof fetch !== "function") return;
  try {
    void fetch(`/api/v1/plugins/${ATMOSPHERE_PLUGIN_ID}/rpc/savePack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      keepalive: true,
      body: JSON.stringify({ pack, activate }),
    }).catch(() => {});
  } catch {
    // Ignore network errors during unload.
  }
}
