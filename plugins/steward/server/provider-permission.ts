import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  STEWARD_PERMISSION_MODES,
  type StewardPermissionMode,
} from "../lib/domain/types.ts";

export type StewardPermissionModeResolver = (
  providerId: string,
  requested: StewardPermissionMode,
) => Promise<StewardPermissionMode>;

const PERMISSION_CACHE_TTL_MS = 60_000;

function isStewardPermissionMode(value: string): value is StewardPermissionMode {
  return (STEWARD_PERMISSION_MODES as readonly string[]).includes(value);
}

/**
 * Pick the closest permission mode a provider actually supports.
 *
 * - With an explicit supported list: keep the requested mode when supported,
 *   otherwise prefer `auto` -> `full` -> `accept-edits` -> first valid mode.
 * - Without provider capabilities (offline / test mocks): apply known safe
 *   defaults for providers with restricted permission modes.
 */
export function resolveCompatiblePermissionMode(
  providerId: string,
  requested: StewardPermissionMode,
  supportedModes?: readonly string[] | null,
): StewardPermissionMode {
  const validSupported = (supportedModes ?? []).filter(
    (mode): mode is StewardPermissionMode =>
      typeof mode === "string" && isStewardPermissionMode(mode),
  );
  if (validSupported.length > 0) {
    if (validSupported.includes(requested)) return requested;
    if (validSupported.includes("auto")) return "auto";
    if (validSupported.includes("full")) return "full";
    if (validSupported.includes("accept-edits")) return "accept-edits";
    return validSupported[0] ?? requested;
  }

  if (providerId === "pi" || providerId === "bb-harness") return "full";
  if (providerId.startsWith("acp-") && requested === "auto") return "full";
  return requested;
}

interface ProviderCapabilityRecord {
  readonly id?: unknown;
  readonly permissionModes?: unknown;
  readonly capabilities?: {
    readonly permissionModes?: unknown;
  };
}

function readSupportedModes(record: ProviderCapabilityRecord): readonly string[] | null {
  const raw = Array.isArray(record.capabilities?.permissionModes)
    ? record.capabilities?.permissionModes
    : Array.isArray(record.permissionModes)
      ? record.permissionModes
      : null;
  if (!raw) return null;
  return raw.filter((mode): mode is string => typeof mode === "string");
}

/**
 * Build an async resolver backed by a 60s TTL cache over `providers.list()`.
 * Any SDK/catalog failure falls back to the pure known-provider defaults and
 * never throws, so spawns remain resilient when the host catalog is offline.
 */
export function createProviderPermissionResolver(
  providers?: Pick<BbPluginApi["sdk"]["providers"], "list">,
): StewardPermissionModeResolver {
  let cachedAt = 0;
  let cache: Map<string, readonly string[] | null> | null = null;
  let inflight: Promise<Map<string, readonly string[] | null>> | null = null;

  const loadCatalog = async (): Promise<Map<string, readonly string[] | null>> => {
    const currentNow = Date.now();
    if (cache && currentNow - cachedAt < PERMISSION_CACHE_TTL_MS) {
      return cache;
    }
    const listFn =
      providers && typeof providers.list === "function"
        ? providers.list.bind(providers)
        : null;
    if (!listFn) {
      return cache ?? new Map();
    }
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const result = await listFn();
        const entries: unknown[] = Array.isArray(result)
          ? result
          : Array.isArray((result as { providers?: unknown } | null)?.providers)
            ? ((result as { providers: unknown[] }).providers)
            : [];
        const next = new Map<string, readonly string[] | null>();
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") continue;
          const record = entry as ProviderCapabilityRecord;
          if (typeof record.id !== "string") continue;
          next.set(record.id, readSupportedModes(record));
        }
        cache = next;
        cachedAt = Date.now();
        return next;
      } catch {
        // Cache the fallback briefly to avoid hammering a failing catalog.
        cache = cache ?? new Map();
        cachedAt = Date.now();
        return cache;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  return async (providerId, requested) => {
    let catalog: Map<string, readonly string[] | null>;
    try {
      catalog = await loadCatalog();
    } catch {
      catalog = cache ?? new Map();
    }
    const supported = catalog.get(providerId) ?? null;
    return resolveCompatiblePermissionMode(providerId, requested, supported);
  };
}
