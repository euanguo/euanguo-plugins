import type { AuditStatus, ResolvedSkillBundle } from "../domain/index.ts";

export const AUTHORITY_ACTION_KINDS = [
  "p0_waiver",
  "policy_relaxation",
  "global_policy_update",
  "delivery_signoff",
  "debt_waive",
  "breaker_reset",
] as const;
export type AuthorityActionKind = (typeof AUTHORITY_ACTION_KINDS)[number];

export type AuthorityActorKind =
  "verified_ui" | "verified_challenge" | "signed_artifact" | "policy_engine" | "untrusted_agent";

export interface AuthorityDecision {
  readonly granted: boolean;
  readonly actorKind: AuthorityActorKind;
  readonly actorId?: string;
  readonly challengeDigest?: string;
  readonly reason?: string;
}

/** Never grant based on `isatty(0)` or unsigned payloads; omit from agent/MCP schemas. */
export interface AuthorityPort {
  authorize(
    action: AuthorityActionKind,
    context: {
      readonly sessionId?: string;
      readonly repoPath?: string;
      readonly scopeDigest: string;
      readonly nonce: string;
      readonly trustedChannel: boolean;
      readonly proof?: unknown;
    },
  ): Promise<AuthorityDecision>;
}

export interface VerifierSpawnRequest {
  readonly sessionId: string;
  readonly roundId: string;
  readonly seatKey: string;
  readonly fence: number;
  readonly projectId?: string;
  readonly hostId: string;
  readonly environmentId?: string;
  readonly repoPath: string;
  readonly title: string;
  readonly parentActorId: string | null;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
  readonly prompt: string;
  readonly nonce: string;
}

export interface VerifierPort {
  /**
   * `true` only when seat tokens/nonces survive a process restart (persistent file or DB
   * backed). Defaults to `false`: in-memory nonce verifiers (e.g. host process maps) cannot
   * validate pre-restart seats, so Core fails such rounds closed during reconciliation.
   */
  readonly tokensSurviveRestart?: boolean;
  spawnSeat(req: VerifierSpawnRequest): Promise<{
    readonly actorId: string;
    readonly providerId: string;
    readonly model: string;
  }>;
  send(actorId: string, prompt: string): Promise<void>;
  get(actorId: string): Promise<{
    readonly actorId: string;
    readonly status: "running" | "idle" | "error" | "missing";
    readonly output: string | null;
  }>;
  stop(actorId: string): Promise<void>;
  /** Best-effort archival of a settled review seat's actor (never fails settlement). */
  archiveSeat?(actorId: string): Promise<void>;
  /** Best-effort release of any ephemeral host workspace/environment created for a review round's snapshot. */
  releaseReviewWorkspace?(req: {
    readonly sessionId: string;
    readonly roundId: string;
    readonly repoPath: string;
    readonly snapshotPath: string | null;
    readonly actorIds: readonly string[];
  }): Promise<void>;
}

/** Host-neutral settle event handed to a `NotificationPort` implementation. */
export interface BelayLifecycleNotification {
  readonly kind: "gate_settled" | "review_settled";
  readonly sessionId: string;
  readonly entityId: string;
  readonly status: string;
  readonly auditStatus: AuditStatus;
  readonly summary: string;
  readonly nextHint: string;
  readonly logPath: string | null;
  readonly formattedText: string;
}

/** Outcome of one `NotificationPort.notifyParent` attempt. */
export interface NotifyParentResult {
  readonly permanentFailure?: boolean;
}

/**
 * Delivers async settle wakeups to a parent agent/thread. Returning
 * `{ permanentFailure: true }` marks the event delivered-and-dropped (no retry); a thrown
 * error is treated as transient and releases the atomic claim for a later retry.
 */
export interface NotificationPort {
  notifyParent(event: BelayLifecycleNotification): Promise<NotifyParentResult | undefined>;
}

/** Pure `setTimeout`/`clearTimeout` abstraction (zero `node:*` imports in Core). */
export interface TimerPort {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface RecipeRegistryPort {
  list(req: {
    readonly projectId: string;
    readonly environmentId: string | null;
  }): Promise<
    readonly Pick<
      ResolvedSkillBundle,
      "name" | "rootDir" | "entryPath" | "frontmatter" | "source"
    >[]
  >;
}

export interface LineagePort {
  findAncestorSessionIds(actorId: string): Promise<readonly string[]>;
  listDescendantActorIds(actorId: string): Promise<readonly string[]>;
}

export interface ClockPort {
  nowMs(): number;
  nowIso(): string;
}

export interface HashPort {
  sha256Hex(value: string): string;
  randomId(prefix: string): string;
  randomTokenHex?(bytes?: number): string;
}

export interface LoggerPort {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}
