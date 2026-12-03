import { useEffect, useRef } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";
import {
  coalesceDecision,
  REALTIME_COALESCE_MS,
} from "../lib/ui/realtime-coalesce.ts";

export function useCoalescedRealtime(
  channel: string,
  refresh: () => void,
  windowMs = REALTIME_COALESCE_MS,
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const lastRunAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  useRealtime(channel, () => {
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
      refreshRef.current();
    } else if (decision.kind === "schedule") {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        lastRunAtRef.current = Date.now();
        refreshRef.current();
      }, decision.delayMs);
    }
  });
}
