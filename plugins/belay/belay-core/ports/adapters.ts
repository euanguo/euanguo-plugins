import type { ResolvedSkillBundle } from "../domain/index.ts";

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
