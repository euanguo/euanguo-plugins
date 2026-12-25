import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import {
  STEWARD_REALTIME_CHANNEL,
  type StewardSummaryView,
} from "../lib/domain/types.ts";
import type { StewardRpcContract } from "../server/contract.ts";

interface SharedStewardsState {
  readonly stewards: readonly StewardSummaryView[];
  readonly loading: boolean;
  readonly error: string | null;
}

// Module-level deduplicating cache keeps browser bundles 0-zod (no runtime RPC
// contract import required for experimental_useRpcQuery) while coalescing
// simultaneous mounts and realtime invalidations into a single RPC request.
let sharedState: SharedStewardsState = {
  stewards: [],
  loading: true,
  error: null,
};
let inFlightRequest: Promise<void> | null = null;
let lastLoadedAt = 0;
let dirty = false;
const listeners = new Set<(state: SharedStewardsState) => void>();

function emitSharedState(next: SharedStewardsState): void {
  sharedState = next;
  for (const listener of listeners) {
    listener(next);
  }
}

function fetchSharedStewards(
  callList: () => Promise<{ stewards: readonly StewardSummaryView[] }>,
  options?: { readonly force?: boolean },
): Promise<void> {
  if (inFlightRequest) {
    if (options?.force) dirty = true;
    return inFlightRequest;
  }
  const force = options?.force === true;
  if (!force && !sharedState.loading && Date.now() - lastLoadedAt < 500) {
    return Promise.resolve();
  }
  dirty = false;
  inFlightRequest = callList()
    .then((result) => {
      lastLoadedAt = Date.now();
      emitSharedState({
        stewards: result.stewards,
        loading: false,
        error: null,
      });
    })
    .catch((err) => {
      emitSharedState({
        ...sharedState,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      inFlightRequest = null;
      if (dirty && listeners.size > 0) {
        void fetchSharedStewards(callList, { force: true });
      }
    });
  return inFlightRequest;
}

export function useStewardRpc() {
  return useRpc<StewardRpcContract>();
}

export function useStewardsList(): {
  readonly stewards: readonly StewardSummaryView[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const rpc = useStewardRpc();
  const [state, setState] = useState<SharedStewardsState>(sharedState);

  const callList = useCallback(() => rpc.call("listStewards", {}), [rpc]);

  useEffect(() => {
    listeners.add(setState);
    setState(sharedState);
    void fetchSharedStewards(callList, { force: sharedState.loading });
    return () => {
      listeners.delete(setState);
    };
  }, [callList]);

  useRealtime(STEWARD_REALTIME_CHANNEL, () => {
    void fetchSharedStewards(callList, { force: true });
  });

  const refresh = useCallback(() => {
    emitSharedState({ ...sharedState, loading: true });
    void fetchSharedStewards(callList, { force: true });
  }, [callList]);

  return {
    stewards: state.stewards,
    loading: state.loading,
    error: state.error,
    refresh,
  };
}
