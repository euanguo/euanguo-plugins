import { PickerProMenu } from "./picker-adapter.ts";
import {
  STATE_CHANGED_EVENT,
  pickerProStateSchema,
  type PickerProState,
} from "./types.ts";

const STALE_FOCUS_REFRESH_MS = 30_000;
const ERROR_RETRY_COOLDOWN_MS = 3_000;
const STATE_CACHE_KEY = "bb.model-picker-pro.state.v1";

function readCachedState(): PickerProState | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY);
    if (!raw) return null;
    const parsed = pickerProStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeCachedState(next: PickerProState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STATE_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private-browsing failures.
  }
}

async function callPluginRpc<T>(
  pluginId: string,
  method: string,
  input: unknown,
): Promise<T> {
  const response = await fetch(
    `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  const payload = (await response.json()) as {
    ok?: boolean;
    result?: unknown;
    error?: unknown;
  };
  if (!response.ok || payload.ok !== true || !("result" in payload)) {
    const detail =
      payload.error === undefined
        ? `${response.status}`
        : JSON.stringify(payload.error);
    throw new Error(`Model Picker Pro RPC failed: ${detail}`);
  }
  return payload.result as T;
}

export function announcePickerProStateChanged(nextState?: PickerProState): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(STATE_CHANGED_EVENT, { detail: nextState ?? null }),
  );
}

export function mountPickerProRuntime({
  pluginId,
  signal,
}: {
  pluginId: string;
  signal?: AbortSignal;
}): () => void {
  let state: PickerProState | null = readCachedState();
  let lastLoadedAt = 0;
  let lastAttemptAt = 0;
  let loggedFailure = false;
  let disposed = false;
  let inflight: Promise<void> | null = null;

  const applyState = (next: PickerProState) => {
    state = next;
    lastLoadedAt = Date.now();
    loggedFailure = false;
    writeCachedState(next);
    controller.refresh();
  };

  const load = async (force = false) => {
    if (disposed) return;
    const now = Date.now();
    if (!force && state !== null && now - lastLoadedAt < 1000) return;
    if (state === null && !force && now - lastAttemptAt < ERROR_RETRY_COOLDOWN_MS) {
      return;
    }
    if (inflight) return inflight;
    lastAttemptAt = now;
    inflight = (async () => {
      try {
        const raw = await callPluginRpc<unknown>(pluginId, "getState", {});
        if (disposed) return;
        applyState(pickerProStateSchema.parse(raw));
      } catch (error) {
        if (!loggedFailure) {
          loggedFailure = true;
          console.warn("[model-picker-pro] getState failed:", error);
        }
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  const controller = new PickerProMenu({
    getState: () => state,
    toggleFavorite: async (input) => {
      const next = pickerProStateSchema.parse(
        await callPluginRpc<unknown>(pluginId, "toggleFavorite", input),
      );
      applyState(next);
      announcePickerProStateChanged(next);
      return next;
    },
    removeFavorite: async (input) => {
      const next = pickerProStateSchema.parse(
        await callPluginRpc<unknown>(pluginId, "removeFavorite", input),
      );
      applyState(next);
      announcePickerProStateChanged(next);
      return next;
    },
    recordRecent: async (input) => {
      const next = pickerProStateSchema.parse(
        await callPluginRpc<unknown>(pluginId, "recordRecent", input),
      );
      applyState(next);
      announcePickerProStateChanged(next);
      return next;
    },
    onStateChange: (next) => {
      applyState(next);
    },
    onNeedState: () => {
      if (state === null) {
        if (Date.now() - lastAttemptAt >= ERROR_RETRY_COOLDOWN_MS) {
          void load(true);
        }
      } else if (Date.now() - lastLoadedAt > STALE_FOCUS_REFRESH_MS) {
        void load(true);
      }
    },
  });

  controller.start();

  const onStateEvent = (event: Event) => {
    const custom = event as CustomEvent<PickerProState | null>;
    if (custom.detail) {
      applyState(custom.detail);
      return;
    }
    void load(true);
  };

  const onFocusOrVisible = () => {
    if (
      document.visibilityState === "visible" &&
      (state === null || Date.now() - lastLoadedAt > STALE_FOCUS_REFRESH_MS)
    ) {
      void load(true);
    }
  };

  const onResume = () => {
    if (state === null || Date.now() - lastLoadedAt > STALE_FOCUS_REFRESH_MS) {
      void load(true);
    }
  };

  window.addEventListener(STATE_CHANGED_EVENT, onStateEvent);
  window.addEventListener("focus", onFocusOrVisible);
  window.addEventListener("pageshow", onResume);
  window.addEventListener("online", onResume);
  document.addEventListener("visibilitychange", onFocusOrVisible);
  void load(true);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener(STATE_CHANGED_EVENT, onStateEvent);
    window.removeEventListener("focus", onFocusOrVisible);
    window.removeEventListener("pageshow", onResume);
    window.removeEventListener("online", onResume);
    document.removeEventListener("visibilitychange", onFocusOrVisible);
    controller.dispose();
  };

  signal?.addEventListener("abort", dispose, { once: true });
  return dispose;
}
