import {
  experimental_useActiveComposer,
  useComposers,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { setFallbackComposerBridge } from "../lib/picker-bridge.ts";
import {
  announcePickerProStateChanged,
  fetchPickerProStateShared,
} from "../lib/runtime.ts";
import { STATE_CHANNEL } from "../lib/types.ts";
import type { modelPickerProRpcContract } from "../server/contract.ts";

/**
 * Global overlay controller that:
 * 1) Bridges active/fallback composer selection for compact layouts where
 *    composer action buttons do not mount;
 * 2) Propagates backend realtime updates into the DOM adapter immediately.
 * Usage tracking lives exclusively on the server (`message.dispatched`) so
 * every real user turn is counted exactly once with its dispatched options.
 */
export function ModelPickerOverlay() {
  const rpc = useRpc<typeof modelPickerProRpcContract>();
  const composers = useComposers();
  const activeComposer = experimental_useActiveComposer();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const primary = activeComposer ?? composers[0] ?? null;
  const primaryRef = useRef(primary);
  primaryRef.current = primary;

  useEffect(() => {
    if (!primary) {
      setFallbackComposerBridge(null);
      return;
    }
    setFallbackComposerBridge({
      getSelection: () => primaryRef.current?.selection ?? null,
      setSelection: (next) => {
        if (!primaryRef.current) {
          return Promise.reject(new Error("No active composer available"));
        }
        return primaryRef.current.setSelection(next);
      },
    });
    return () => {
      setFallbackComposerBridge(null);
    };
  }, [Boolean(primary)]);

  useEffect(() => {
    let active = true;
    // Share the cold-boot in-flight request with mountPickerProRuntime so the
    // app never issues two parallel getState RPCs on startup.
    void fetchPickerProStateShared(
      () => rpcRef.current.call("getState", {}),
      { force: false },
    )
      .then((nextState) => {
        if (active) announcePickerProStateChanged(nextState);
      })
      .catch(() => {
        // Content script also fetches and caches state directly.
      });
    return () => {
      active = false;
    };
  }, []);

  const realtimeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (realtimeTimerRef.current !== null) {
        clearTimeout(realtimeTimerRef.current);
      }
    },
    [],
  );

  useRealtime(STATE_CHANNEL, () => {
    if (realtimeTimerRef.current !== null) {
      clearTimeout(realtimeTimerRef.current);
    }
    realtimeTimerRef.current = setTimeout(() => {
      realtimeTimerRef.current = null;
      void fetchPickerProStateShared(
        () => rpcRef.current.call("getState", {}),
        { force: true },
      )
        .then((nextState) => {
          announcePickerProStateChanged(nextState);
        })
        .catch(() => {
          // Do not broadcast an empty state-change event here; that would trigger
          // runtime.ts to immediately re-issue getState during transient failures.
        });
    }, 150);
  });

  return null;
}
