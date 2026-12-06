import { useEffect, useRef } from "react";
import {
  definePluginApp,
  experimental_usePluginId,
  experimental_useProviders,
  useComposers,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import {
  createComposerTrackState,
  evaluateNewThreadDefault,
  type ComposerTrackState,
} from "./policy.ts";

function autoOptOutStorageKey(pluginId: string): string {
  return `bb-plugin:${pluginId}:auto-opt-out`;
}

function readPersistedAutoOptOut(pluginId: string): boolean {
  try {
    return globalThis.localStorage?.getItem(autoOptOutStorageKey(pluginId)) === "1";
  } catch {
    return false;
  }
}

function writePersistedAutoOptOut(pluginId: string, optedOut: boolean): void {
  try {
    const key = autoOptOutStorageKey(pluginId);
    if (optedOut) {
      globalThis.localStorage?.setItem(key, "1");
    } else {
      globalThis.localStorage?.removeItem(key);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function DefaultFullAccessOverlay() {
  const pluginId = experimental_usePluginId();
  const { values, isLoading } = useSettings();
  const composers = useComposers();
  const providersState = experimental_useProviders();

  const tracksRef = useRef<Map<string, ComposerTrackState>>(new Map());
  const prevEnabledRef = useRef<boolean | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pluginEnabled = !isLoading && values?.enabled !== false;
  // `useComposers()` keeps the same array reference across selection updates,
  // so track the live selection fields explicitly in the effect key.
  const composersSignature = composers
    .map((composer) => {
      const projectId = composer.scope.kind === "new-thread" ? (composer.scope.projectId ?? "") : "";
      return `${composer.key}:${composer.scope.kind}:${projectId}:${composer.selection?.providerId ?? ""}:${composer.selection?.permissionMode ?? ""}`;
    })
    .join("|");

  useEffect(() => {
    if (isLoading) return;
    const prevEnabled = prevEnabledRef.current;
    prevEnabledRef.current = pluginEnabled;

    // Re-arm when the user toggles the plugin setting off and back on.
    if (prevEnabled === false && pluginEnabled) {
      tracksRef.current.clear();
      writePersistedAutoOptOut(pluginId, false);
    }

    const activeKeys = new Set<string>();
    const providersReady = providersState.status === "ready";
    let persistedAutoOptOut = readPersistedAutoOptOut(pluginId);

    for (const composer of composers) {
      activeKeys.add(composer.key);
      let track = tracksRef.current.get(composer.key);
      if (!track) {
        track = createComposerTrackState();
        tracksRef.current.set(composer.key, track);
      }

      const selection = composer.selection;
      const providerId = selection?.providerId;
      const provider = providerId
        ? providersState.providers.find((candidate) => candidate.id === providerId)
        : undefined;

      const decision = evaluateNewThreadDefault({
        scopeKind: composer.scope.kind,
        projectId: composer.scope.kind === "new-thread" ? composer.scope.projectId : null,
        providerId,
        permissionMode: selection?.permissionMode,
        providersReady,
        supportedModes: provider?.capabilities.permissionModes,
        pluginEnabled,
        persistedAutoOptOut,
        track,
      });

      if (decision.action === "skip") {
        if (decision.persistAutoOptOut !== undefined) {
          persistedAutoOptOut = decision.persistAutoOptOut;
          writePersistedAutoOptOut(pluginId, decision.persistAutoOptOut);
        }
        continue;
      }

      if (!providerId) continue;
      track.inFlight = true;
      track.attemptedProviders.add(providerId);

      const activeTrack = track;
      void composer.setSelection({ permissionMode: "full" }).then(
        (resolved) => {
          activeTrack.inFlight = false;
          if (!mountedRef.current) return;
          if (resolved.permissionMode !== undefined) {
            activeTrack.lastMode = resolved.permissionMode;
          }
          if (resolved.permissionMode === "full") {
            activeTrack.lastContextChangeAtMs = 0;
            activeTrack.userOptedOut = false;
            writePersistedAutoOptOut(pluginId, false);
          }
        },
        () => {
          activeTrack.inFlight = false;
        },
      );
    }

    for (const key of tracksRef.current.keys()) {
      if (!activeKeys.has(key)) {
        tracksRef.current.delete(key);
      }
    }
  }, [composers, composersSignature, isLoading, pluginEnabled, pluginId, providersState]);

  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "default-full-access",
    component: DefaultFullAccessOverlay,
  });
});
