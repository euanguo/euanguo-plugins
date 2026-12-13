import {
  ATMOSPHERE_AGENT_EVENT,
  ATMOSPHERE_PLUGIN_ID,
  ATMOSPHERE_STATE_EVENT,
  HOST_THEME_STYLE_ID,
} from "../constants.ts";
import type { AgentActivitySnapshot } from "../domain/agent-state.ts";
import {
  atmosphereConfigSchema,
  type AtmosphereConfig,
} from "../domain/pack-schema.ts";
import { readCachedAtmosphereConfig } from "./bridge.ts";
import { createDomCompositor } from "./dom-compositor.ts";
import { createSingleLoopController } from "./engine-loop.ts";

export function mountAtmosphereContentScript({
  signal,
}: {
  pluginId: string;
  generation: number;
  signal: AbortSignal;
}): () => void {
  if (signal.aborted || typeof document === "undefined") return () => {};

  let currentConfig = readCachedAtmosphereConfig();
  let hasLocalUpdate = false;
  const root = document.documentElement;
  root.setAttribute("data-atmosphere-active", currentConfig.muted ? "muted" : "true");
  root.setAttribute("data-atmosphere-agent", "idle");

  let controller: ReturnType<typeof createSingleLoopController> | null = null;
  const compositor = createDomCompositor({
    onWebglActiveChange: (active) => {
      controller?.setWebglActive(active);
    },
    onComposerActiveChange: (active) => {
      controller?.setComposerActive(active);
    },
  });
  let themeObserver: MutationObserver | null = null;
  const syncAndDrain = (cfg: AtmosphereConfig) => {
    compositor.sync(cfg);
    // Drain any self-triggered root style mutations so `themeObserver` never feedback-loops.
    themeObserver?.takeRecords?.();
  };

  syncAndDrain(currentConfig);

  let elapsedSeconds = 0;
  controller = createSingleLoopController(
    currentConfig,
    (dtSeconds) => {
      elapsedSeconds += dtSeconds;
      compositor.tick(dtSeconds, elapsedSeconds);
    },
    compositor.isWebglActive(),
    compositor.isComposerActive(),
    () => {
      syncAndDrain(currentConfig);
      controller?.setWebglActive(compositor.isWebglActive());
      controller?.setComposerActive(compositor.isComposerActive());
    },
  );

  const applyConfig = (next: AtmosphereConfig) => {
    currentConfig = next;
    root.setAttribute("data-atmosphere-active", next.muted ? "muted" : "true");
    syncAndDrain(next);
    controller?.setWebglActive(compositor.isWebglActive());
    controller?.setComposerActive(compositor.isComposerActive());
    controller?.updateConfig(next);
  };

  const onLocalEvent = (event: Event) => {
    const custom = event as CustomEvent<AtmosphereConfig>;
    if (!custom.detail) return;
    hasLocalUpdate = true;
    applyConfig(custom.detail);
  };
  const onAgentEvent = (event: Event) => {
    const custom = event as CustomEvent<AgentActivitySnapshot>;
    if (custom.detail?.state) {
      root.setAttribute("data-atmosphere-agent", custom.detail.state);
      compositor.setAgentSnapshot(custom.detail);
    }
  };
  window.addEventListener(ATMOSPHERE_STATE_EVENT, onLocalEvent);
  window.addEventListener(ATMOSPHERE_AGENT_EVENT, onAgentEvent);

  let themeSyncRaf = 0;
  const scheduleThemeSync = () => {
    if (themeSyncRaf !== 0 || signal.aborted) return;
    themeSyncRaf = requestAnimationFrame(() => {
      themeSyncRaf = 0;
      syncAndDrain(currentConfig);
      controller?.setWebglActive(compositor.isWebglActive());
      controller?.setComposerActive(compositor.isComposerActive());
      controller?.updateConfig(currentConfig);
    });
  };

  themeObserver =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver((records) => {
          for (const rec of records) {
            if (rec.target === root) {
              scheduleThemeSync();
              return;
            }
            if (rec.target instanceof Element && rec.target.id === HOST_THEME_STYLE_ID) {
              scheduleThemeSync();
              return;
            }
            const nodes = [...Array.from(rec.addedNodes), ...Array.from(rec.removedNodes)];
            for (const node of nodes) {
              if (node instanceof Element && node.id === HOST_THEME_STYLE_ID) {
                scheduleThemeSync();
                return;
              }
            }
          }
        })
      : null;

  themeObserver?.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
  if (document.head) {
    themeObserver?.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  if (typeof fetch === "function") {
    void fetch(`/api/v1/plugins/${ATMOSPHERE_PLUGIN_ID}/rpc/getConfig`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: "{}",
      signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { ok?: boolean; result?: unknown } | null) => {
        if (signal.aborted || !body?.ok) return;
        const parsed = atmosphereConfigSchema.safeParse(body.result);
        if (!parsed.success) return;
        // Never overwrite fresher local/realtime updates with a slower cold-start response (`WEB-002`).
        if (hasLocalUpdate && parsed.data.updatedAt <= currentConfig.updatedAt) return;
        if (parsed.data.updatedAt < currentConfig.updatedAt) return;
        applyConfig(parsed.data);
      })
      .catch(() => {
        // Offline or cold start: keep cached/default state cleanly.
      });
  }

  const cleanup = () => {
    if (themeSyncRaf !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(themeSyncRaf);
      themeSyncRaf = 0;
    }
    themeObserver?.disconnect();
    window.removeEventListener(ATMOSPHERE_STATE_EVENT, onLocalEvent);
    window.removeEventListener(ATMOSPHERE_AGENT_EVENT, onAgentEvent);
    controller?.dispose();
    compositor.dispose();
    root.removeAttribute("data-atmosphere-active");
    root.removeAttribute("data-atmosphere-agent");
  };

  signal.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}
