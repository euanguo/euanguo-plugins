/**
 * Pure policy guards for Harbor Captain: single-layer anti-cycle enforcement,
 * ownership checks, Feature Captain spawn scope confinement, circuit breaker,
 * user-stop suppression, and caller checks.
 */

import {
  type CaptainMemberRecord,
  type CaptainRecord,
  type CaptainSettings,
} from "../../lib/domain/captain.ts";
import { isWithinPath } from "../../lib/domain/feature-root.ts";
import { RpcError } from "../../lib/domain/rpc-error.ts";
import type { CaptainStore } from "../../lib/stores/captain-store.ts";

export interface CaptainCallerLike {
  readonly kind: "client" | "plugin";
  readonly pluginId?: string;
}

export function assertCaptainEnabled(settings: CaptainSettings): void {
  if (!settings.enabled) {
    throw new RpcError("blocked", "Harbor Captain is currently disabled in Harbor Settings.");
  }
}

export function assertClientCaller(caller: CaptainCallerLike | undefined): void {
  if (caller?.kind !== "client") {
    throw new RpcError(
      "blocked",
      "This Captain action requires a verified client caller (plugin RPC callers are blocked).",
    );
  }
}

/**
 * Enforces the single-layer hierarchy invariant on promote: a thread that is
 * already an active crew member or already has a parent thread cannot be
 * promoted into a Captain.
 */
export function assertSingleLayerPromote(
  store: CaptainStore,
  threadId: string,
  parentThreadId: string | null | undefined,
): void {
  const existingMember = store.getMember(threadId);
  if (existingMember !== undefined && existingMember.state === "active") {
    throw new RpcError(
      "blocked",
      `Thread ${threadId} is already an active crew member of ${existingMember.captainThreadId} and cannot be promoted.`,
    );
  }
  if (typeof parentThreadId === "string" && parentThreadId.trim().length > 0) {
    throw new RpcError(
      "blocked",
      `Thread ${threadId} is a child thread of ${parentThreadId}. Single-layer orchestration forbids promoting child threads as captains.`,
    );
  }
}

/**
 * Enforces single-layer hierarchy on adopt: no self-adopt, no adopting an
 * active/paused captain, and no stealing another captain's active crew member.
 */
export function assertSingleLayerAdopt(
  store: CaptainStore,
  captainThreadId: string,
  crewThreadId: string,
): void {
  if (crewThreadId === captainThreadId) {
    throw new RpcError("invalid", "A captain cannot adopt itself as crew.");
  }
  const targetAsCaptain = store.getCaptain(crewThreadId);
  if (targetAsCaptain !== undefined && targetAsCaptain.state !== "demoted") {
    throw new RpcError(
      "blocked",
      `Thread ${crewThreadId} is already a captain (${targetAsCaptain.state}). Demote or hand it off before adopting it.`,
    );
  }
  const existingMember = store.getMember(crewThreadId);
  if (
    existingMember !== undefined &&
    existingMember.state === "active" &&
    existingMember.captainThreadId !== captainThreadId
  ) {
    throw new RpcError(
      "conflict",
      `Thread ${crewThreadId} is already assigned to captain ${existingMember.captainThreadId}. Release it there first.`,
    );
  }
}

export function assertCrewOwnership(
  store: CaptainStore,
  captainThreadId: string,
  crewThreadId: string,
): CaptainMemberRecord {
  const member = store.getActiveMemberOf(captainThreadId, crewThreadId);
  if (member === undefined) {
    throw new RpcError(
      "blocked",
      `Thread ${crewThreadId} is not an active crew member owned by captain ${captainThreadId}.`,
    );
  }
  return member;
}

export function assertNotAdoptedArchive(member: CaptainMemberRecord): void {
  if (member.origin === "adopted") {
    throw new RpcError(
      "blocked",
      `Crew thread ${member.crewThreadId} was adopted from outside this captain. Archiving adopted threads is forbidden; use release or stop instead.`,
    );
  }
}

export function isBlockedByUserStop(captain: CaptainRecord): boolean {
  return captain.pausedReason === "user_stopped" || captain.lastStoppedAt !== null;
}

export interface FeatureSpawnScopeInput {
  readonly featureName: string;
  readonly allowedRoots: readonly string[];
  readonly forbiddenRoots?: readonly string[];
  readonly allowedProjectIds: readonly string[];
  readonly targetPath: string | null;
  readonly targetProjectId: string | null;
}

/**
 * Confines Feature Captain `spawn` calls to the bound feature's root folder,
 * writable member worktree directories (excluding read-only `ref` paths), or
 * its owning Features project.
 */
export function assertFeatureSpawnScope(input: FeatureSpawnScopeInput): void {
  if (input.targetPath !== null) {
    const target = input.targetPath;
    if (input.forbiddenRoots?.some((root) => isWithinPath(root, target))) {
      throw new RpcError(
        "blocked",
        `Feature Captain for "${input.featureName}" cannot spawn inside a read-only reference repository (${target}).`,
      );
    }
    if (input.allowedRoots.some((root) => isWithinPath(root, target))) return;
    throw new RpcError(
      "blocked",
      `Feature Captain for "${input.featureName}" cannot spawn outside the bound feature repositories (${target}).`,
    );
  }
  if (input.targetProjectId !== null && input.allowedProjectIds.includes(input.targetProjectId)) {
    return;
  }
  throw new RpcError(
    "blocked",
    `Feature Captain for "${input.featureName}" must target a directory or project inside the bound feature.`,
  );
}

export interface BreakerCheckResult {
  readonly allowed: boolean;
  readonly wakeCount: number;
}

/**
 * Evaluates the wake circuit breaker respecting `breaker_reset_at` so a human
 * `resume` immediately clears the tripped window instead of re-tripping.
 */
export function evaluateCircuitBreaker(input: {
  readonly store: CaptainStore;
  readonly captain: CaptainRecord;
  readonly settings: CaptainSettings;
  readonly now: number;
}): BreakerCheckResult {
  const { store, captain, settings, now } = input;
  const windowStart = Math.max(now - settings.breakerWindowMs, captain.breakerResetAt ?? 0);
  const wakeCount = store.countWakesSince(captain.threadId, windowStart, ["sent", "queued"]);
  if (wakeCount >= settings.breakerMaxWakes) {
    store.pause(captain.threadId, "breaker_tripped", { now });
    return { allowed: false, wakeCount };
  }
  return { allowed: true, wakeCount };
}
