import { useEffect } from "react";
import { useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";

const RETRY_BASE_DELAY_MS = 300;
const RETRY_MAX_DELAY_MS = 10_000;

export function retryDelayMs(attempt: number): number {
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
}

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
