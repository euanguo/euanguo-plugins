import {
  type ArtifactFingerprint,
  type CanonicalTreeAnchorSource,
  canonicalJson,
  extractCanonicalTreeAnchor,
  type SessionRecord,
} from "../../domain/index.ts";
import type {
  AuthorityPort,
  ClockPort,
  HashPort,
  HostPort,
  HostRouter,
  LoggerPort,
  NotificationPort,
  SpillPort,
  TimerPort,
  VerifierPort,
} from "../../ports/index.ts";
import type { BelayLedger } from "../ledger/store.ts";
import type { DecisionStore } from "../ledger/store-decision.ts";
import type { LoopStore } from "../ledger/store-loop.ts";
import type { ReviewStore } from "../ledger/store-review.ts";
import type { WorkspaceStore } from "../ledger/store-workspace.ts";
import { BelayServiceError } from "./errors.ts";

export interface BelayStores {
  readonly ledger: BelayLedger;
  readonly review: ReviewStore;
  readonly workspace: WorkspaceStore;
  readonly loop: LoopStore;
  readonly decision: DecisionStore;
  init(): void;
}

export interface CoreServiceContext {
  readonly stores: BelayStores;
  readonly hostRouter: HostRouter;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly verifier?: VerifierPort;
  readonly authority?: AuthorityPort;
  readonly logger?: LoggerPort;
  readonly spillPort?: SpillPort;
  /** Parent-thread settle wakeup delivery (host/plugin supplied). */
  readonly notifier?: NotificationPort;
  /** Pure timer factory for Core-owned review round watchdogs. */
  readonly timers?: TimerPort;
}

export function requireSession(
  stores: BelayStores,
  input: { readonly repoPath?: string | undefined; readonly sessionId?: string | undefined },
): SessionRecord {
  const session =
    input.sessionId !== undefined
      ? stores.ledger.getSessionById(input.sessionId)
      : stores.ledger.getLatestSession(input.repoPath);
  if (session === null) {
    throw new BelayServiceError(
      "NO_SESSION",
      input.sessionId !== undefined
        ? `Session "${input.sessionId}" not found.`
        : `No active session found${input.repoPath !== undefined ? ` for "${input.repoPath}"` : ""}.`,
    );
  }
  if (
    input.repoPath !== undefined &&
    input.sessionId !== undefined &&
    session.repoPath !== input.repoPath
  ) {
    throw new BelayServiceError(
      "NO_SESSION",
      `Session "${input.sessionId}" does not belong to repository "${input.repoPath}".`,
    );
  }
  return session;
}

export async function resolveHost(
  hostRouter: HostRouter,
  preferredHostId?: string | null,
): Promise<{ readonly hostId: string; readonly host: HostPort }> {
  const hostId = await hostRouter.resolveDefaultHostId(preferredHostId ?? null);
  return { hostId, host: hostRouter.forHost(hostId) };
}

function isNonGitRepositoryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not a git repository/iu.test(message);
}

/** Loads trusted config while distinguishing missing host support / non-git from real corruption. */
export async function loadTrustedConfigSafe(
  host: HostPort,
  input: { readonly repoPath: string; readonly baseRef: string | null },
): Promise<
  | { readonly kind: "ok"; readonly trusted: Awaited<ReturnType<HostPort["loadTrustedConfig"]>> }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error"; readonly error: unknown }
> {
  if (typeof host.loadTrustedConfig !== "function") {
    return { kind: "unavailable" };
  }
  try {
    const trusted = await host.loadTrustedConfig({
      repoPath: input.repoPath,
      baseRef: input.baseRef,
    });
    return { kind: "ok", trusted };
  } catch (error) {
    if (isNonGitRepositoryError(error)) {
      return { kind: "unavailable" };
    }
    return { kind: "error", error };
  }
}

export function digestFingerprint(hash: HashPort, fingerprint: ArtifactFingerprint): string {
  return hash.sha256Hex(canonicalJson(fingerprint)).toLowerCase();
}

export function digestCanonicalTreeContent(
  hash: HashPort,
  fingerprint: CanonicalTreeAnchorSource,
): string {
  return hash.sha256Hex(canonicalJson(extractCanonicalTreeAnchor(fingerprint))).toLowerCase();
}

export function makePrefixedId(prefix: string, hash: HashPort): string {
  const raw = hash.randomId(prefix);
  const pattern = new RegExp(`^${prefix}_[a-z0-9]{6,32}$`, "u");
  if (pattern.test(raw)) {
    return raw;
  }
  return `${prefix}_${hash.sha256Hex(raw).slice(0, 12)}`;
}
