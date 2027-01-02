/**
 * React bindings and single-owner realtime/focus synchronization over `harbor-store`.
 *
 * All mounted slots (`ThreadInbox`, `TitleAttention`, `WorkspaceTabs`,
 * `WorkspaceBreadcrumb`, `HarborSettingsSection`, `FeatureHubPanel`) subscribe
 * cleanly via `useHarborStore(selector)`, while `useHarborRealtimeBridge()` owns
 * the single leader-elected subscription to the 3 domain realtime channels,
 * reconnect recovery, focus refresh, and workspace signature sync.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { invalidateFeatureGitStatus } from "@/hooks/use-feature-git";
import type { harborRpcContract } from "@/server/contract";
import {
  CONFIG_CHANNEL,
  FEATURES_CHANNEL,
  SIDEBAR_CHANNEL,
  type ConfigRealtimeScope,
  type SidebarRealtimeScope,
} from "@/lib/realtime-channels";
import {
  getHarborStore,
  type BootstrapScope,
  type HarborClientState,
  type HarborRpc,
} from "@/lib/ui/harbor-store";

export { readStoredSidebarMode } from "@/lib/ui/harbor-store";

function scopesFromEvent(
  payload: unknown,
  allowed: readonly string[],
  fallback: readonly BootstrapScope[],
): readonly BootstrapScope[] {
  if (typeof payload === "object" && payload !== null && "scopes" in payload) {
    const raw = (payload as { scopes?: unknown }).scopes;
    if (Array.isArray(raw)) {
      const valid = raw.filter(
        (s): s is BootstrapScope => typeof s === "string" && allowed.includes(s),
      );
      if (valid.length > 0) {
        if (valid.includes("lifecycle")) {
          return [...new Set<BootstrapScope>([...valid, "settledThreads"])];
        }
        return valid;
      }
    }
  }
  return fallback;
}

export const SIDEBAR_ALLOWED: readonly SidebarRealtimeScope[] = [
  "groups",
  "order",
  "pinned",
  "lifecycle",
  "colors",
  "icons",
  "captain",
];

export function resolveSidebarRealtimeScopes(
  payload: unknown,
): readonly BootstrapScope[] {
  return scopesFromEvent(payload, SIDEBAR_ALLOWED, SIDEBAR_ALLOWED);
}

const CONFIG_ALLOWED: readonly ConfigRealtimeScope[] = [
  "appearance",
  "viewPreferences",
  "presets",
  "agentAccess",
  "nestMigration",
];

const activeBridgeOwners = new Set<symbol>();

export function isRealtimeBridgeLeader(token: symbol): boolean {
  return activeBridgeOwners.values().next().value === token;
}

export function registerRealtimeBridgeOwner(token: symbol): () => void {
  activeBridgeOwners.add(token);
  return () => {
    activeBridgeOwners.delete(token);
  };
}

/**
 * Pure store selector hook: initializes the singleton store once and never
 * attaches duplicate realtime listeners across mounted slots.
 */
export function useHarborStore<T>(
  selector: (state: HarborClientState) => T,
): T {
  const store = getHarborStore();
  const rpc = useRpc<typeof harborRpcContract>();

  useEffect(() => {
    store.ensureInitialized(rpc);
  }, [rpc, store]);

  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

/**
 * Mounts the single leader-elected realtime/reconnect/focus/workspace bridge.
 * Automatic failover transfers leadership to the next active owner if the
 * current leader unmounts.
 */
export function useHarborRealtimeBridge(): void {
  const store = getHarborStore();
  const rpc = useRpc<typeof harborRpcContract>();
  const { threads, projects } = useSidebarThreads();
  const tokenRef = useRef<symbol | null>(null);
  const rpcRef = useRef<HarborRpc>(rpc);
  rpcRef.current = rpc;

  useEffect(() => {
    store.ensureInitialized(rpc);
  }, [rpc, store]);

  useEffect(() => {
    const token = Symbol("harbor-bridge");
    tokenRef.current = token;
    const unregister = registerRealtimeBridgeOwner(token);
    const onFocus = () => {
      if (isRealtimeBridgeLeader(token)) {
        void store.refreshWorkspace(rpcRef.current).catch(() => {});
      }
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      unregister();
      if (tokenRef.current === token) tokenRef.current = null;
    };
  }, [store]);

  const isLeader = () =>
    tokenRef.current !== null && isRealtimeBridgeLeader(tokenRef.current);

  const connectionState = useRealtimeConnectionState();
  const prevConnRef = useRef(connectionState);
  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connectionState;
    if (prev === "reconnecting" && connectionState === "connected" && isLeader()) {
      void store.refreshBootstrap(rpcRef.current).catch(() => {});
      void store.refreshWorkspace(rpcRef.current).catch(() => {});
    }
  }, [connectionState, store]);

  const signature = useMemo(() => {
    const facts = new Set<string>();
    for (const p of projects) facts.add(`p:${p.id}`);
    for (const t of threads) {
      const env = t.environment;
      if (env === null) continue;
      facts.add(
        [
          env.id ?? "",
          env.branchName ?? "",
          env.name ?? "",
          env.workspaceDisplayKind ?? "",
        ].join(" "),
      );
    }
    return [...facts].sort().join("\n");
  }, [projects, threads]);

  useEffect(() => {
    if (isLeader()) {
      store.syncWorkspaceSignature(rpcRef.current, signature);
    }
  }, [signature, store]);

  useRealtime(SIDEBAR_CHANNEL, (payload: unknown) => {
    if (!isLeader()) return;
    store.enqueueRealtimeScopes(
      rpcRef.current,
      resolveSidebarRealtimeScopes(payload),
    );
  });

  useRealtime(CONFIG_CHANNEL, (payload: unknown) => {
    if (!isLeader()) return;
    store.enqueueRealtimeScopes(
      rpcRef.current,
      scopesFromEvent(payload, CONFIG_ALLOWED, [
        "appearance",
        "viewPreferences",
        "presets",
        "agentAccess",
        "nestMigration",
      ]),
    );
  });

  useRealtime(FEATURES_CHANNEL, () => {
    invalidateFeatureGitStatus();
    if (!isLeader()) return;
    store.enqueueRealtimeScopes(rpcRef.current, ["features"]);
  });
}
