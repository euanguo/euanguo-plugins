import type { BbPluginApi, PluginAgentConfiguration, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { DEFAULT_CAPABILITY_PROFILES, DEFAULT_PROFILE_IDS } from "./lib/default-profiles.ts";
import {
  DEFAULT_GLOBAL_POLICY, GlobalPolicySchema, mergePoliciesMonotonic,
  ProjectPolicySchema, type EffectivePolicy, type GlobalPolicy, type ProjectPolicy,
} from "./lib/policy-schema.ts";
import { maybe } from "./server/action-errors.ts";
import type { ActionCallerContext, WorkflowActionRuntime } from "./server/action-router.ts";
import { createWorkflowActionExecutor } from "./server/agent-tools.ts";
import {
  createClockPort, createHashPort, createHostRouter, createLoggerPort,
  createReviewThreadPort, createSingleHostRouter, createSkillPort, createSpawnNonceRegistry,
  type SpawnNonceBinding, type SpawnNonceRegistry,
} from "./server/bb-adapters.ts";
import { readBbCatalog, type BbCatalogInput } from "./server/bb-catalog.ts";
import { registerWorkflowCli } from "./server/cli-register.ts";
import { createGateService, type GateService } from "./server/gate-service.ts";
import { createWorkflowMentionProvider } from "./server/mention-provider.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "./server/migrations.ts";
import { createPlaybookStore, type PlaybookStore } from "./server/playbook-store.ts";
import type {
  ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter,
  WorkflowSkillPort,
} from "./server/ports.ts";
import { createReviewService, type ReviewService } from "./server/review-service.ts";
import { createSessionService, type SessionService } from "./server/session-service.ts";
import { createSkillPackStore, type SkillPackStore } from "./server/skill-pack-store.ts";
import { createWorkflowSqliteStore, type SqlDatabaseLike, type WorkflowSqliteStore } from "./server/store-sqlite.ts";
import { createWorkspaceService, type WorkspaceService } from "./server/workspace-service.ts";

/** v2 Server entry: Routing Playbooks + 4+1 deterministic primitives. */

const PARENT_TOOLS = ["wh_session", "wh_gate", "wh_review", "wh_workspace"] as const;
const REVIEW_SEAT_TOOLS = ["wh_submit_review"] as const;
const MAX_TRACKED = 2_000;

export interface CreateWorkflowServerRuntimeOptions {
  readonly bb: BbPluginApi;
  readonly db?: SqlDatabaseLike;
  readonly dataDir?: string;
  readonly host?: WorkflowHostPort;
  readonly hosts?: WorkflowHostRouter;
  readonly threads?: ReviewThreadPort;
  readonly skills?: WorkflowSkillPort;
  readonly clock?: ClockPort;
  readonly hash?: HashPort;
  readonly logger?: LoggerPort;
  readonly startupReconcileDelayMs?: number;
  readonly softTimeoutMsFor?: (minutes: number) => number;
  readonly defaultHostId?: string;
  readonly registerSurfaces?: boolean;
}

export interface WorkflowServerRuntime extends WorkflowActionRuntime {
  readonly sessions: SessionService;
  readonly gates: GateService;
  readonly reviews: ReviewService;
  readonly workspace: WorkspaceService;
  readonly playbookStore: PlaybookStore;
  readonly skillPackStore: SkillPackStore;
  readonly spawnNonces: SpawnNonceRegistry;
  executeAction(actionName: string, input: unknown, caller: ActionCallerContext): Promise<unknown>;
  handleThreadIdle(input: { readonly threadId: string }): Promise<void>;
  handleThreadFailed(input: { readonly threadId: string; readonly error?: string }): Promise<void>;
  configureAgent(ctx: PluginAgentConfigurationContext): PluginAgentConfiguration;
  issueSpawnNonce(binding: SpawnNonceBinding, nonce?: string): string;
  dispose(): void;
}

function failureDetail(event: unknown): string | undefined {
  const record = (event ?? {}) as {
    readonly error?: unknown; readonly detail?: unknown;
    readonly errorInfo?: { readonly message?: unknown; readonly providerCode?: unknown; readonly category?: unknown };
  };
  const parts = [record.error, record.detail, record.errorInfo?.message, record.errorInfo?.providerCode, record.errorInfo?.category]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim());
  const unique = [...new Set(parts)];
  return unique.length === 0 ? undefined : unique.join(" · ").slice(0, 4000);
}

function seedDefaults(store: WorkflowSqliteStore): void {
  const existingGlobal = store.getConfigSync("policy:global");
  if (!GlobalPolicySchema.safeParse(existingGlobal).success) {
    const legacy = (typeof existingGlobal === "object" && existingGlobal !== null)
      ? (existingGlobal as Record<string, unknown>)
      : null;
    const rawGlobs = legacy?.["protectedGlobs"];
    const validGlobs = Array.isArray(rawGlobs)
      ? rawGlobs.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : null;
    const rawGates = (legacy?.["gates"] && typeof legacy["gates"] === "object")
      ? (legacy["gates"] as Record<string, unknown>)
      : null;
    const cleanGates: Record<string, string[]> = {};
    for (const tier of ["fast", "milestone", "holdout"] as const) {
      const list = rawGates?.[tier];
      if (!Array.isArray(list)) continue;
      const cmds = list.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (cmds.length > 0) cleanGates[tier] = cmds;
    }
    const migrated = GlobalPolicySchema.safeParse({
      ...DEFAULT_GLOBAL_POLICY,
      ...(validGlobs && validGlobs.length > 0 ? { protectedGlobs: validGlobs } : {}),
      ...(Object.keys(cleanGates).length > 0 ? { gates: cleanGates } : {}),
    });
    store.setConfigSync("policy:global", migrated.success ? migrated.data : DEFAULT_GLOBAL_POLICY);
  }
  for (const profile of DEFAULT_CAPABILITY_PROFILES) {
    if (store.getConfigSync(`profile:${profile.id}`) === null) store.setConfigSync(`profile:${profile.id}`, profile);
  }
  if (!Array.isArray(store.getConfigSync("broker.profile_ids"))) {
    store.setConfigSync("broker.profile_ids", [...DEFAULT_PROFILE_IDS]);
  }
}

export function createWorkflowServerRuntime(options: CreateWorkflowServerRuntimeOptions): WorkflowServerRuntime {
  const { bb } = options;
  const db = options.db ?? (bb.storage.database() as unknown as SqlDatabaseLike);
  bb.storage.migrate(db as never, [...WORKFLOW_HARNESS_MIGRATIONS]);
  const store = createWorkflowSqliteStore(db);
  const dataDir = options.dataDir ?? bb.storage.experimental_directory();

  const spawnNonces = createSpawnNonceRegistry();
  const hosts: WorkflowHostRouter = options.hosts ?? (options.host
    ? createSingleHostRouter(options.host, options.defaultHostId ?? "host_local")
    : createHostRouter(bb, options.defaultHostId === undefined ? {} : { defaultHostId: options.defaultHostId }));
  const threads = options.threads ?? createReviewThreadPort(bb, { spawnNonces });
  const skills = options.skills ?? createSkillPort(bb);
  const clock = options.clock ?? createClockPort();
  const hash = options.hash ?? createHashPort();
  const logger = options.logger ?? createLoggerPort(bb);
  const playbookStore = createPlaybookStore({ dataDir, hosts, nowMs: () => clock.nowMs() });
  const skillPackStore = createSkillPackStore({ dataDir, hosts, nowMs: () => clock.nowMs() });
  seedDefaults(store);

  const authorizedReviewSeats = new Map<string, SpawnNonceBinding>();

  function getGlobalPolicy(): GlobalPolicy {
    const parsed = GlobalPolicySchema.safeParse(store.getConfigSync("policy:global"));
    return parsed.success ? parsed.data : DEFAULT_GLOBAL_POLICY;
  }
  function getProjectPolicy(projectId: string): ProjectPolicy | null {
    const parsed = ProjectPolicySchema.safeParse(store.getConfigSync(`policy:project:${projectId}`));
    return parsed.success ? parsed.data : null;
  }
  function getEffectivePolicy(projectId?: string | null): EffectivePolicy {
    return mergePoliciesMonotonic(getGlobalPolicy(), projectId ? getProjectPolicy(projectId) : null);
  }
  function notify(sessionId?: string | null): void {
    try { bb.realtime?.publish("workflow-harness", { kind: "state_changed", sessionId: sessionId ?? null, at: clock.nowMs() }); } catch { /* ephemeral */ }
  }

  let cancelReviews: ((sessionId: string, reason: string) => Promise<readonly string[]>) | null = null;
  let cancelGates: ((sessionId: string, reason: string) => Promise<readonly string[]>) | null = null;
  const sessions = createSessionService({
    bb, store, hosts, playbookStore, skillPackStore, clock, hash, getEffectivePolicy, notify,
    cancelRunningReviews: (sessionId, reason) => cancelReviews ? cancelReviews(sessionId, reason) : Promise.resolve([]),
    cancelRunningGates: (sessionId, reason) => cancelGates ? cancelGates(sessionId, reason) : Promise.resolve([]),
  });
  const gates = createGateService({
    store, hosts, threads, sessions, clock, hash, logger, getEffectivePolicy, getDataDir: () => dataDir, notify,
  });
  cancelGates = async (sessionId, reason) => {
    const running = store.listGateLedgers(sessionId).filter((entry) => entry.status === "running");
    const cancelled: string[] = [];
    for (const ledger of running) {
      const ok = await gates.cancel({ sessionId, ledgerId: ledger.id, reason })
        .then((result) => result.cancelled, () => false);
      if (ok) cancelled.push(ledger.id);
    }
    return cancelled;
  };
  const unsubJobProgress = hosts.onSignal("jobProgress", (event) => {
    if (event.payload.phase !== "finished") return undefined;
    return gates.handleJobFinished(event.hostId, event.payload).catch((error: unknown) => {
      logger.warn("workflow-harness gate finished handler failed", { error: String(error) });
    });
  });
  const unsubWorkerExit = hosts.onWorkerExit(({ hostId }) => gates.reconcileHost(hostId).catch((error: unknown) => {
    logger.warn("workflow-harness worker exit reconcile failed", { hostId, error: String(error) });
  }));
  const reviews = createReviewService({
    store, hosts, threads, skills, spawnNonces, clock, hash, logger, sessions, skillPackStore, getEffectivePolicy, getDataDir: () => dataDir, notify,
    ...(options.softTimeoutMsFor ? { softTimeoutMsFor: options.softTimeoutMsFor } : {}),
  });
  cancelReviews = async (sessionId, reason) => {
    const running = store.listReviewRounds(sessionId).filter((r) => r.status === "running");
    const cancelled: string[] = [];
    for (const round of running) {
      const ok = await reviews.cancel({ sessionId, roundId: round.id, reason }).then(() => true, () => false);
      if (ok) cancelled.push(round.id);
    }
    return cancelled;
  };
  const workspace = createWorkspaceService({
    store, hosts, sessions, clock, hash, getEffectivePolicy, notify,
  });

  function configureAgent(ctx: PluginAgentConfigurationContext): PluginAgentConfiguration {
    if (store.findActiveSeatByThread(ctx.thread.id)) {
      return { tools: [...REVIEW_SEAT_TOOLS], skills: [] };
    }
    const meta = ctx.pluginMetadata ?? {};
    const metaManaged = meta["managed"] === true;
    const sessionId = typeof meta["sessionId"] === "string" ? meta["sessionId"] : null;
    const roundId = typeof meta["roundId"] === "string" ? meta["roundId"] : null;
    const seatKey = typeof meta["seatKey"] === "string" ? meta["seatKey"] : null;
    const fence = typeof meta["fence"] === "number" && Number.isInteger(meta["fence"]) ? meta["fence"] : null;
    const nonce = typeof meta["spawnNonce"] === "string" ? meta["spawnNonce"] : null;

    const prior = authorizedReviewSeats.get(ctx.thread.id);
    if (prior && sessionId === prior.sessionId && roundId === prior.roundId && seatKey === prior.seatKey && fence === prior.fence) {
      return { tools: [...REVIEW_SEAT_TOOLS], skills: [] };
    }
    if (metaManaged && sessionId && roundId && seatKey && fence !== null && nonce) {
      const binding: SpawnNonceBinding = { sessionId, roundId, seatKey, fence };
      if (spawnNonces.consume(nonce, binding) && store.getReviewRound(roundId)) {
        authorizedReviewSeats.set(ctx.thread.id, binding);
        while (authorizedReviewSeats.size > MAX_TRACKED) {
          const oldest = authorizedReviewSeats.keys().next().value;
          if (oldest === undefined) break;
          authorizedReviewSeats.delete(oldest);
        }
        return { tools: [...REVIEW_SEAT_TOOLS], skills: [] };
      }
    }
    if (metaManaged || store.findAnySeatByThread(ctx.thread.id)) {
      return { tools: [], skills: [] };
    }
    return { tools: [...PARENT_TOOLS], skills: ["workflow-harness"] };
  }

  const baseRuntime: WorkflowActionRuntime = {
    store, sessions, gates, reviews, workspace, playbookStore, skillPackStore, hosts,
    getGlobalPolicy, getProjectPolicy, getEffectivePolicy,
    readCatalog: (input: BbCatalogInput) => readBbCatalog(bb, { hosts }, input),
    getDataDir: () => dataDir,
    notify,
  };
  const executor = createWorkflowActionExecutor(baseRuntime);
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null;

  const runtime: WorkflowServerRuntime = {
    ...baseRuntime,
    spawnNonces,
    executeAction: executor.executeAction,
    handleThreadIdle: (input) => reviews.handleThreadIdle(input),
    handleThreadFailed: (input) => reviews.handleThreadFailed(input),
    configureAgent,
    issueSpawnNonce: (binding, nonce) => spawnNonces.issue(binding, nonce),
    dispose() {
      unsubJobProgress();
      unsubWorkerExit();
      gates.dispose();
      reviews.dispose();
      if (reconcileTimer !== null) { clearTimeout(reconcileTimer); reconcileTimer = null; }
    },
  };

  if (options.registerSurfaces !== false) {
    bb.agents.configure(configureAgent);
    executor.registerRpc(bb);
    executor.registerTools(bb);
    registerWorkflowCli(bb, runtime);
    const fail = (label: string) => (error: unknown) => logger.error(`workflow-harness ${label} handler failed`, { error: String(error) });
    bb.events.on("thread.idle", (event) => { void reviews.handleThreadIdle({ threadId: event.thread.id }).catch(fail("thread.idle")); });
    bb.events.on("thread.failed", (event) => {
      void reviews.handleThreadFailed({ threadId: event.thread.id, ...maybe(failureDetail(event), "error") }).catch(fail("thread.failed"));
    });
    bb.events.on("turn.failed", (event) => {
      void reviews.handleThreadFailed({ threadId: event.threadId, ...maybe(failureDetail(event), "error") }).catch(fail("turn.failed"));
    });
    if (typeof bb.ui?.registerMentionProvider === "function") {
      bb.ui.registerMentionProvider(createWorkflowMentionProvider({
        bb, playbookStore, skillPackStore, skills,
        getEffectivePolicy: (projectId) => getEffectivePolicy(projectId),
      }));
    }
    bb.onDispose(() => runtime.dispose());
  }

  const reconcileDelay = options.startupReconcileDelayMs ?? 3_000;
  if (reconcileDelay > 0) {
    reconcileTimer = setTimeout(() => {
      void (async () => {
        await gates.reconcileRunning();
        for (const round of store.listRunningReviewRounds()) {
          for (const seat of round.seats) {
            if (seat.status === "running" && seat.threadId) {
              const snap = await threads.get(seat.threadId).catch(() => ({ status: "missing" as const }));
              if (snap.status === "missing" || snap.status === "error") {
                await reviews.handleThreadFailed({ threadId: seat.threadId, error: `seat ${snap.status} after restart` });
              } else if (snap.status === "idle") {
                await reviews.handleThreadIdle({ threadId: seat.threadId });
              }
            }
          }
          if (store.getReviewRound(round.id)?.status === "running") {
            reviews.rearmTimer(round.id);
          }
        }
        notify();
      })().catch((error: unknown) => logger.error("workflow-harness startup reconcile failed", { error: String(error) }));
    }, reconcileDelay);
    (reconcileTimer as { unref?: () => void }).unref?.();
  }

  return runtime;
}

export default function register(bb: BbPluginApi): void {
  createWorkflowServerRuntime({ bb });
  bb.log.info("Workflow Harness v2 loaded: Routing Playbooks + 4+1 deterministic primitives");
}
