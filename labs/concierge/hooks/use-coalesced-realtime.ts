import { useCallback, useEffect, useRef } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import {
  coalesceDecision,
  REALTIME_COALESCE_MS,
} from "../lib/ui/realtime-coalesce.ts";

/**
 * Leading-and-trailing coalescing wrapper around a trigger callback,
 * with automatic timer cleanup on unmount.
 */
export function useCoalescedCallback(
  callback: () => void,
  windowMs = REALTIME_COALESCE_MS,
): () => void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const lastRunAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return useCallback(() => {
    if (!mountedRef.current) return;
    const now = Date.now();
    const decision = coalesceDecision({
      now,
      lastRunAt: lastRunAtRef.current,
      windowMs,
      trailingScheduled: timerRef.current !== null,
    });
    if (decision.kind === "run-now") {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastRunAtRef.current = now;
      callbackRef.current();
    } else if (decision.kind === "schedule") {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (!mountedRef.current) return;
        lastRunAtRef.current = Date.now();
        callbackRef.current();
      }, decision.delayMs);
    }
  }, [windowMs]);
}

export function useCoalescedRealtime(
  channel: string,
  refresh: () => void,
  windowMs = REALTIME_COALESCE_MS,
): void {
  const trigger = useCoalescedCallback(refresh, windowMs);
  useRealtime(channel, trigger);
}
