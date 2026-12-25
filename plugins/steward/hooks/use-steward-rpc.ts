import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import {
  STEWARD_REALTIME_CHANNEL,
  type StewardSummaryView,
} from "../lib/domain/types.ts";
import type { StewardRpcContract } from "../server/contract.ts";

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
  const [stewards, setStewards] = useState<readonly StewardSummaryView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("listStewards", {});
      setStewards(result.stewards);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(STEWARD_REALTIME_CHANNEL, () => {
    void load();
  });

  const refresh = useCallback(() => {
    setLoading(true);
    void load();
  }, [load]);

  return { stewards, loading, error, refresh };
}
