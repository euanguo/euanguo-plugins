import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BelayStores } from "../belay-core/core/index.ts";
import type { HostRouter, LoggerPort } from "../belay-core/ports/index.ts";

const MAX_ACTOR_ENV_CACHE = 2_000;
const ENV_LIST_PAGE_SIZE = 200;
const ENV_LIST_MAX_PAGES = 50;
const THREAD_LIST_PAGE_SIZE = 50;
const THREAD_LIST_MAX_PAGES = 20;
const DEFAULT_MAX_SNAPSHOT_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_ENVIRONMENT_AGE_MS = 60_000;
const DEFAULT_READ_RETRY_DELAYS_MS = [50, 150] as const;
const MAX_ERROR_TRAVERSAL_DEPTH = 4;
const MAX_ERROR_TRAVERSAL_NODES = 32;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_KEYS = 200;

const TRANSIENT_LOOPBACK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ECONNABORTED",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

const NON_TRANSIENT_CODE_RE =
  /^(?:ENOTFOUND|EAI_AGAIN|EINVAL|ERR_TLS_.*|CERT_.*|ERR_CERT_.*)$/iu;

const EXPECTED_LIFECYCLE_MESSAGE_RE =
  /host plugin worker exited|host plugin call was cancelled|host is not connected|client connection prematurely closed|host plugin calls are unavailable during factory registration|this operation was aborted|premature close/iu;

const EXPECTED_LIFECYCLE_STRING_RE =
  /client connection prematurely closed|aborted|cancelled|canceled/iu;

const EXPECTED_ERROR_NAMES = new Set([
  "AbortError",
  "TimeoutError",
  "PluginContextStaleError",
]);

interface InflightCleanupEntry {
  readonly signature: string;
  readonly promise: Promise<CleanupOrphanedReviewEnvironmentsResult>;
}

const inflightCleanupByStores = new WeakMap<object, InflightCleanupEntry>();
const warnLastEmittedAt = new Map<string, number>();

const BELAY_REVIEW_SNAPSHOT_PATH_RE =
  /(?:^|\/)\.belay-workspaces\/[^/]+\/review-snapshots\/(rvr_[a-zA-Z0-9_-]+)$/u;

const TRANSIENT_ENV_ERROR_HINT =
  /socket|ipc|transport|econn\w*|epipe|etimedout|timed out|timeout|retry|retrying|reconnect|channel|rate limit/iu;

export interface SnapshotEnvironmentLike {
  readonly id: string;
  readonly path?: string | null;
  readonly status?: string | null;
  readonly managed?: boolean | null;
  readonly environmentProviderId?: string | null;
  readonly workspaceProvisionType?: string | null;
  readonly heldBy?: string | null;
  readonly createdAt?: number | null;
  readonly lifecycle?: { readonly phase?: string | null } | null;
  readonly environmentProviderSelection?: {
    readonly inputs?: unknown;
  } | null;
}

interface SnapshotThreadLike {
  readonly id?: string;
  readonly environmentId?: string | null;
  readonly pinnedAt?: number | null;
}

interface SnapshotProjectLike {
  readonly sources?: readonly { readonly path?: string | null }[] | null;
}

interface OptionalSdkShape {
  readonly environments?: {
    readonly get?: (args: {
      readonly environmentId: string;
    }) => Promise<SnapshotEnvironmentLike | null | undefined>;
    readonly list?: (args: {
      readonly limit: number;
      readonly offset?: number;
      readonly status?: string;
    }) => Promise<readonly SnapshotEnvironmentLike[]>;
    readonly delete?: (args: { readonly environmentId: string }) => Promise<unknown>;
  };
  readonly projects?: {
    readonly list?: (args?: Record<string, never>) => Promise<readonly SnapshotProjectLike[]>;
  };
  readonly threads?: {
    readonly get?: (args: {
      readonly threadId: string;
    }) => Promise<SnapshotThreadLike | null | undefined>;
    readonly list?: (args: {
      readonly environmentId: string;
      readonly archived?: boolean;
      readonly includeHidden?: boolean;
      readonly limit: number;
      readonly offset?: number;
    }) => Promise<readonly SnapshotThreadLike[]>;
  };
  readonly hosts?: {
    readonly list?: () => Promise<
      readonly {
        readonly id: string;
        readonly status?: string;
        readonly lifecycle?: { readonly phase?: string };
      }[]
    >;
  };
}

export interface ActorEnvironmentCache {
  remember(actorId: string, environmentId: string | null | undefined): void;
  get(actorId: string): string | undefined;
  delete(actorId: string): void;
  clear(): void;
}

export function createActorEnvironmentCache(
  maxEntries = MAX_ACTOR_ENV_CACHE,
): ActorEnvironmentCache {
  const entries = new Map<string, string>();
  return {
    remember(actorId, environmentId) {
      if (actorId.length === 0 || typeof environmentId !== "string" || environmentId.length === 0) {
        return;
      }
      entries.delete(actorId);
      entries.set(actorId, environmentId);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    get(actorId) {
      return entries.get(actorId);
    },
    delete(actorId) {
      entries.delete(actorId);
    },
    clear() {
      entries.clear();
    },
  };
}

export function normalizeWorkspacePath(value: string): string {
  const trimmed = value.trim().replaceAll("\\", "/");
  if (trimmed.length === 0) return "";
  const collapsed = trimmed.replace(/\/+$/u, "");
  return collapsed.length > 0 ? collapsed : "/";
}

export function extractBelayReviewSnapshotRoundId(
  candidatePath: string | null | undefined,
): string | null {
  if (typeof candidatePath !== "string") return null;
  const normalized = normalizeWorkspacePath(candidatePath);
  if (normalized.length === 0 || normalized === "/") return null;
  if (normalized.split("/").includes("..")) return null;
  const match = BELAY_REVIEW_SNAPSHOT_PATH_RE.exec(normalized);
  return match?.[1] ?? null;
}

export function isBelayReviewSnapshotPath(
  candidatePath: string | null | undefined,
  expectedSnapshotPath?: string | null,
): boolean {
  if (extractBelayReviewSnapshotRoundId(candidatePath) === null) return false;
  if (expectedSnapshotPath !== undefined && expectedSnapshotPath !== null) {
    if (extractBelayReviewSnapshotRoundId(expectedSnapshotPath) === null) return false;
    return (
      normalizeWorkspacePath(candidatePath ?? "") === normalizeWorkspacePath(expectedSnapshotPath)
    );
  }
  return true;
}

function getOptionalSdk(bb: BbPluginApi): OptionalSdkShape | undefined {
  return (bb as unknown as { readonly sdk?: OptionalSdkShape }).sdk;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCodeOf(error: unknown): string | null {
  const raw = (error as { code?: unknown } | null)?.code;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim().toLowerCase() : null;
}

function readHttpStatus(node: unknown): number | null {
  if (!node || typeof node !== "object") return null;
  const record = node as { status?: unknown; statusCode?: unknown };
  if (typeof record.status === "number" && Number.isFinite(record.status)) {
    return record.status;
  }
  if (typeof record.statusCode === "number" && Number.isFinite(record.statusCode)) {
    return record.statusCode;
  }
  return null;
}

function isFetchFailedTypeError(node: object): boolean {
  const record = node as { name?: unknown; message?: unknown };
  return (
    record.name === "TypeError" &&
    typeof record.message === "string" &&
    /^fetch failed$/iu.test(record.message.trim())
  );
}

function collectErrorGraphNodes(root: unknown): readonly object[] {
  if (!root || typeof root !== "object") return [];
  const visited = new Set<object>();
  const nodes: object[] = [];
  const queue: Array<{ readonly node: object; readonly depth: number }> = [
    { node: root, depth: 0 },
  ];

  while (queue.length > 0 && nodes.length < MAX_ERROR_TRAVERSAL_NODES) {
    const current = queue.shift();
    if (!current || visited.has(current.node)) continue;
    visited.add(current.node);
    nodes.push(current.node);

    if (current.depth >= MAX_ERROR_TRAVERSAL_DEPTH) continue;
    const record = current.node as { cause?: unknown; errors?: unknown };
    if (record.cause && typeof record.cause === "object") {
      queue.push({ node: record.cause, depth: current.depth + 1 });
    }
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) {
        if (item && typeof item === "object") {
          queue.push({ node: item, depth: current.depth + 1 });
        }
      }
    }
  }
  return nodes;
}

function emitRateLimitedWarn(
  logger: LoggerPort | undefined,
  key: string,
  message: string,
  meta: Record<string, unknown>,
): void {
  if (!logger) return;
  const now = Date.now();
  const prev = warnLastEmittedAt.get(key);
  if (prev !== undefined && now - prev < RATE_LIMIT_WINDOW_MS) return;
  warnLastEmittedAt.delete(key);
  warnLastEmittedAt.set(key, now);
  while (warnLastEmittedAt.size > RATE_LIMIT_MAX_KEYS) {
    const oldest = warnLastEmittedAt.keys().next().value;
    if (oldest === undefined) break;
    warnLastEmittedAt.delete(oldest);
  }
  logger.warn(message, meta);
}

function isTransientLoopbackReadError(error: unknown): boolean {
  const nodes = collectErrorGraphNodes(error);
  if (nodes.length === 0) return false;

  let sawFetchFailed = false;
  let matchedTransient = false;
  let matchedNonTransient = false;

  for (const node of nodes) {
    const status = readHttpStatus(node);
    if (status !== null && status >= 400 && status <= 599) return false;
    if (isFetchFailedTypeError(node)) sawFetchFailed = true;
    const record = node as { code?: unknown };
    if (typeof record.code === "string") {
      const upper = record.code.toUpperCase();
      if (TRANSIENT_LOOPBACK_CODES.has(upper)) {
        matchedTransient = true;
      } else if (NON_TRANSIENT_CODE_RE.test(upper)) {
        matchedNonTransient = true;
      }
    }
  }

  if (matchedTransient) return true;
  return sawFetchFailed && !matchedNonTransient;
}

/**
 * Strictly classifies expected host worker exits, offline hosts, aborts, client disconnects,
 * and factory-registration races (excluding transient loopback retry exhaustion).
 */
export function isExpectedDisconnectOrLifecycleOnly(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted === true) return true;
  if (typeof error === "string") {
    return EXPECTED_LIFECYCLE_STRING_RE.test(error);
  }
  const nodes = collectErrorGraphNodes(error);
  for (const node of nodes) {
    const record = node as { name?: unknown; message?: unknown };
    if (typeof record.name === "string" && EXPECTED_ERROR_NAMES.has(record.name)) return true;
    if (typeof record.message === "string" && EXPECTED_LIFECYCLE_MESSAGE_RE.test(record.message)) {
      return true;
    }
  }
  return false;
}

/**
 * Identifies benign host worker exits, offline hosts, aborts, client disconnects,
 * factory-registration races, and transient loopback resets. Real filesystem/permission/logic
 * errors return `false`.
 */
export function isExpectedHostLifecycleOrDisconnectError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  return isExpectedDisconnectOrLifecycleOnly(error, signal) || isTransientLoopbackReadError(error);
}

export function logLifecycleOrTransientWarning(
  logger: LoggerPort | undefined,
  key: string,
  debugMessage: string,
  warnMessage: string,
  meta: Record<string, unknown>,
  error: unknown,
  signal?: AbortSignal,
): void {
  if (isExpectedDisconnectOrLifecycleOnly(error, signal)) {
    logger?.debug?.(debugMessage, meta);
  } else if (isTransientLoopbackReadError(error)) {
    emitRateLimitedWarn(logger, key, warnMessage, meta);
  } else {
    logger?.warn(warnMessage, meta);
  }
}

function emptyCleanupResult(dryRun: boolean): CleanupOrphanedReviewEnvironmentsResult {
  return {
    dryRun,
    scanned: 0,
    matchedSnapshots: 0,
    deletedEnvironmentIds: [],
    skipped: [],
    failed: [],
    prunedDiskSnapshots: 0,
  };
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.aborted && signal.reason !== undefined) {
    return signal.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error(String(signal.reason)), { name: "AbortError" });
  }
  const err = new Error("This operation was aborted.");
  err.name = "AbortError";
  return err;
}

function raceWithCallerSignal<T>(
  sharedPromise: Promise<T>,
  callerSignal?: AbortSignal,
): Promise<T> {
  if (!callerSignal) return sharedPromise;
  if (callerSignal.aborted) return Promise.reject(createAbortError(callerSignal));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError(callerSignal));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    sharedPromise.then(
      (value) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (delayMs <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    (timer as { readonly unref?: () => void }).unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function retryIdempotentListRead<T>(
  fn: () => Promise<T>,
  options: { readonly signal?: AbortSignal; readonly delaysMs?: readonly number[] } = {},
): Promise<T> {
  const delays = options.delaysMs ?? DEFAULT_READ_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (
        attempt >= delays.length ||
        !isTransientLoopbackReadError(error) ||
        options.signal?.aborted
      ) {
        throw error;
      }
      const keepGoing = await sleepWithAbort(delays[attempt] ?? 0, options.signal);
      if (!keepGoing) throw error;
    }
  }
}

function isEnvironmentMissingOrDestroyedError(error: unknown): boolean {
  const code = errorCodeOf(error);
  if (code === "environment_not_found") return true;
  const status =
    (error as { status?: unknown } | null)?.status ??
    (error as { statusCode?: unknown } | null)?.statusCode;
  const message = errorMessage(error).trim();
  if (TRANSIENT_ENV_ERROR_HINT.test(message)) return false;
  if (status === 404 && (code === null || code === "not_found")) return true;
  if (code !== null && code !== "not_found" && code !== "404") return false;
  return /environment\s+(?:["'`]?[\w.:-]+["'`]?\s+)?(?:not\s+found|does\s+not\s+exist|already\s+(?:destroyed|removed|deleted)|(?:was|is|has\s+been)\s+(?:destroyed|removed|deleted))|already\s+(?:destroyed|removed|deleted)/iu.test(
    message,
  );
}

function extractEnvironmentPath(env: SnapshotEnvironmentLike): {
  readonly path: string | null;
  readonly consistent: boolean;
} {
  const directPath =
    typeof env.path === "string" && env.path.trim().length > 0 ? env.path.trim() : null;
  const inputs = env.environmentProviderSelection?.inputs;
  const inputPath =
    typeof inputs === "object" &&
    inputs !== null &&
    !Array.isArray(inputs) &&
    typeof (inputs as Record<string, unknown>).path === "string" &&
    ((inputs as Record<string, unknown>).path as string).trim().length > 0
      ? ((inputs as Record<string, unknown>).path as string).trim()
      : null;
  if (directPath !== null && inputPath !== null) {
    return {
      path: directPath,
      consistent: normalizeWorkspacePath(directPath) === normalizeWorkspacePath(inputPath),
    };
  }
  return { path: directPath ?? inputPath, consistent: true };
}

function isAlreadyDestroyedOrTeardown(env: SnapshotEnvironmentLike): "destroyed" | "teardown" | null {
  if (env.status === "destroyed" || env.lifecycle?.phase === "destroyed") return "destroyed";
  if (env.lifecycle?.phase === "teardown") return "teardown";
  return null;
}

function isUnmanagedSnapshotProvider(env: SnapshotEnvironmentLike): boolean {
  if (env.managed !== false) return false;
  const providerId = env.environmentProviderId ?? null;
  const provisionType = env.workspaceProvisionType ?? null;
  const providerOk = providerId === null || providerId === "project-checkout";
  const provisionOk = provisionType === null || provisionType === "unmanaged";
  if (!providerOk || !provisionOk) return false;
  return providerId === "project-checkout" || provisionType === "unmanaged";
}

function isProvisioningOrRetiring(env: SnapshotEnvironmentLike): boolean {
  return (
    env.status === "creating" ||
    env.status === "provisioning" ||
    env.lifecycle?.phase === "retiring"
  );
}

function isExternallyHeld(env: SnapshotEnvironmentLike): boolean {
  return (
    env.heldBy === "user" ||
    (typeof env.heldBy === "string" && env.heldBy.startsWith("plugin:"))
  );
}

async function listProjectSourcePaths(
  sdk: OptionalSdkShape,
  logger?: LoggerPort,
  signal?: AbortSignal,
  delaysMs?: readonly number[],
): Promise<ReadonlySet<string>> {
  const listFn = sdk.projects?.list;
  const paths = new Set<string>();
  if (typeof listFn !== "function" || signal?.aborted) return paths;
  try {
    const projects = await retryIdempotentListRead(() => listFn({}), { signal, delaysMs });
    for (const project of projects) {
      if (signal?.aborted) break;
      for (const source of project.sources ?? []) {
        if (typeof source.path === "string" && source.path.trim().length > 0) {
          paths.add(normalizeWorkspacePath(source.path));
        }
      }
    }
  } catch (error) {
    logLifecycleOrTransientWarning(
      logger,
      "cleanup:project-source-scan",
      "belay snapshot cleanup project source scan skipped",
      "belay snapshot cleanup project source scan failed",
      { error: errorMessage(error) },
      error,
      signal,
    );
  }
  return paths;
}

interface ActiveEnvironmentsScan {
  readonly environments: readonly SnapshotEnvironmentLike[];
  readonly truncated: boolean;
  readonly aborted: boolean;
}

async function listActiveEnvironments(
  sdk: OptionalSdkShape,
  signal?: AbortSignal,
  delaysMs?: readonly number[],
): Promise<ActiveEnvironmentsScan> {
  const listFn = sdk.environments?.list;
  if (typeof listFn !== "function") {
    return { environments: [], truncated: true, aborted: false };
  }
  const results: SnapshotEnvironmentLike[] = [];
  for (let page = 0; page < ENV_LIST_MAX_PAGES; page += 1) {
    if (signal?.aborted) {
      return { environments: results, truncated: true, aborted: true };
    }
    const offset = page * ENV_LIST_PAGE_SIZE;
    const rows = await retryIdempotentListRead(
      () => listFn({ limit: ENV_LIST_PAGE_SIZE, offset }),
      { signal, delaysMs },
    );
    if (signal?.aborted) {
      return { environments: results, truncated: true, aborted: true };
    }
    for (const row of rows) {
      if (isAlreadyDestroyedOrTeardown(row) === "destroyed") continue;
      results.push(row);
    }
    if (rows.length < ENV_LIST_PAGE_SIZE) {
      return { environments: results, truncated: false, aborted: false };
    }
  }
  return { environments: results, truncated: true, aborted: false };
}

function readRunningRoundSets(stores: BelayStores): {
  readonly activeRoundIds: string[];
  readonly activeRoundIdSet: Set<string>;
  readonly activeSnapshotPaths: Set<string>;
} {
  const runningRounds = stores.review.listRunningRounds();
  const activeRoundIds: string[] = [];
  const activeRoundIdSet = new Set<string>();
  const activeSnapshotPaths = new Set<string>();
  for (const round of runningRounds) {
    activeRoundIds.push(round.roundId);
    activeRoundIdSet.add(round.roundId);
    if (round.snapshotPath !== null) {
      activeSnapshotPaths.add(normalizeWorkspacePath(round.snapshotPath));
    }
  }
  return { activeRoundIds, activeRoundIdSet, activeSnapshotPaths };
}

async function listActiveHostIds(
  bb: BbPluginApi,
  signal?: AbortSignal,
  delaysMs?: readonly number[],
  logger?: LoggerPort,
): Promise<readonly string[]> {
  const listFn = getOptionalSdk(bb)?.hosts?.list;
  if (typeof listFn !== "function" || signal?.aborted) return [];
  try {
    const listed = await retryIdempotentListRead(() => listFn(), { signal, delaysMs });
    if (signal?.aborted) return [];
    const hasPhase = listed.some((host) => host.lifecycle?.phase !== undefined);
    const active = listed.filter((host) => {
      if (host.status === "disconnected") return false;
      if (hasPhase && host.lifecycle?.phase !== "active") return false;
      return true;
    });
    return active.map((host) => host.id).filter((id) => id.length > 0);
  } catch (error) {
    logLifecycleOrTransientWarning(
      logger,
      "cleanup:list-active-hosts",
      "belay snapshot cleanup host list skipped",
      "belay snapshot cleanup host list failed",
      { error: errorMessage(error) },
      error,
      signal,
    );
    return [];
  }
}

export type ReleaseSnapshotEnvironmentResult =
  | { readonly status: "deleted"; readonly environmentId: string; readonly path: string }
  | { readonly status: "would_delete"; readonly environmentId: string; readonly path: string }
  | { readonly status: "already_deleted"; readonly environmentId: string }
  | { readonly status: "skipped"; readonly environmentId: string; readonly reason: string }
  | { readonly status: "failed"; readonly environmentId: string; readonly error: string };

export interface ReleaseBelaySnapshotEnvironmentOptions {
  readonly environmentId: string;
  readonly expectedSnapshotPath?: string | null;
  readonly knownEnvironment?: SnapshotEnvironmentLike | undefined;
  readonly logger?: LoggerPort | undefined;
  readonly dryRun?: boolean;
  readonly minAgeMs?: number;
  readonly nowMs?: number;
  readonly projectSourcePaths?: ReadonlySet<string>;
  readonly signal?: AbortSignal;
  readonly retryDelaysMs?: readonly number[];
}

/**
 * Releases one ephemeral BB `project-checkout` review-snapshot environment after
 * passing safety checks: exists & active (not destroyed/teardown/provisioning/retiring),
 * not externally held, strictly unmanaged project-checkout provider, Belay review-snapshot
 * path guard (and not a project source), optional minimum age grace period, zero
 * unarchived threads, and zero pinned threads (including archived).
 */
export async function releaseBelaySnapshotEnvironment(
  bb: BbPluginApi,
  options: ReleaseBelaySnapshotEnvironmentOptions,
): Promise<ReleaseSnapshotEnvironmentResult> {
  const { environmentId, expectedSnapshotPath, logger, dryRun = false, signal } = options;
  if (signal?.aborted) {
    return { status: "skipped", environmentId, reason: "aborted" };
  }
  const sdk = getOptionalSdk(bb);
  const deleteFn = sdk?.environments?.delete;
  const getFn = sdk?.environments?.get;
  const listThreadsFn = sdk?.threads?.list;
  if (!sdk || typeof deleteFn !== "function") {
    return { status: "skipped", environmentId, reason: "environments_api_unavailable" };
  }

  let env: SnapshotEnvironmentLike | null | undefined = options.knownEnvironment;
  if (env === undefined) {
    if (typeof getFn !== "function") {
      return { status: "skipped", environmentId, reason: "environments_get_unavailable" };
    }
    try {
      env = await retryIdempotentListRead(() => getFn({ environmentId }), {
        signal,
        delaysMs: options.retryDelaysMs,
      });
    } catch (error) {
      if (isEnvironmentMissingOrDestroyedError(error)) {
        return { status: "already_deleted", environmentId };
      }
      if (isExpectedDisconnectOrLifecycleOnly(error, signal)) {
        logger?.debug?.("belay snapshot env inspect skipped", {
          environmentId,
          error: errorMessage(error),
        });
        return { status: "skipped", environmentId, reason: "aborted" };
      }
      const message = errorMessage(error);
      if (isTransientLoopbackReadError(error)) {
        emitRateLimitedWarn(logger, "cleanup:env-inspect", "belay snapshot env inspect failed", {
          environmentId,
          error: message,
        });
      } else {
        logger?.warn("belay snapshot env inspect failed", { environmentId, error: message });
      }
      return { status: "failed", environmentId, error: message };
    }
  }
  if (signal?.aborted) {
    return { status: "skipped", environmentId, reason: "aborted" };
  }
  if (!env) {
    return { status: "already_deleted", environmentId };
  }

  const lifecycleState = isAlreadyDestroyedOrTeardown(env);
  if (lifecycleState === "destroyed") {
    return { status: "already_deleted", environmentId };
  }
  if (lifecycleState === "teardown") {
    return { status: "skipped", environmentId, reason: "already_tearing_down" };
  }
  if (isProvisioningOrRetiring(env)) {
    return { status: "skipped", environmentId, reason: "provisioning_or_retiring" };
  }
  if (isExternallyHeld(env)) {
    return { status: "skipped", environmentId, reason: "held_externally" };
  }

  if (!isUnmanagedSnapshotProvider(env)) {
    return { status: "skipped", environmentId, reason: "not_unmanaged_project_checkout" };
  }

  const { path: envPath, consistent } = extractEnvironmentPath(env);
  if (!consistent || !isBelayReviewSnapshotPath(envPath, expectedSnapshotPath)) {
    return { status: "skipped", environmentId, reason: "path_not_belay_review_snapshot" };
  }
  const safePath = envPath as string;

  if (options.projectSourcePaths?.has(normalizeWorkspacePath(safePath))) {
    return { status: "skipped", environmentId, reason: "project_source" };
  }

  const minAgeMs = options.minAgeMs ?? 0;
  if (minAgeMs > 0) {
    const nowMs = options.nowMs ?? Date.now();
    if (typeof env.createdAt !== "number" || nowMs - env.createdAt < minAgeMs) {
      return { status: "skipped", environmentId, reason: "recently_created" };
    }
  }

  if (typeof listThreadsFn !== "function") {
    return { status: "skipped", environmentId, reason: "thread_check_unavailable" };
  }

  try {
    if (signal?.aborted) {
      return { status: "skipped", environmentId, reason: "aborted" };
    }
    const activeThreads = await retryIdempotentListRead(
      () =>
        listThreadsFn({
          environmentId,
          archived: false,
          includeHidden: true,
          limit: THREAD_LIST_PAGE_SIZE,
        }),
      { signal, delaysMs: options.retryDelaysMs },
    );
    if (activeThreads.length > 0) {
      return { status: "skipped", environmentId, reason: "has_active_threads" };
    }

    let truncated = true;
    for (let page = 0; page < THREAD_LIST_MAX_PAGES; page += 1) {
      if (signal?.aborted) {
        return { status: "skipped", environmentId, reason: "aborted" };
      }
      const archivedThreads = await retryIdempotentListRead(
        () =>
          listThreadsFn({
            environmentId,
            archived: true,
            includeHidden: true,
            limit: THREAD_LIST_PAGE_SIZE,
            offset: page * THREAD_LIST_PAGE_SIZE,
          }),
        { signal, delaysMs: options.retryDelaysMs },
      );
      if (archivedThreads.some((thread) => thread.pinnedAt !== null && thread.pinnedAt !== undefined)) {
        return { status: "skipped", environmentId, reason: "has_pinned_threads" };
      }
      if (archivedThreads.length < THREAD_LIST_PAGE_SIZE) {
        truncated = false;
        break;
      }
    }
    if (truncated) {
      return { status: "skipped", environmentId, reason: "thread_check_truncated" };
    }
  } catch (error) {
    if (isExpectedDisconnectOrLifecycleOnly(error, signal)) {
      logger?.debug?.("belay snapshot env thread check skipped", {
        environmentId,
        error: errorMessage(error),
      });
      return { status: "skipped", environmentId, reason: "aborted" };
    }
    const message = errorMessage(error);
    if (isTransientLoopbackReadError(error)) {
      emitRateLimitedWarn(
        logger,
        "cleanup:env-thread-check",
        "belay snapshot env thread check failed",
        { environmentId, error: message },
      );
    } else {
      logger?.warn("belay snapshot env thread check failed", { environmentId, error: message });
    }
    return { status: "failed", environmentId, error: message };
  }

  if (signal?.aborted) {
    return { status: "skipped", environmentId, reason: "aborted" };
  }
  if (dryRun) {
    return { status: "would_delete", environmentId, path: safePath };
  }

  try {
    await deleteFn({ environmentId });
    return { status: "deleted", environmentId, path: safePath };
  } catch (error) {
    if (isEnvironmentMissingOrDestroyedError(error)) {
      return { status: "already_deleted", environmentId };
    }
    const message = errorMessage(error);
    logger?.warn("belay snapshot env delete failed", {
      environmentId,
      snapshotPath: safePath,
      error: message,
    });
    return { status: "failed", environmentId, error: message };
  }
}

export interface ReleaseRoundSnapshotEnvironmentsRequest {
  readonly sessionId: string;
  readonly roundId: string;
  readonly repoPath: string;
  readonly snapshotPath: string | null;
  readonly actorIds: readonly string[];
}

export async function releaseRoundSnapshotEnvironments(
  bb: BbPluginApi,
  req: ReleaseRoundSnapshotEnvironmentsRequest,
  options: {
    readonly actorEnvironmentCache?: ActorEnvironmentCache | undefined;
    readonly logger?: LoggerPort | undefined;
    readonly signal?: AbortSignal;
    readonly retryDelaysMs?: readonly number[];
  } = {},
): Promise<readonly ReleaseSnapshotEnvironmentResult[]> {
  if (!isBelayReviewSnapshotPath(req.snapshotPath) || options.signal?.aborted) {
    return [];
  }
  const snapshotPath = req.snapshotPath as string;
  const normalizedExpected = normalizeWorkspacePath(snapshotPath);
  const sdk = getOptionalSdk(bb);
  if (!sdk) return [];

  const candidateIds = new Set<string>();
  const knownById = new Map<string, SnapshotEnvironmentLike>();

  for (const actorId of req.actorIds) {
    if (options.signal?.aborted) return [];
    const cached = options.actorEnvironmentCache?.get(actorId);
    if (cached) {
      candidateIds.add(cached);
      continue;
    }
    const getThreadFn = sdk.threads?.get;
    if (typeof getThreadFn === "function") {
      try {
        const thread = await getThreadFn({ threadId: actorId });
        if (typeof thread?.environmentId === "string" && thread.environmentId.length > 0) {
          candidateIds.add(thread.environmentId);
        }
      } catch {
        /* seat thread may already be deleted; fall back to environments.list below */
      }
    }
  }

  if (candidateIds.size === 0 && !options.signal?.aborted) {
    try {
      const scan = await listActiveEnvironments(sdk, options.signal, options.retryDelaysMs);
      for (const env of scan.environments) {
        if (options.signal?.aborted) break;
        const { path: envPath, consistent } = extractEnvironmentPath(env);
        if (
          consistent &&
          envPath !== null &&
          normalizeWorkspacePath(envPath) === normalizedExpected
        ) {
          candidateIds.add(env.id);
          knownById.set(env.id, env);
        }
      }
    } catch (error) {
      logLifecycleOrTransientWarning(
        options.logger,
        "cleanup:env-discovery",
        "belay snapshot env discovery skipped",
        "belay snapshot env discovery failed",
        {
          roundId: req.roundId,
          snapshotPath,
          error: errorMessage(error),
        },
        error,
        options.signal,
      );
    }
  }

  const results: ReleaseSnapshotEnvironmentResult[] = [];
  for (const environmentId of candidateIds) {
    if (options.signal?.aborted) break;
    const result = await releaseBelaySnapshotEnvironment(bb, {
      environmentId,
      expectedSnapshotPath: snapshotPath,
      knownEnvironment: knownById.get(environmentId),
      logger: options.logger,
      minAgeMs: 0,
      signal: options.signal,
      retryDelaysMs: options.retryDelaysMs,
    });
    results.push(result);
    if (result.status === "skipped") {
      options.logger?.debug("belay snapshot env release skipped", {
        roundId: req.roundId,
        environmentId,
        reason: result.reason,
      });
    }
  }

  for (const actorId of req.actorIds) {
    options.actorEnvironmentCache?.delete(actorId);
  }
  return results;
}

export interface CleanupOrphanedReviewEnvironmentsDeps {
  readonly stores: BelayStores;
  readonly hosts: HostRouter;
  readonly logger?: LoggerPort | undefined;
  readonly dryRun?: boolean;
  readonly maxSnapshotAgeMs?: number;
  readonly minEnvironmentAgeMs?: number;
  readonly nowMs?: number;
  /** Per-caller cancellation signal; detaches only that caller from shared single-flight work. */
  readonly signal?: AbortSignal;
  /** Runtime/plugin disposal signal bound to the underlying shared single-flight execution. */
  readonly disposeSignal?: AbortSignal;
  readonly retryDelaysMs?: readonly number[];
}

export interface CleanupOrphanedReviewEnvironmentsResult {
  readonly dryRun: boolean;
  readonly scanned: number;
  readonly matchedSnapshots: number;
  readonly deletedEnvironmentIds: readonly string[];
  readonly skipped: readonly { readonly environmentId: string; readonly reason: string }[];
  readonly failed: readonly { readonly environmentId: string; readonly error: string }[];
  readonly prunedDiskSnapshots: number;
}

async function runCleanupOrphanedBelayReviewEnvironments(
  bb: BbPluginApi,
  deps: CleanupOrphanedReviewEnvironmentsDeps,
  executionSignal?: AbortSignal,
): Promise<CleanupOrphanedReviewEnvironmentsResult> {
  const dryRun = deps.dryRun === true;
  const maxSnapshotAgeMs = deps.maxSnapshotAgeMs ?? DEFAULT_MAX_SNAPSHOT_AGE_MS;
  const minEnvironmentAgeMs = deps.minEnvironmentAgeMs ?? DEFAULT_MIN_ENVIRONMENT_AGE_MS;
  const nowMs = deps.nowMs ?? Date.now();
  const signal = executionSignal;
  const retryDelaysMs = deps.retryDelaysMs;
  const sdk = getOptionalSdk(bb);

  const deletedEnvironmentIds: string[] = [];
  const skipped: Array<{ readonly environmentId: string; readonly reason: string }> = [];
  const failed: Array<{ readonly environmentId: string; readonly error: string }> = [];
  const protectedRoundIds = new Set<string>();
  let scanned = 0;
  let matchedSnapshots = 0;
  let envListComplete = false;

  if (sdk?.environments?.list !== undefined && !signal?.aborted) {
    const projectSourcePaths = await listProjectSourcePaths(
      sdk,
      deps.logger,
      signal,
      retryDelaysMs,
    );
    if (!signal?.aborted) {
      let scan: ActiveEnvironmentsScan | null = null;
      try {
        scan = await listActiveEnvironments(sdk, signal, retryDelaysMs);
      } catch (error) {
        logLifecycleOrTransientWarning(
          deps.logger,
          "cleanup:orphan-env-list",
          "belay snapshot orphan env list skipped",
          "belay snapshot orphan env list failed",
          { error: errorMessage(error) },
          error,
          signal,
        );
      }
      if (scan !== null && !signal?.aborted) {
        scanned = scan.environments.length;
        envListComplete = !scan.truncated && !scan.aborted;
        for (const env of scan.environments) {
          if (signal?.aborted) break;
          const { path: envPath, consistent } = extractEnvironmentPath(env);
          if (!consistent || !isBelayReviewSnapshotPath(envPath)) continue;
          matchedSnapshots += 1;
          const safePath = envPath as string;
          const roundId = extractBelayReviewSnapshotRoundId(safePath);
          // Re-read running rounds right before evaluating each candidate so concurrent
          // `reviews.start` calls during async pagination cannot be swept.
          const current = readRunningRoundSets(deps.stores);
          if (
            current.activeSnapshotPaths.has(normalizeWorkspacePath(safePath)) ||
            (roundId !== null && current.activeRoundIdSet.has(roundId))
          ) {
            skipped.push({ environmentId: env.id, reason: "round_running" });
            if (roundId !== null) protectedRoundIds.add(roundId);
            continue;
          }
          const res = await releaseBelaySnapshotEnvironment(bb, {
            environmentId: env.id,
            expectedSnapshotPath: safePath,
            knownEnvironment: env,
            logger: deps.logger,
            dryRun,
            minAgeMs: minEnvironmentAgeMs,
            nowMs,
            projectSourcePaths,
            signal,
            retryDelaysMs,
          });
          if (res.status === "deleted" || res.status === "would_delete") {
            deletedEnvironmentIds.push(res.environmentId);
          } else if (res.status === "skipped") {
            if (res.reason === "aborted" && signal?.aborted) break;
            skipped.push({ environmentId: res.environmentId, reason: res.reason });
            if (roundId !== null) protectedRoundIds.add(roundId);
          } else if (res.status === "failed") {
            failed.push({ environmentId: res.environmentId, error: res.error });
            if (roundId !== null) protectedRoundIds.add(roundId);
          }
        }
      }
    }
  }

  let prunedDiskSnapshots = 0;
  if (!dryRun && !signal?.aborted && envListComplete) {
    // Re-read running rounds once more and keep every skipped/failed live BB snapshot env protected.
    const finalRunning = readRunningRoundSets(deps.stores);
    const activeRoundIds = [...new Set([...finalRunning.activeRoundIds, ...protectedRoundIds])];
    const activeHostIds = await listActiveHostIds(bb, signal, retryDelaysMs, deps.logger);
    for (const hostId of activeHostIds) {
      if (signal?.aborted) break;
      try {
        const hostPort = deps.hosts.forHost(hostId) as ReturnType<HostRouter["forHost"]> & {
          readonly pruneReviewSnapshotsWithSignal?: (
            input: { readonly activeRoundIds: readonly string[]; readonly maxAgeMs: number },
            options?: { readonly signal?: AbortSignal },
          ) => Promise<{ readonly prunedCount: number }>;
        };
        const pruned =
          typeof hostPort.pruneReviewSnapshotsWithSignal === "function"
            ? await hostPort.pruneReviewSnapshotsWithSignal(
                { activeRoundIds, maxAgeMs: maxSnapshotAgeMs },
                signal ? { signal } : undefined,
              )
            : await hostPort.pruneReviewSnapshots({
                activeRoundIds,
                maxAgeMs: maxSnapshotAgeMs,
              });
        prunedDiskSnapshots += pruned.prunedCount;
      } catch (error) {
        logLifecycleOrTransientWarning(
          deps.logger,
          `cleanup:disk-prune:${hostId}`,
          "belay disk snapshot prune skipped on unavailable host",
          "belay disk snapshot prune failed",
          {
            hostId,
            error: errorMessage(error),
          },
          error,
          signal,
        );
      }
    }
  }

  return {
    dryRun,
    scanned,
    matchedSnapshots,
    deletedEnvironmentIds,
    skipped,
    failed,
    prunedDiskSnapshots,
  };
}

function cleanupPolicySignature(deps: CleanupOrphanedReviewEnvironmentsDeps): string {
  return JSON.stringify({
    maxSnapshotAgeMs: deps.maxSnapshotAgeMs ?? DEFAULT_MAX_SNAPSHOT_AGE_MS,
    minEnvironmentAgeMs: deps.minEnvironmentAgeMs ?? DEFAULT_MIN_ENVIRONMENT_AGE_MS,
    nowMs: deps.nowMs ?? null,
    retryDelaysMs: deps.retryDelaysMs ?? null,
  });
}

async function awaitCallerCleanup(
  promise: Promise<CleanupOrphanedReviewEnvironmentsResult>,
  callerSignal: AbortSignal | undefined,
  dryRun: boolean,
): Promise<CleanupOrphanedReviewEnvironmentsResult> {
  try {
    return await raceWithCallerSignal(promise, callerSignal);
  } catch (error) {
    if (isExpectedDisconnectOrLifecycleOnly(error, callerSignal)) {
      return emptyCleanupResult(dryRun);
    }
    throw error;
  }
}

export async function cleanupOrphanedBelayReviewEnvironments(
  bb: BbPluginApi,
  deps: CleanupOrphanedReviewEnvironmentsDeps,
): Promise<CleanupOrphanedReviewEnvironmentsResult> {
  const dryRun = deps.dryRun === true;
  if (deps.signal?.aborted || deps.disposeSignal?.aborted) {
    return emptyCleanupResult(dryRun);
  }
  if (dryRun) {
    const combined = new AbortController();
    const onAbort = () => {
      if (!combined.signal.aborted) combined.abort();
    };
    deps.signal?.addEventListener("abort", onAbort, { once: true });
    deps.disposeSignal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await runCleanupOrphanedBelayReviewEnvironments(bb, deps, combined.signal);
    } finally {
      deps.signal?.removeEventListener("abort", onAbort);
      deps.disposeSignal?.removeEventListener("abort", onAbort);
    }
  }

  const signature = cleanupPolicySignature(deps);
  const existing = inflightCleanupByStores.get(deps.stores);
  if (existing) {
    if (existing.signature === signature) {
      return awaitCallerCleanup(existing.promise, deps.signal, false);
    }
    try {
      await raceWithCallerSignal(
        existing.promise.catch(() => undefined),
        deps.signal,
      );
    } catch {
      return emptyCleanupResult(false);
    }
    if (deps.signal?.aborted || deps.disposeSignal?.aborted) {
      return emptyCleanupResult(false);
    }
    return cleanupOrphanedBelayReviewEnvironments(bb, deps);
  }

  // Bind the shared single-flight execution ONLY to `disposeSignal`, never to the first caller's `signal`.
  const promise = runCleanupOrphanedBelayReviewEnvironments(bb, deps, deps.disposeSignal).finally(
    () => {
      if (inflightCleanupByStores.get(deps.stores)?.promise === promise) {
        inflightCleanupByStores.delete(deps.stores);
      }
    },
  );
  promise.catch(() => undefined);
  inflightCleanupByStores.set(deps.stores, { signature, promise });
  return awaitCallerCleanup(promise, deps.signal, false);
}
