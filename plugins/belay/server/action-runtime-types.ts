import {
  BelayServiceError,
  type BelayStores,
  type DecisionService,
  type GateService,
  type ReviewService,
  type SessionService,
  type WorkspaceService,
} from "../belay-core/core/index.ts";
import type { AuthorityPort, ClockPort, HashPort, SpillPort } from "../belay-core/ports/index.ts";
import type { BelaySessionDetail } from "../lib/bb-domain.ts";
import type {
  BelayGlobalPolicy,
  BelayProjectPolicy,
  EffectiveBelayPolicy,
  SeatProfile,
} from "../lib/bb-policy.ts";
import type { BelayBbHostRouter, SpawnNonceRegistry } from "./bb-adapters.ts";
import type { BelayCatalogInput } from "./bb-catalog.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";

/** Shared action runtime contracts and tiny lookup helpers (keeps router acyclic). */
export interface BelayActionCaller {
  readonly kind: "ui_rpc" | "agent_tool" | "cli" | "internal";
  readonly verifiedUiClient: boolean;
  readonly threadId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
}

export interface BelayActionRuntime {
  readonly stores: BelayStores;
  readonly metaStore: BbMetaStore;
  readonly sessions: SessionService;
  readonly decisions: DecisionService;
  readonly gates: GateService;
  readonly reviews: ReviewService;
  readonly workspace: WorkspaceService;
  readonly hosts: BelayBbHostRouter;
  readonly authority: AuthorityPort;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly spillPort: SpillPort;
  readonly spawnNonces: SpawnNonceRegistry;
  readonly getGlobalPolicy: () => BelayGlobalPolicy;
  readonly getProjectPolicy: (projectId: string) => BelayProjectPolicy | null;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectiveBelayPolicy;
  readonly listProfiles: () => SeatProfile[];
  readonly upsertProfile: (profile: SeatProfile) => SeatProfile;
  readonly readCatalog: (input: BelayCatalogInput) => Promise<unknown>;
  readonly isRepoInProject: (projectId: string, repoPath: string) => Promise<boolean>;
  readonly buildSessionDetail: (
    sessionId?: string,
    repoPath?: string,
    options?: { readonly skipLiveProbe?: boolean },
  ) => Promise<BelaySessionDetail>;
  readonly revokeEscalatedWaivers: (sessionId: string) => string[];
  readonly assertBreakerAllowsMutation: (sessionId: string) => void;
  readonly recordCircuitBreakerObservation: (input: {
    readonly sessionId: string;
    readonly errorSignature?: string | null | undefined;
  }) => Promise<void>;
  readonly notify: (sessionId?: string | null) => void;
}

export function strArg(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

export function requireTargetSession(runtime: BelayActionRuntime, input: Record<string, unknown>) {
  const sessionId = strArg(input, "sessionId");
  const repoPath = strArg(input, "repoPath");
  const session = sessionId
    ? runtime.stores.ledger.getSessionById(sessionId)
    : runtime.stores.ledger.getLatestSession(repoPath);
  if (!session) {
    throw new BelayServiceError(
      "NO_SESSION",
      sessionId ? `Session "${sessionId}" not found.` : "No active Belay session found.",
    );
  }
  return session;
}

export async function resolveActionHost(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
  fallbackHostId?: string | null,
) {
  const preferred = strArg(input, "hostId") ?? fallbackHostId ?? null;
  const hostId = await runtime.hosts.resolveDefaultHostId(preferred);
  return { hostId, host: runtime.hosts.forHost(hostId) };
}
