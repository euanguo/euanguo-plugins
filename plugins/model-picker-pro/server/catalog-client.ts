import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { PickerProvider } from "../lib/types.ts";

export const CATALOG_CACHE_TTL_MS = 20_000;
export const MODEL_CACHE_TTL_MS = 20_000;
export const WARN_WINDOW_MS = 60_000;

export const TRANSIENT_LOOPBACK_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ECONNABORTED",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

const NON_TRANSIENT_NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EINVAL",
]);

const RAW_STRING_DISCONNECT_PATTERN =
  /client connection prematurely closed|aborted|cancelled|canceled/i;
const ERROR_MESSAGE_DISCONNECT_PATTERN =
  /client connection prematurely closed|this operation was aborted|the operation was aborted|request aborted|host plugin call was cancelled|premature close/i;
const DISCONNECT_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AbortError",
  "TimeoutError",
  "PluginContextStaleError",
]);
const MAX_CAUSE_DEPTH = 4;
const MAX_CHAIN_NODES = 32;
const MAX_WARN_KEYS = 200;
export const DEFAULT_CATALOG_CONCURRENCY = 4;

type ProviderModels = Pick<
  PickerProvider,
  "models" | "more" | "showRouteProvider"
>;

interface CatalogMeta {
  readonly id: string;
  readonly displayName: string;
  readonly brandPrefix?: string;
}

const EMPTY_MODELS: ProviderModels = {
  models: [],
  more: [],
  showRouteProvider: false,
};

function makeAbortError(message = "Operation aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isNonTransientNetworkCode(code: string): boolean {
  return (
    NON_TRANSIENT_NETWORK_CODES.has(code) ||
    code.startsWith("ERR_TLS_") ||
    code.startsWith("CERT_") ||
    code.startsWith("UNABLE_TO_VERIFY_")
  );
}

function walkErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<object>();
  const queue: Array<{ value: unknown; depth: number }> = [
    { value: error, depth: 0 },
  ];
  while (queue.length > 0 && chain.length < MAX_CHAIN_NODES) {
    const item = queue.shift();
    if (!item || item.value === undefined || item.value === null) continue;
    const { value, depth } = item;
    if (typeof value === "object") {
      if (seen.has(value)) continue;
      seen.add(value);
    }
    chain.push(value);
    if (typeof value !== "object" || depth >= MAX_CAUSE_DEPTH) continue;
    const obj = value as { cause?: unknown; errors?: unknown };
    if (obj.cause !== undefined && obj.cause !== null) {
      queue.push({ value: obj.cause, depth: depth + 1 });
    }
    if (Array.isArray(obj.errors)) {
      for (const nested of obj.errors) {
        if (queue.length + chain.length >= MAX_CHAIN_NODES) break;
        if (nested !== undefined && nested !== null) {
          queue.push({ value: nested, depth: depth + 1 });
        }
      }
    }
  }
  return chain;
}

function hasHttpBusinessStatusInChain(chain: readonly unknown[]): boolean {
  for (const entry of chain) {
    if (typeof entry !== "object" || entry === null) continue;
    if (readHttpStatus(entry as Record<string, unknown>) !== null) {
      return true;
    }
  }
  return false;
}

function readHttpStatus(obj: Record<string, unknown>): number | null {
  for (const key of ["status", "statusCode"] as const) {
    const value = obj[key];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 400 &&
      value < 600
    ) {
      return value;
    }
  }
  return null;
}

export function isCallerDisconnectOrAbortError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted === true) return true;
  const chain = walkErrorChain(error);
  if (hasHttpBusinessStatusInChain(chain)) return false;
  for (const entry of chain) {
    if (typeof entry === "string") {
      if (RAW_STRING_DISCONNECT_PATTERN.test(entry)) return true;
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const code = typeof obj.code === "string" ? obj.code : null;
    if (code === "ABORT_ERR") return true;
    const name = typeof obj.name === "string" ? obj.name : null;
    if (name !== null && DISCONNECT_ERROR_NAMES.has(name)) {
      return true;
    }
    const message = typeof obj.message === "string" ? obj.message : null;
    // ECONNABORTED is a loopback socket transient error rather than a caller disconnect.
    if (
      message !== null &&
      code !== "ECONNABORTED" &&
      ERROR_MESSAGE_DISCONNECT_PATTERN.test(message)
    ) {
      return true;
    }
  }
  return false;
}

export function isTransientLoopbackError(error: unknown): boolean {
  const chain = walkErrorChain(error);
  if (hasHttpBusinessStatusInChain(chain)) return false;

  let hasFetchFailedTypeError = false;
  let hasNonTransientNetworkCode = false;
  for (const entry of chain) {
    if (typeof entry !== "object" || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const code = typeof obj.code === "string" ? obj.code : null;
    if (code !== null) {
      if (TRANSIENT_LOOPBACK_CODES.has(code)) return true;
      if (isNonTransientNetworkCode(code)) hasNonTransientNetworkCode = true;
    }
    const name =
      entry instanceof TypeError
        ? "TypeError"
        : typeof obj.name === "string"
          ? obj.name
          : null;
    const message = typeof obj.message === "string" ? obj.message : "";
    if (name === "TypeError" && /^fetch failed$/i.test(message.trim())) {
      hasFetchFailedTypeError = true;
    }
  }
  if (!hasFetchFailedTypeError) return false;
  return !hasNonTransientNetworkCode;
}

export function errorSignature(error: unknown): string {
  for (const entry of walkErrorChain(error)) {
    if (typeof entry === "object" && entry !== null) {
      const code = (entry as { code?: unknown }).code;
      if (typeof code === "string" && code.length > 0) return code;
    }
  }
  if (error instanceof Error) return `${error.name}:${error.message}`.slice(0, 120);
  return String(error).slice(0, 120);
}

export interface RateLimitedLogger {
  warn(signature: string, message: string): void;
}

export function createRateLimitedWarn(
  log: Pick<BbPluginApi["log"], "warn"> &
    Partial<Pick<BbPluginApi["log"], "debug">>,
  windowMs = WARN_WINDOW_MS,
  now: () => number = () => Date.now(),
): RateLimitedLogger {
  const lastWarnAt = new Map<string, number>();
  return {
    warn(signature: string, message: string): void {
      const current = now();
      const previous = lastWarnAt.get(signature);
      if (previous !== undefined && current - previous < windowMs) {
        log.debug?.(message);
        return;
      }
      if (lastWarnAt.size > 100) {
        for (const [key, at] of lastWarnAt) {
          if (current - at >= windowMs) lastWarnAt.delete(key);
        }
      }
      while (lastWarnAt.size >= MAX_WARN_KEYS) {
        const oldestKey = lastWarnAt.keys().next().value;
        if (oldestKey === undefined) break;
        lastWarnAt.delete(oldestKey);
      }
      lastWarnAt.delete(signature);
      lastWarnAt.set(signature, current);
      log.warn(message);
    },
  };
}

function abortReasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return makeAbortError(
    typeof reason === "string" && reason.length > 0
      ? reason
      : "Operation aborted",
  );
}

function sleepWithSignals(
  delayMs: number,
  callerSignal?: AbortSignal,
  disposeSignal?: AbortSignal,
): Promise<void> {
  if (callerSignal?.aborted) return Promise.reject(abortReasonOf(callerSignal));
  if (disposeSignal?.aborted) {
    return Promise.reject(abortReasonOf(disposeSignal));
  }
  if (delayMs <= 0) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const signals: AbortSignal[] = [];
    if (callerSignal) signals.push(callerSignal);
    if (disposeSignal && disposeSignal !== callerSignal) {
      signals.push(disposeSignal);
    }

    const cleanup = () => {
      clearTimeout(timer);
      for (const sig of signals) {
        sig.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      cleanup();
      const active = callerSignal?.aborted
        ? callerSignal
        : disposeSignal?.aborted
          ? disposeSignal
          : undefined;
      reject(active ? abortReasonOf(active) : makeAbortError());
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();

    for (const sig of signals) {
      sig.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReasonOf(signal));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortReasonOf(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  callerSignal?: AbortSignal;
  disposeSignal?: AbortSignal;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;

  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function retryIdempotentSdkRead<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 50);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 150);
  const jitterRatio = Math.max(0, Math.min(0.5, options.jitterRatio ?? 0.15));
  const { callerSignal, disposeSignal } = options;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (callerSignal?.aborted) throw abortReasonOf(callerSignal);
    if (disposeSignal?.aborted) throw abortReasonOf(disposeSignal);
    try {
      return await fn();
    } catch (error) {
      if (
        isCallerDisconnectOrAbortError(error, callerSignal) ||
        disposeSignal?.aborted === true
      ) {
        throw error;
      }
      if (attempt >= maxRetries || !isTransientLoopbackError(error)) {
        throw error;
      }
      const rawDelay = Math.min(maxDelayMs, baseDelayMs * 3 ** attempt);
      const jitter =
        jitterRatio > 0 ? 1 + (Math.random() * 2 - 1) * jitterRatio : 1;
      const delayMs = Math.max(0, Math.round(rawDelay * jitter));
      await sleepWithSignals(delayMs, callerSignal, disposeSignal);
    }
  }
  throw new Error("retryIdempotentSdkRead exhausted unexpectedly");
}

export interface CatalogClientOptions {
  bb: {
    sdk: {
      providers: {
        catalog: BbPluginApi["sdk"]["providers"]["catalog"];
        models: BbPluginApi["sdk"]["providers"]["models"];
      };
    };
    log: Pick<BbPluginApi["log"], "warn" | "debug">;
  };
  mergeModels: (
    models: readonly {
      id: string;
      displayName: string;
      model?: string;
      routeProviderId?: string;
      routeProviderLabel?: string;
      defaultReasoningEffort?: string;
      supportedReasoningEfforts?: readonly {
        reasoningEffort: string;
        label?: string;
      }[];
    }[],
    more: readonly {
      id: string;
      displayName: string;
      model?: string;
      routeProviderId?: string;
      routeProviderLabel?: string;
      defaultReasoningEffort?: string;
      supportedReasoningEfforts?: readonly {
        reasoningEffort: string;
        label?: string;
      }[];
    }[],
  ) => ProviderModels;
  catalogTtlMs?: number;
  modelTtlMs?: number;
  warnWindowMs?: number;
  retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
  now?: () => number;
}

export interface CatalogClient {
  getProviders(options?: {
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }): Promise<PickerProvider[]>;
  dispose(): void;
}

export function createCatalogClient(
  options: CatalogClientOptions,
): CatalogClient {
  const { bb, mergeModels } = options;
  const catalogTtlMs = options.catalogTtlMs ?? CATALOG_CACHE_TTL_MS;
  const modelTtlMs = options.modelTtlMs ?? MODEL_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const retryConfig = options.retry ?? {};
  const rateLimitedWarn = createRateLimitedWarn(
    bb.log,
    options.warnWindowMs ?? WARN_WINDOW_MS,
    now,
  );
  const disposeController = new AbortController();

  let disposed = false;
  let lastKnownCatalog: { at: number; providers: CatalogMeta[] } | null = null;
  const modelCache = new Map<string, { at: number; value: ProviderModels }>();
  type CatalogMetaResult = {
    readonly providers: CatalogMeta[];
    readonly degraded: boolean;
  };
  let inFlightCatalog: Promise<CatalogMetaResult> | null = null;
  const inFlightModels = new Map<string, Promise<ProviderModels>>();

  function buildFallbackProviders(): PickerProvider[] {
    if (!lastKnownCatalog) return [];
    return lastKnownCatalog.providers.map((provider) => ({
      id: provider.id,
      displayName: provider.displayName,
      ...(provider.brandPrefix ? { brandPrefix: provider.brandPrefix } : {}),
      ...(modelCache.get(provider.id)?.value ?? EMPTY_MODELS),
    }));
  }

  function loadCatalogMeta(forceRefresh: boolean): Promise<CatalogMetaResult> {
    if (
      !forceRefresh &&
      lastKnownCatalog !== null &&
      now() - lastKnownCatalog.at < catalogTtlMs
    ) {
      return Promise.resolve({
        providers: lastKnownCatalog.providers,
        degraded: false,
      });
    }
    if (inFlightCatalog !== null) return inFlightCatalog;

    const task = (async (): Promise<CatalogMetaResult> => {
      try {
        const catalog = await retryIdempotentSdkRead(
          () => bb.sdk.providers.catalog(),
          {
            ...retryConfig,
            disposeSignal: disposeController.signal,
          },
        );
        const enabled = catalog
          .filter((provider) => provider.enabled && provider.pluginEnabled)
          .map(
            (provider): CatalogMeta => ({
              id: provider.id,
              displayName: provider.info?.displayName ?? provider.displayName,
              ...(provider.info?.strings?.brandPrefix
                ? { brandPrefix: provider.info.strings.brandPrefix }
                : {}),
            }),
          );
        lastKnownCatalog = { at: now(), providers: enabled };
        return { providers: enabled, degraded: false };
      } catch (error) {
        if (
          isCallerDisconnectOrAbortError(error) ||
          disposeController.signal.aborted
        ) {
          bb.log.debug(
            `provider catalog read aborted/disconnected: ${String(error)}`,
          );
          return { providers: lastKnownCatalog?.providers ?? [], degraded: true };
        }
        if (isTransientLoopbackError(error)) {
          rateLimitedWarn.warn(
            `catalog:${errorSignature(error)}`,
            `provider catalog read failed transiently; serving cached snapshot: ${String(error)}`,
          );
          return { providers: lastKnownCatalog?.providers ?? [], degraded: true };
        }
        throw error;
      }
    })().finally(() => {
      if (inFlightCatalog === task) {
        inFlightCatalog = null;
      }
    });

    inFlightCatalog = task;
    return task;
  }

  function loadModels(
    providerId: string,
    forceRefresh: boolean,
  ): Promise<ProviderModels> {
    if (!forceRefresh) {
      const cached = modelCache.get(providerId);
      if (cached && now() - cached.at < modelTtlMs) {
        return Promise.resolve(cached.value);
      }
    }
    const existing = inFlightModels.get(providerId);
    if (existing) return existing;

    const task = (async (): Promise<ProviderModels> => {
      try {
        const response = await retryIdempotentSdkRead(
          () => bb.sdk.providers.models({ providerId }),
          {
            ...retryConfig,
            disposeSignal: disposeController.signal,
          },
        );
        const value = mergeModels(
          response.models,
          response.selectedOnlyModels,
        );
        modelCache.set(providerId, { at: now(), value });
        return value;
      } catch (error) {
        if (
          isCallerDisconnectOrAbortError(error) ||
          disposeController.signal.aborted
        ) {
          bb.log.debug(
            `model catalog aborted/disconnected for ${providerId}: ${String(error)}`,
          );
          return modelCache.get(providerId)?.value ?? EMPTY_MODELS;
        }
        if (isTransientLoopbackError(error)) {
          rateLimitedWarn.warn(
            `models:${providerId}:${errorSignature(error)}`,
            `model catalog failed transiently for ${providerId}; keeping cached snapshot: ${String(error)}`,
          );
          return modelCache.get(providerId)?.value ?? EMPTY_MODELS;
        }
        throw error;
      }
    })().finally(() => {
      if (inFlightModels.get(providerId) === task) {
        inFlightModels.delete(providerId);
      }
    });

    inFlightModels.set(providerId, task);
    return task;
  }

  async function loadProvidersShared(
    forceRefresh: boolean,
  ): Promise<PickerProvider[]> {
    const catalogResult = await loadCatalogMeta(forceRefresh);
    if (catalogResult.degraded) {
      // Avoid fanning out 1+N failing model retries during an active loopback outage.
      return buildFallbackProviders();
    }
    return mapWithConcurrency(
      catalogResult.providers,
      DEFAULT_CATALOG_CONCURRENCY,
      async (provider): Promise<PickerProvider> => ({
        id: provider.id,
        displayName: provider.displayName,
        ...(provider.brandPrefix ? { brandPrefix: provider.brandPrefix } : {}),
        ...(await loadModels(provider.id, forceRefresh)),
      }),
    );
  }

  return {
    async getProviders({ forceRefresh = false, signal } = {}) {
      if (disposed || disposeController.signal.aborted || signal?.aborted) {
        bb.log.debug("getProviders skipped due to aborted/disposed context");
        return buildFallbackProviders();
      }
      try {
        return await raceWithSignal(loadProvidersShared(forceRefresh), signal);
      } catch (error) {
        if (
          isCallerDisconnectOrAbortError(error, signal) ||
          disposed ||
          disposeController.signal.aborted
        ) {
          bb.log.debug(
            `getProviders caller disconnected/aborted: ${String(error)}`,
          );
          return buildFallbackProviders();
        }
        if (isTransientLoopbackError(error)) {
          rateLimitedWarn.warn(
            `providers:${errorSignature(error)}`,
            `getProviders failed transiently; returning cached snapshot: ${String(error)}`,
          );
          return buildFallbackProviders();
        }
        throw error;
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      disposeController.abort(makeAbortError("plugin disposed"));
    },
  };
}
