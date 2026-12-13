import { useEffect } from "react";
import { useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";

const RETRY_BASE_DELAY_MS = 300;

export function useRetryingRead(
  error: unknown,
  retry: () => void,
  isFetching = false,
): void {
  const connectionState = useRealtimeConnectionState();

  useEffect(() => {
    if (error == null || isFetching) return;
    const timer = setTimeout(retry, RETRY_BASE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [error, isFetching, retry]);

  useEffect(() => {
    if (error != null && connectionState === "connected") retry();
  }, [connectionState, error, retry]);
}
