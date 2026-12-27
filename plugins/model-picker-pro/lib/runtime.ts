import { PickerProMenu } from "./picker-adapter.ts";
import {
  STATE_CHANGED_EVENT,
  pickerProStateSchema,
  type PickerProState,
} from "./types.ts";

const STALE_FOCUS_REFRESH_MS = 30_000;
const ERROR_RETRY_COOLDOWN_MS = 3_000;
const RPC_TIMEOUT_MS = 10_000;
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

function createRequestSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    const err = new Error(`Model Picker Pro RPC timed out after ${timeoutMs}ms`);
    err.name = "AbortError";
    controller.abort(err);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

async function callPluginRpc<T>(
  pluginId: string,
  method: string,
  input: unknown,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<T> {
  const { signal, cleanup } = createRequestSignal(
    options?.signal,
    options?.timeoutMs ?? RPC_TIMEOUT_MS,
  );
  try {
    const response = await fetch(
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal,
      },
    );
    const rawText = await response.text();
    let payload: { ok?: boolean; result?: unknown; error?: unknown } | null = null;
    if (rawText.length > 0) {
      try {
        const parsed: unknown = JSON.parse(rawText);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as { ok?: boolean; result?: unknown; error?: unknown };
        }
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const detail =
        payload?.error !== undefined
          ? JSON.stringify(payload.error)
          : rawText.trim().slice(0, 160) || response.statusText || "request failed";
      throw new Error(`Model Picker Pro RPC failed (HTTP ${response.status}): ${detail}`);
    }
    if (payload === null) {
      const snippet = rawText.trim().slice(0, 160) || "empty body";
      throw new Error(
        `Model Picker Pro RPC returned invalid JSON (HTTP ${response.status}): ${snippet}`,
      );
    }
    if (payload.ok !== true || !("result" in payload)) {
      const detail =
        payload.error === undefined
          ? `${response.status}`
          : JSON.stringify(payload.error);
      throw new Error(`Model Picker Pro RPC failed: ${detail}`);
    }
    return payload.result as T;
  } finally {
    cleanup();
  }
}

export function announcePickerProStateChanged(nextState?: PickerProState): void {
  if (typeof window === "undefined") return;
  if (nextState) {
    lastSharedState = nextState;
    lastSharedStateAt = Date.now();
  }
  window.dispatchEvent(
    new CustomEvent(STATE_CHANGED_EVENT, { detail: nextState ?? null }),
  );
}

const SHARED_STATE_FRESH_MS = 1_500;
let sharedStateInflight: Promise<PickerProState> | null = null;
let lastSharedState: PickerProState | null = null;
let lastSharedStateAt = 0;

/**
 * Coalesce concurrent `getState` RPCs issued during cold boot (by both
 * `mountPickerProRuntime` and `ModelPickerOverlay`) into a single request.
 */
export function fetchPickerProStateShared(
  loader: () => Promise<unknown>,
  options?: { force?: boolean },
): Promise<PickerProState> {
  const force = options?.force === true;
  if (
    !force &&
    lastSharedState !== null &&
    Date.now() - lastSharedStateAt < SHARED_STATE_FRESH_MS
  ) {
    return Promise.resolve(lastSharedState);
  }
  if (sharedStateInflight) {
    return sharedStateInflight;
  }
  let run!: Promise<PickerProState>;
  run = (async () => {
    try {
      const raw = await loader();
      const parsed = pickerProStateSchema.parse(raw);
      lastSharedState = parsed;
      lastSharedStateAt = Date.now();
      return parsed;
    } finally {
      if (sharedStateInflight === run) {
        sharedStateInflight = null;
      }
    }
  })();
  sharedStateInflight = run;
  return run;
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
  let lastFailedAt = 0;
  let stateEpoch = 0;
  let pendingForceReload = false;
  let pendingForcePromise: Promise<void> | null = null;
  let loggedFailure = false;
  let disposed = false;
  let inflight: Promise<void> | null = null;
  const disposeController = new AbortController();

  const applyState = (next: PickerProState, bumpEpoch = false) => {
    if (bumpEpoch) stateEpoch += 1;
    state = next;
    lastLoadedAt = Date.now();
    lastSharedState = next;
    lastSharedStateAt = lastLoadedAt;
    lastFailedAt = 0;
    loggedFailure = false;
    writeCachedState(next);
    controller.refresh();
  };

  const load = (force = false): Promise<void> => {
    if (disposed) return Promise.resolve();
    const now = Date.now();
    if (!force && state !== null && now - lastLoadedAt < 1000) {
      return Promise.resolve();
    }
    if (!force && lastFailedAt > 0 && now - lastFailedAt < ERROR_RETRY_COOLDOWN_MS) {
      return Promise.resolve();
    }
    if (!force && state === null && now - lastAttemptAt < ERROR_RETRY_COOLDOWN_MS) {
      return Promise.resolve();
    }
    if (inflight) {
      if (force) {
        pendingForceReload = true;
        if (!pendingForcePromise) {
          pendingForcePromise = inflight.then(() => {
            pendingForcePromise = null;
            if (disposed || !pendingForceReload) return;
            pendingForceReload = false;
            return load(true);
          });
        }
        return pendingForcePromise;
      }
      return inflight;
    }
    const reqEpoch = force ? ++stateEpoch : stateEpoch;
    lastAttemptAt = now;
    let run!: Promise<void>;
    run = (async () => {
      try {
        const parsed = await fetchPickerProStateShared(
          () =>
            callPluginRpc<unknown>(pluginId, "getState", {}, {
              signal: disposeController.signal,
            }),
          { force },
        );
        if (disposed || reqEpoch !== stateEpoch) return;
        applyState(parsed, false);
      } catch (error) {
        if (disposed || disposeController.signal.aborted) return;
        if (reqEpoch === stateEpoch) {
          lastFailedAt = Date.now();
        }
        if (!loggedFailure) {
          loggedFailure = true;
          console.warn("[model-picker-pro] getState failed:", error);
        }
      } finally {
        if (inflight === run) {
          inflight = null;
        }
      }
    })();
    inflight = run;
    return run;
  };

  const controller = new PickerProMenu({
    getState: () => state,
    toggleFavorite: async (input) => {
      const next = pickerProStateSchema.parse(
        await callPluginRpc<unknown>(pluginId, "toggleFavorite", input),
      );
      applyState(next, true);
      announcePickerProStateChanged(next);
      return next;
    },
    removeFavorite: async (input) => {
      const next = pickerProStateSchema.parse(
        await callPluginRpc<unknown>(pluginId, "removeFavorite", input),
      );
      applyState(next, true);
      announcePickerProStateChanged(next);
      return next;
    },
    onStateChange: (next) => {
      applyState(next, true);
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
      applyState(custom.detail, true);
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
    signal?.removeEventListener("abort", dispose);
    disposeController.abort();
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
