import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { isCallerDisconnectOrAbortError } from "./loopback-retry.ts";

export type StewardDomainErrorCode =
  | "not_found"
  | "conflict"
  | "invalid"
  | "forbidden";

export function stewardRefusal(
  code: StewardDomainErrorCode,
  message: string,
): experimental_PluginRpcRefusal {
  return new experimental_PluginRpcRefusal({ code, message });
}

export function stewardNotFound(message: string): experimental_PluginRpcRefusal {
  return stewardRefusal("not_found", message);
}

export function stewardConflict(message: string): experimental_PluginRpcRefusal {
  return stewardRefusal("conflict", message);
}

export function stewardInvalid(message: string): experimental_PluginRpcRefusal {
  return stewardRefusal("invalid", message);
}

export function stewardForbidden(message: string): experimental_PluginRpcRefusal {
  return stewardRefusal("forbidden", message);
}

/**
 * Normalizes expected domain errors into `experimental_PluginRpcRefusal` and
 * rethrows client aborts without spurious warning noise.
 */
export async function withStewardRpcBoundary<T>(
  signal: AbortSignal | undefined,
  logWarn: ((message: string) => void) | undefined,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof experimental_PluginRpcRefusal) {
      throw error;
    }
    if (isCallerDisconnectOrAbortError(error, signal)) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    logWarn?.(`[steward] ${label} failed: ${detail}`);
    throw error;
  }
}
