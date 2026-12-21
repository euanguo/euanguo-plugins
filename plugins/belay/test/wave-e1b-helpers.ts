import type { BbPluginApi, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ArtifactFingerprint, HostJobProgress } from "../belay-core/domain/index.ts";
import {
  canonicalJson,
  DEFAULT_BELAY_CONFIG,
  extractCanonicalTreeAnchor,
} from "../belay-core/domain/index.ts";
import type {
  ClockPort,
  SqlDatabaseLike,
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import type { BelayBbHostPort, BelayBbHostRouter } from "../server/bb-adapters.ts";
import type { ReviewWatchdogTimers } from "../server/runtime-review.ts";

export const REPO_PATH = "/Users/example/acme-app";
export const BASE_SHA = "1111111111111111111111111111111111111111";
export const HEAD_SHA = "2222222222222222222222222222222222222222";
export const ZERO_HASH = "0".repeat(64);
export const ALT_HASH = "a".repeat(64);

export function makeFingerprint(overrides: Partial<ArtifactFingerprint> = {}): ArtifactFingerprint {
  return {
    headSha: HEAD_SHA,
    treeSha: BASE_SHA,
    statusDigest: ZERO_HASH,
    untrackedDigest: ZERO_HASH,
    ignoredDigest: ZERO_HASH,
    gitMetaDigest: ZERO_HASH,
    dirty: false,
    ...overrides,
  };
}

export function canonicalTreeContentDigest(fingerprint: ArtifactFingerprint): string {
  return createHash("sha256")
    .update(canonicalJson(extractCanonicalTreeAnchor(fingerprint)))
    .digest("hex");
}

export function createMemorySqliteAdapter(): { raw: DatabaseSync; db: SqlDatabaseLike } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  const db: SqlDatabaseLike = {
    prepare(sql: string) {
      const stmt = raw.prepare(sql);
      return {
        get: (...params: unknown[]) => stmt.get(...(params as never[])),
        all: (...params: unknown[]) => stmt.all(...(params as never[])),
        run: (...params: unknown[]) => stmt.run(...(params as never[])),
      };
    },
    exec(sql: string) {
      raw.exec(sql);
    },
  };
  return { raw, db };
}

export interface FakeClock {
  readonly clock: ClockPort;
  setNow(value: number): void;
  advance(ms: number): void;
}

export function createFakeClock(initial = 1_000): FakeClock {
  let now = initial;
  return {
    clock: {
      nowMs: () => now,
      nowIso: () => new Date(now).toISOString(),
    },
    setNow: (value) => {
      now = value;
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

export interface FakeTimerEntry {
  readonly id: number;
  readonly callback: () => void;
  readonly ms: number;
}

export interface FakeTimers {
  readonly timers: ReviewWatchdogTimers;
  readonly active: Map<number, FakeTimerEntry>;
  readonly clearedIds: number[];
  fire(ms: number): void;
  pendingCount(): number;
}

export function createFakeTimers(): FakeTimers {
  let nextId = 1;
  const active = new Map<number, FakeTimerEntry>();
  const clearedIds: number[] = [];
  return {
    timers: {
      setTimeout(callback, ms) {
        const id = nextId;
        nextId += 1;
        active.set(id, { id, callback, ms });
        return id;
      },
      clearTimeout(handle) {
        const id = Number(handle);
        clearedIds.push(id);
        active.delete(id);
      },
    },
    active,
    clearedIds,
    fire(ms) {
      for (const [id, entry] of [...active.entries()]) {
        if (entry.ms !== ms) continue;
        active.delete(id);
        entry.callback();
      }
    },
    pendingCount: () => active.size,
  };
}

export function createFakeVerifier() {
  const spawns: VerifierSpawnRequest[] = [];
  const sends: Array<{ actorId: string; prompt: string }> = [];
  const stops: string[] = [];
  let seatCounter = 0;
  const verifier: VerifierPort = {
    async spawnSeat(req) {
      spawns.push(req);
      seatCounter += 1;
      return {
        actorId: `thr_seat${String(seatCounter).padStart(4, "0")}`,
        providerId: req.providerId,
        model: req.model,
      };
    },
    async send(actorId, prompt) {
      sends.push({ actorId, prompt });
    },
    async get(actorId) {
      return { actorId, status: "running", output: null };
    },
    async stop(actorId) {
      stops.push(actorId);
    },
  };
  return { verifier, spawns, sends, stops };
}

export function createFakeHost(overrides: Partial<BelayBbHostPort> = {}): BelayBbHostPort {
  const fp = makeFingerprint();
  return {
    captureFingerprint: async () => fp,
    verifyTreeInvariant: async (input) => {
      const actualTreeSha = fp.treeSha;
      const ok =
        actualTreeSha !== null &&
        actualTreeSha.toLowerCase() === input.expectedTreeSha.toLowerCase();
      return {
        ok,
        expectedTreeSha: input.expectedTreeSha,
        actualTreeSha,
        dirty: fp.dirty,
        untrackedCount: 0,
        actualTreeContentDigest: canonicalTreeContentDigest(fp),
        reasons: ok
          ? []
          : [`treeSha mismatch: expected ${input.expectedTreeSha}, got ${actualTreeSha ?? "none"}`],
      };
    },
    readCurrentBranch: async () => "main",
    loadTrustedConfig: async () => ({
      dirty: false,
      config: {
        ...DEFAULT_BELAY_CONFIG,
        gates: { fast: ["npm test"], milestone: ["npm run check"] },
        producers: { "e2e-smoke": { command: ["node", "scripts/smoke.mjs"] } },
      },
    }),
    evaluateAntiGoodhart: async () => ({
      baseRef: BASE_SHA,
      findings: [],
      hasBlocking: false,
      degradedLanguages: [],
    }),
    listSkills: async () => [],
    resolveSkillBundles: async () => [],
    auditSkillDirectory: async () => [],
    hostJobStart: async () => ({ jobId: "job_sample0001" }),
    hostJobStatus: async ({ jobId }) => ({
      jobId,
      ledgerId: "gtl_sample0001",
      status: "passed",
      progressPct: 100,
      exitCode: 0,
      outputTail: "ok",
      startedAt: 100,
      finishedAt: 200,
      timedOut: false,
      commandResults: [{ command: "npm test", exitCode: 0, durationMs: 100, timedOut: false }],
    }),
    hostJobCancel: async () => ({ cancelled: true }),
    createReviewSnapshot: async ({ roundId }) => ({
      snapshotPath: `/Users/example/.bb/snapshots/${roundId}`,
      headSha: HEAD_SHA,
      snapshotTreeSha: BASE_SHA,
      snapshotDigest: ALT_HASH,
      snapshotTreeContentDigest: canonicalTreeContentDigest(fp),
      skippedUntrackedCount: 0,
    }),
    cleanupReviewSnapshot: async () => ({ cleaned: true }),
    pruneReviewSnapshots: async () => ({ prunedCount: 0 }),
    createWorktree: async ({ label }) => ({
      worktreePath: `/Users/example/.bb/worktrees/${label}`,
      branch: `belay/${label}`,
      baseSha: HEAD_SHA,
      headSha: HEAD_SHA,
    }),
    mergeWorktree: async () => ({ merged: true, headSha: HEAD_SHA, conflicts: [] }),
    cleanupWorktree: async () => ({ cleaned: true, branchDeleted: true }),
    prepareCheckpoint: async () => ({
      checkpointId: "ckpt_sample0001",
      refName: "refs/belay/checkpoints/1",
      sha: HEAD_SHA,
      label: "pre-edit",
      createdAt: 100,
    }),
    rollbackToSha: async ({ targetSha }) => ({ headSha: targetSha }),
    localCommit: async ({ paths }) => ({
      sha: HEAD_SHA,
      parentSha: BASE_SHA,
      paths: paths ? [...paths] : ["src/index.ts"],
    }),
    readDiff: async () => ({
      stat: "",
      patch: "",
      filesChanged: [],
      fileSummaries: [],
      truncated: false,
    }),
    readTreeDiff: async () => ({
      stat: "",
      patch: "",
      filesChanged: [],
      fileSummaries: [],
      truncated: false,
    }),
    readBoundedTextFile: async (_input) => ({
      content: "",
      truncated: false,
      bytes: 0,
      totalBytes: 0,
      contentSha256: ZERO_HASH,
    }),
    inspectWorkspace: async (input) => ({
      path: REPO_PATH,
      exists: true,
      isGitRepo: true,
      repositoryRoot: REPO_PATH,
      commonDir: `${REPO_PATH}/.git`,
      branch: "main",
      headSha: HEAD_SHA,
      remoteUrl: "https://github.com/example-org/acme-app.git",
      dirtyPaths: [],
      hasUnmergedPaths: false,
      ...(input.diffBaseRef !== undefined
        ? {
            resolvedDiffBaseSha: /^[0-9a-f]{40}$/u.test(input.diffBaseRef)
              ? input.diffBaseRef
              : HEAD_SHA,
          }
        : {}),
    }),
    detectProjectGates: async () => ({ gates: [] }),
    runRegisteredProducer: async () => ({
      exitCode: 0,
      timedOut: false,
      durationMs: 42,
      report: { controlPassed: true, checks: { "smoke-ok": true } },
      artifactDigest: ALT_HASH,
      preFp: fp,
      postFp: fp,
      drifted: false,
    }),
    verifySignedReceipt: async () => {
      throw new Error("not used");
    },
    ...overrides,
  };
}

export interface RegisteredTool {
  name: string;
  parameters: { shape?: Record<string, unknown> };
  execute(
    params: unknown,
    ctx: { threadId: string; projectId: string; signal: AbortSignal },
  ): Promise<string>;
}

export interface FakeBb {
  readonly bb: BbPluginApi;
  readonly tools: Map<string, RegisteredTool>;
  readonly rpcMethods: Map<
    string,
    (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>
  >;
  readonly cliCommands: Array<{
    name: string;
    run(
      argv: string[],
      ctx: Record<string, unknown>,
    ): Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
  }>;
  readonly published: Array<{ channel: string; payload: unknown }>;
  readonly events: Map<string, Array<(event: unknown) => void>>;
  emit(name: string, event: unknown): void;
}

export function createFakeBb(dataDir: string): FakeBb {
  const tools = new Map<string, RegisteredTool>();
  const rpcMethods = new Map<
    string,
    (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>
  >();
  const published: Array<{ channel: string; payload: unknown }> = [];
  const cliCommands: FakeBb["cliCommands"] = [];
  const events = new Map<string, Array<(event: unknown) => void>>();
  const bb = {
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    storage: {
      database: () => {
        throw new Error("should use injected db");
      },
      migrate: () => {},
      experimental_directory: () => dataDir,
    },
    realtime: {
      publish: (channel: string, payload: unknown) => {
        published.push({ channel, payload });
      },
    },
    agents: {
      configure: (_fn: (ctx: PluginAgentConfigurationContext) => unknown) => {},
      registerTool: (tool: RegisteredTool) => {
        tools.set(tool.name, tool);
      },
    },
    rpc: {
      register: (
        contract: Record<string, unknown>,
        handlers: Record<
          string,
          (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>
        >,
      ) => {
        for (const key of Object.keys(contract)) {
          const handler = handlers[key];
          if (handler) rpcMethods.set(key, handler);
        }
      },
    },
    cli: {
      register: (command: FakeBb["cliCommands"][number]) => {
        cliCommands.push(command);
      },
    },
    ui: { registerMentionProvider: () => {} },
    events: {
      on: (name: string, handler: (event: unknown) => void) => {
        const list = events.get(name) ?? [];
        list.push(handler);
        events.set(name, list);
      },
    },
    onDispose: () => {},
  } as unknown as BbPluginApi;
  return {
    bb,
    tools,
    rpcMethods,
    cliCommands,
    published,
    events,
    emit(name, event) {
      for (const handler of events.get(name) ?? []) handler(event);
    },
  };
}

export interface SignalHostRouter {
  readonly router: BelayBbHostRouter;
  emitSignal(signal: "jobProgress", event: { hostId: string; payload: HostJobProgress }): void;
  emitWorkerExit(hostId: string): void;
}

export function createSignalHostRouter(host: BelayBbHostPort): SignalHostRouter {
  const signalHandlers = new Map<
    string,
    Array<(event: { hostId: string; payload: HostJobProgress }) => void | Promise<void>>
  >();
  const exitHandlers: Array<(event: { hostId: string }) => void | Promise<void>> = [];
  return {
    router: {
      forHost: () => host,
      resolveDefaultHostId: async () => "host_local",
      onSignal(signal, handler) {
        const list = signalHandlers.get(signal) ?? [];
        list.push(handler);
        signalHandlers.set(signal, list);
        return () => {
          const current = signalHandlers.get(signal) ?? [];
          signalHandlers.set(
            signal,
            current.filter((item) => item !== handler),
          );
        };
      },
      onWorkerExit(handler) {
        exitHandlers.push(handler);
        return () => {
          const index = exitHandlers.indexOf(handler);
          if (index >= 0) exitHandlers.splice(index, 1);
        };
      },
    },
    emitSignal(signal, event) {
      for (const handler of signalHandlers.get(signal) ?? []) void handler(event);
    },
    emitWorkerExit(hostId) {
      for (const handler of exitHandlers) void handler({ hostId });
    },
  };
}

export function waitFor(predicate: () => boolean, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - started > 2_000) {
        reject(new Error(`Timed out waiting for ${label}`));
        return;
      }
      setTimeout(tick, 1);
    };
    tick();
  });
}
