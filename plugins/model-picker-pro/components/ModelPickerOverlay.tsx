import {
  experimental_useActiveComposer,
  useComposers,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { setFallbackComposerBridge } from "../lib/picker-bridge.ts";
import { announcePickerProStateChanged } from "../lib/runtime.ts";
import { STATE_CHANNEL } from "../lib/types.ts";
import type { modelPickerProRpcContract } from "../server/contract.ts";

/**
 * Global overlay controller that:
 * 1) Bridges active/fallback composer selection for compact layouts where
 *    composer action buttons do not mount;
 * 2) Tracks submissions across every mounted composer to keep MRU accurate;
 * 3) Propagates backend realtime updates into the DOM adapter immediately.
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

  const composerKeysSignature = composers.map((c) => c.key).join("|");
  const composersRef = useRef(composers);
  composersRef.current = composers;

  useEffect(() => {
    const unsubs = composersRef.current.map((composer) =>
      composer.onSubmitted(() => {
        const selection = composer.selection;
        if (!selection?.providerId || !selection?.model) return;
        void rpcRef.current
          .call("recordRecent", {
            providerId: selection.providerId,
            model: selection.model,
            reasoningLevel: selection.reasoningLevel ?? "",
            ...(selection.serviceTier
              ? { serviceTier: selection.serviceTier }
              : {}),
          })
          .then((nextState) => {
            announcePickerProStateChanged(nextState);
          })
          .catch(() => {
            // Non-fatal: backend thread events still record the turn.
          });
      }),
    );
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [composerKeysSignature]);

  useEffect(() => {
    let active = true;
    const syncState = () => {
      void rpcRef.current
        .call("getState", {})
        .then((nextState) => {
          if (active) announcePickerProStateChanged(nextState);
        })
        .catch(() => {
          // Content script also fetches and caches state directly.
        });
    };
    syncState();
    return () => {
      active = false;
    };
  }, []);

  useRealtime(STATE_CHANNEL, () => {
    void rpcRef.current
      .call("getState", {})
      .then((nextState) => {
        announcePickerProStateChanged(nextState);
      })
      .catch(() => {
        announcePickerProStateChanged();
      });
  });

  return null;
}
