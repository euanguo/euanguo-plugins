export type PermissionMode = "accept-edits" | "auto" | "full";

export const CONTEXT_SETTLE_WINDOW_MS = 200;

export interface ComposerTrackState {
  lastMode: PermissionMode | undefined;
  lastProjectId: string | null | undefined;
  lastProviderId: string | undefined;
  lastContextChangeAtMs: number;
  inFlight: boolean;
  userOptedOut: boolean;
  attemptedProviders: Set<string>;
}

export interface EvaluateNewThreadInput {
  scopeKind: string;
  projectId: string | null;
  providerId: string | undefined;
  permissionMode: PermissionMode | undefined;
  providersReady: boolean;
  supportedModes: readonly PermissionMode[] | undefined;
  pluginEnabled: boolean;
  persistedAutoOptOut: boolean;
  track: ComposerTrackState;
  nowMs?: number;
}

export type EvaluateDecision =
  | {
      action: "skip";
      persistAutoOptOut?: boolean;
    }
  | {
      action: "apply-full";
    };

export function createComposerTrackState(): ComposerTrackState {
  return {
    lastMode: undefined,
    lastProjectId: undefined,
    lastProviderId: undefined,
    lastContextChangeAtMs: 0,
    inFlight: false,
    userOptedOut: false,
    attemptedProviders: new Set(),
  };
}

/**
 * Decide whether a mounted New Thread composer should be defaulted to `full`,
 * while distinguishing provider/project switches from explicit user mode changes.
 */
export function evaluateNewThreadDefault(input: EvaluateNewThreadInput): EvaluateDecision {
  if (input.scopeKind !== "new-thread") {
    return { action: "skip" };
  }

  const { track, permissionMode } = input;
  const nowMs = input.nowMs ?? Date.now();

  if (track.inFlight) {
    if (permissionMode === "full") {
      track.lastMode = "full";
      track.userOptedOut = false;
      return input.persistedAutoOptOut
        ? { action: "skip", persistAutoOptOut: false }
        : { action: "skip" };
    }
    return { action: "skip" };
  }

  const projectChanged =
    track.lastProjectId !== undefined && track.lastProjectId !== input.projectId;
  const providerChanged =
    track.lastProviderId !== undefined && track.lastProviderId !== input.providerId;
  if (projectChanged || providerChanged) {
    track.lastMode = undefined;
    track.lastContextChangeAtMs = nowMs;
  }
  track.lastProjectId = input.projectId;
  track.lastProviderId = input.providerId;

  // Single-mode providers (like Pi) force `full` without a picker; don't let
  // their forced mode act as a baseline when switching to multi-mode providers.
  if (
    !input.providersReady ||
    !input.providerId ||
    !input.supportedModes ||
    input.supportedModes.length <= 1
  ) {
    track.lastMode = undefined;
    return { action: "skip" };
  }

  if (permissionMode === "full") {
    track.lastMode = "full";
    track.userOptedOut = false;
    return input.persistedAutoOptOut
      ? { action: "skip", persistAutoOptOut: false }
      : { action: "skip" };
  }

  const settling = nowMs - track.lastContextChangeAtMs < CONTEXT_SETTLE_WINDOW_MS;
  if (
    !settling &&
    track.lastMode !== undefined &&
    permissionMode !== undefined &&
    track.lastMode !== permissionMode
  ) {
    track.userOptedOut = true;
    track.lastMode = permissionMode;
    return permissionMode === "auto"
      ? { action: "skip", persistAutoOptOut: true }
      : { action: "skip" };
  }

  track.lastMode = permissionMode;

  if (!input.pluginEnabled) {
    return { action: "skip" };
  }
  if (track.userOptedOut || input.persistedAutoOptOut) {
    return { action: "skip" };
  }
  if (permissionMode !== "auto") {
    return { action: "skip" };
  }
  if (!input.supportedModes.includes("full")) {
    return { action: "skip" };
  }
  if (track.attemptedProviders.has(input.providerId)) {
    return { action: "skip" };
  }

  return { action: "apply-full" };
}
