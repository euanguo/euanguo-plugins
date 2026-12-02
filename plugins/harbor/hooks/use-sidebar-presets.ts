import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { harborRpcContract } from "@/server/contract";
import { SIDEBAR_PRESETS_CHANNEL } from "@/lib/realtime-channels";
import { errorMessage } from "@/lib/domain/rpc-error";
import { defineStoreSnapshot } from "@/lib/persistence/snapshot";
import {
  type RenameSidebarPresetInput,
  type SaveSidebarPresetInput,
  type UserSidebarPreset,
  userSidebarPresetSchema,
} from "@/lib/schemas/sidebar-preset";
import { useCoalescedRealtime } from "@/hooks/use-coalesced-realtime";

const presetsSnapshot = defineStoreSnapshot<readonly UserSidebarPreset[]>(
  "sidebarPresets:v1",
  {
    persist: {
      encode: (value) => JSON.stringify(value),
      decode: (stored) => {
        try {
          const parsed = JSON.parse(stored);
          if (!Array.isArray(parsed)) return null;
          return parsed
            .map((item) => userSidebarPresetSchema.safeParse(item))
            .filter((result) => result.success)
            .map((result) => result.data);
        } catch {
          return null;
        }
      },
    },
  },
);

const LAST_PRESET_STORAGE_KEY = "harbor:last-preset-id:v1";
const LAST_PRESET_EVENT = "harbor:last-preset-changed";

function readLastAppliedPresetId(): string | null {
  try {
    return window.localStorage.getItem(LAST_PRESET_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function publishLastAppliedPresetId(presetId: string | null): void {
  try {
    if (presetId === null) {
      window.localStorage.removeItem(LAST_PRESET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LAST_PRESET_STORAGE_KEY, presetId);
    }
  } catch {
    // Ignore storage unavailability (private browsing or SSR test context).
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(LAST_PRESET_EVENT, { detail: presetId }),
    );
  }
}

export interface SidebarPresetsApi {
  readonly presets: readonly UserSidebarPreset[];
  readonly ready: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly lastAppliedPresetId: string | null;
  clearError: () => void;
  setLastAppliedPresetId: (id: string | null) => void;
  savePreset: (input: SaveSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  renamePreset: (input: RenameSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  deletePreset: (id: string) => Promise<boolean>;
}

export function useSidebarPresets(): SidebarPresetsApi {
  const rpc = useRpc<typeof harborRpcContract>();
  const [seed] = useState(() => presetsSnapshot.read());
  const [presets, setPresets] = useState<readonly UserSidebarPreset[]>(
    () => seed ?? [],
  );
  const [ready, setReady] = useState(seed !== undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [lastAppliedPresetId, setLastAppliedState] = useState<string | null>(() =>
    typeof window === "undefined" ? null : readLastAppliedPresetId(),
  );

  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    const onHint = (event: Event) => {
      if (event instanceof CustomEvent) {
        setLastAppliedState(typeof event.detail === "string" ? event.detail : null);
      }
    };
    window.addEventListener(LAST_PRESET_EVENT, onHint);
    return () => window.removeEventListener(LAST_PRESET_EVENT, onHint);
  }, []);

  useEffect(() => {
    let cancelled = false;
    rpc
      .call("listSidebarPresets", {})
      .then((result) => {
        if (cancelled) return;
        presetsSnapshot.write(result.presets);
        setPresets(result.presets);
        setError(null);
        setReady(true);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(errorMessage(caught, "Could not load saved presets."));
        setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [nonce, rpc]);

  useCoalescedRealtime(SIDEBAR_PRESETS_CHANNEL, refresh);

  const setLastAppliedPresetId = useCallback((id: string | null) => {
    setLastAppliedState(id);
    publishLastAppliedPresetId(id);
  }, []);

  const savePreset = useCallback(
    async (input: SaveSidebarPresetInput): Promise<UserSidebarPreset | null> => {
      setBusy(true);
      try {
        const result = await rpc.call("saveSidebarPreset", input);
        presetsSnapshot.write(result.presets);
        setPresets(result.presets);
        setError(null);
        setLastAppliedPresetId(result.preset.id);
        return result.preset;
      } catch (caught) {
        setError(errorMessage(caught, "Could not save sidebar preset."));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [rpc, setLastAppliedPresetId],
  );

  const renamePreset = useCallback(
    async (
      input: RenameSidebarPresetInput,
    ): Promise<UserSidebarPreset | null> => {
      setBusy(true);
      try {
        const result = await rpc.call("renameSidebarPreset", input);
        presetsSnapshot.write(result.presets);
        setPresets(result.presets);
        setError(null);
        return result.preset;
      } catch (caught) {
        setError(errorMessage(caught, "Could not rename sidebar preset."));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [rpc],
  );

  const deletePreset = useCallback(
    async (id: string): Promise<boolean> => {
      setBusy(true);
      try {
        const result = await rpc.call("deleteSidebarPreset", { id });
        presetsSnapshot.write(result.presets);
        setPresets(result.presets);
        setError(null);
        if (lastAppliedPresetId === id) {
          setLastAppliedPresetId(null);
        }
        return result.deleted;
      } catch (caught) {
        setError(errorMessage(caught, "Could not delete sidebar preset."));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [lastAppliedPresetId, rpc, setLastAppliedPresetId],
  );

  return {
    presets,
    ready,
    busy,
    error,
    lastAppliedPresetId,
    clearError,
    setLastAppliedPresetId,
    savePreset,
    renamePreset,
    deletePreset,
  };
}
