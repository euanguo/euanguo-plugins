import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import { waitFor } from "./wave-e1b-helpers.ts";
import {
  canonicalJson,
  createInitialCircuitBreakerState,
  DEFAULT_BELAY_CONFIG,
  extractCanonicalTreeAnchor,
  type ArtifactFingerprint,
  type ReviewFindingRecord,
} from "../belay-core/index.ts";
import { formatAciOutput } from "../belay-core/core/index.ts";
import type { SqlDatabaseLike, VerifierPort, VerifierSpawnRequest } from "../belay-core/ports/index.ts";
import {
  DEFAULT_BELAY_GLOBAL_POLICY,
  mergeBelayPoliciesMonotonic,
} from "../lib/bb-policy.ts";
import {
  BELAY_ACTION_NAMES,
  BELAY_ACTIONS,
  UI_ONLY_HIGH_AUTHORITY_ACTIONS,
  toBelayRpcMethodName,
} from "../lib/rpc-contracts.ts";
import {
  agentToolCaller,
  cliCaller,
  uiRpcCaller,
} from "../server/action-router.ts";
import {
  createBbSpillPort,
  type BelayBbHostPort,
} from "../server/bb-adapters.ts";
import { createBelayMentionProvider, formatMultiSkillMentionBlock } from "../server/mention-provider.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, "..");
const REPO_PATH = "/Users/example/acme-app";
const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const ZERO_HASH = "0".repeat(64);
const ALT_HASH = "a".repeat(64);

function makeFingerprint(overrides: Partial<ArtifactFingerprint> = {}): ArtifactFingerprint {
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

function canonicalTreeContentDigest(fingerprint: ArtifactFingerprint): string {
  return createHash("sha256")
    .update(canonicalJson(extractCanonicalTreeAnchor(fingerprint)))
    .digest("hex");
}

function createMemorySqliteAdapter(): { raw: DatabaseSync; db: SqlDatabaseLike } {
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

function createFakeHost(overrides: Partial<BelayBbHostPort> = {}): BelayBbHostPort {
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
    listSkills: async () => [
      {
        name: "sample-skill",
        rootDir: `${REPO_PATH}/skills/sample-skill`,
        entryPath: `${REPO_PATH}/skills/sample-skill/SKILL.md`,
        frontmatter: { name: "sample-skill", description: "Sample agentskills.io bundle" },
        source: "repo_agents",
      },
    ],
    resolveSkillBundles: async ({ names }) =>
      names.map((name) => ({
        name,
        rootDir: `${REPO_PATH}/skills/${name}`,
        entryPath: `${REPO_PATH}/skills/${name}/SKILL.md`,
        frontmatter: { name, description: `Description for ${name}` },
        body: `Body for ${name}. `.repeat(300),
        assets: [],
        contentSha256: ALT_HASH,
        source: "repo_agents" as const,
        auditFindings: [],
      })),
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
    readDiff: async () => ({ stat: "", patch: "", filesChanged: [], fileSummaries: [], truncated: false }),
    readTreeDiff: async () => ({ stat: "", patch: "", filesChanged: [], fileSummaries: [], truncated: false }),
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
    detectProjectGates: async () => ({
      gates: [{ tier: "fast", commands: ["npm test"], source: "package.json" }],
    }),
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

interface RegisteredTool {
  name: string;
  parameters: { shape?: Record<string, unknown> };
  execute(params: unknown, ctx: { threadId: string; projectId: string; signal: AbortSignal }): Promise<string>;
}

function createFakeBb(dataDir: string) {
  const tools = new Map<string, RegisteredTool>();
  const rpcMethods = new Map<string, (input: unknown, ctx: { experimental_caller?: unknown }) => Promise<unknown>>();
  const published: Array<{ channel: string; payload: unknown }> = [];
  const disposeHooks: Array<() => void> = [];
  const cliCommands: Array<{
    name: string;
    run(argv: string[], ctx: Record<string, unknown>): Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
  }> = [];
  let mentionProvider: ReturnType<typeof createBelayMentionProvider> | null = null;
  let configureFn: ((ctx: PluginAgentConfigurationContext) => unknown) | null = null;

  const bb = {
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    storage: {
      database: () => { throw new Error("should use injected db"); },
      migrate: () => {},
      experimental_directory: () => dataDir,
    },
    realtime: {
      publish: (channel: string, payload: unknown) => {
        published.push({ channel, payload });
      },
    },
    agents: {
      configure: (fn: (ctx: PluginAgentConfigurationContext) => unknown) => {
        configureFn = fn;
      },
      registerTool: (tool: RegisteredTool) => {
        tools.set(tool.name, tool);
      },
    },
    rpc: {
      register: (contract: Record<string, unknown>, handlers: Record<string, (i: unknown, c: { experimental_caller?: unknown }) => Promise<unknown>>) => {
        for (const key of Object.keys(contract)) {
          const handler = handlers[key];
          if (handler) rpcMethods.set(key, handler);
        }
      },
    },
    cli: {
      register: (cmd: (typeof cliCommands)[number]) => {
        cliCommands.push(cmd);
      },
    },
    ui: {
      registerMentionProvider: (provider: ReturnType<typeof createBelayMentionProvider>) => {
        mentionProvider = provider;
      },
    },
    events: { on: () => {} },
    onDispose: (fn: () => void) => {
      disposeHooks.push(fn);
    },
    sdk: {
      threads: {
        get: async () => ({ projectId: "proj_sample0001", environmentId: "env_sample0001", status: "idle", deletedAt: null }),
      },
      environments: {
        get: async () => ({ id: "env_sample0001", hostId: "host_local", path: REPO_PATH, baseBranch: "main", status: "ready" }),
        list: async () => [{ id: "env_sample0001", projectId: "proj_sample0001", hostId: "host_local", path: REPO_PATH, baseBranch: "main", status: "ready" }],
      },
      projects: {
        list: async () => [{ id: "proj_sample0001", name: "acme-app", sources: [{ hostId: "host_local", path: REPO_PATH, isDefault: true }] }],
        get: async () => ({ sources: [{ hostId: "host_local", path: REPO_PATH, isDefault: true }] }),
      },
      hosts: {
        list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }],
      },
    },
  } as unknown as BbPluginApi;

  return { bb, tools, rpcMethods, published, disposeHooks, cliCommands, getMention: () => mentionProvider, getConfigure: () => configureFn };
}

function makeAgentCfgCtx(threadId: string, pluginMetadata: Record<string, unknown> = {}): PluginAgentConfigurationContext {
  return {
    pluginMetadata: pluginMetadata as PluginAgentConfigurationContext["pluginMetadata"],
    thread: { id: threadId, title: "sample", parentThreadId: null, sourceThreadId: null },
    project: { id: "proj_sample0001", kind: "standard", name: "acme-app", gitRemoteUrl: null },
    environment: { id: "env_sample0001", name: "main", path: REPO_PATH, hostId: "host_local", baseBranch: "main" } as never,
    provider: { id: "pi", model: "auto" } as never,
  } as unknown as PluginAgentConfigurationContext;
}

describe("belay server runtime E2E", () => {
  it("runs full lifecycle with hashed seat tokens, tool scoping, replay rejection, and clean completion", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2e-"));
    try {
      const { raw, db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const spawned: VerifierSpawnRequest[] = [];
      let seatCounter = 0;
      const verifier: VerifierPort = {
        async spawnSeat(req) {
          spawned.push(req);
          seatCounter += 1;
          return { actorId: `thr_seat000${seatCounter}`, providerId: req.providerId, model: req.model };
        },
        send: async () => {},
        get: async (actorId) => ({ actorId, status: "running", output: null }),
        stop: async () => {},
      };

      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        defaultHostId: "host_local",
      });

      assert.equal(fake.rpcMethods.size, BELAY_ACTION_NAMES.length);
      assert.equal(fake.tools.size, 5);

      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "订单通知改造", repoPath: REPO_PATH, projectId: "proj_sample0001", threadId: "thr_parent001" },
        agentToolCaller({ threadId: "thr_parent001", projectId: "proj_sample0001" }),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      await runtime.executeAction(
        "scenario.add",
        {
          sessionId,
          scenarioId: "scn-smoke",
          title: "Smoke passes",
          expectedProducer: "e2e-smoke",
          requiredChecks: ["smoke-ok"],
        },
        agentToolCaller({}),
      );

      const acceptRes = (await runtime.executeAction(
        "accept.run",
        { sessionId, scenarioId: "scn-smoke" },
        agentToolCaller({}),
      )) as { verdict: string };
      assert.equal(acceptRes.verdict, "PASS");

      const gateRes = (await runtime.executeAction(
        "gate.run",
        { sessionId, tier: "fast", waitSec: 2 },
        agentToolCaller({}),
      )) as { ledger: { status: string } };
      assert.equal(gateRes.ledger.status, "passed");

      const reviewRes = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        uiRpcCaller(true),
      )) as { round: { roundId: string; status: string } };
      assert.equal(reviewRes.round.status, "running");
      assert.equal(spawned.length, 1);
      assert.equal(spawned[0]?.projectId, "proj_sample0001");
      const rawToken = spawned[0]?.nonce ?? "";
      assert.ok(rawToken.length > 0);

      // DB must persist ONLY 64-char SHA-256 nonce_hash — never plaintext token!
      const seatRow = raw
        .prepare(`SELECT nonce_hash, actor_id FROM belay_review_seats WHERE round_id = ?`)
        .get(reviewRes.round.roundId) as { nonce_hash: string; actor_id: string };
      assert.match(seatRow.nonce_hash, /^[a-f0-9]{64}$/u);
      assert.notEqual(seatRow.nonce_hash, rawToken);
      assert.equal(rawToken.includes(seatRow.nonce_hash), false);

      // Tool scoping via configureAgent
      const parentCfg = runtime.configureAgent(makeAgentCfgCtx("thr_parent001")) as { tools: string[]; skills: string[] };
      assert.deepEqual(parentCfg.tools, ["belay_session", "belay_verify", "belay_review", "belay_workspace"]);
      assert.deepEqual(parentCfg.skills, ["belay"]);

      const seatMeta = {
        managed: true,
        kind: "belay_review",
        sessionId,
        roundId: reviewRes.round.roundId,
        seatKey: "seat-a",
        fence: 1,
        spawnNonce: rawToken,
      };
      const seatCfg = runtime.configureAgent(makeAgentCfgCtx(seatRow.actor_id, seatMeta)) as { tools: string[]; skills: string[] };
      assert.deepEqual(seatCfg.tools, ["belay_submit_review"]);
      assert.deepEqual(seatCfg.skills, []);

      // Forged second thread reusing the same spawnNonce MUST get empty tools
      const forgedCfg = runtime.configureAgent(makeAgentCfgCtx("thr_forged999", seatMeta)) as { tools: string[]; skills: string[] };
      assert.deepEqual(forgedCfg.tools, []);
      assert.deepEqual(forgedCfg.skills, []);

      // Seat submits via belay_submit_review tool
      const submitTool = fake.tools.get("belay_submit_review");
      assert.ok(submitTool);
      const submitOut = await submitTool.execute(
        {
          roundId: reviewRes.round.roundId,
          seatKey: "seat-a",
          verdict: "pass",
          summary: "No defects found",
          findings: [],
          closures: [],
        },
        { threadId: seatRow.actor_id, projectId: "proj_sample0001", signal: new AbortController().signal },
      );
      assert.match(submitOut, /roundStatus: passed/u);

      // nonce_hash cleared after atomic consumption & replay fails
      const afterRow = raw
        .prepare(`SELECT nonce_hash, status FROM belay_review_seats WHERE round_id = ?`)
        .get(reviewRes.round.roundId) as { nonce_hash: string | null; status: string };
      assert.equal(afterRow.nonce_hash, null);
      assert.equal(afterRow.status, "submitted");

      const replayOut = await submitTool.execute(
        {
          roundId: reviewRes.round.roundId,
          seatKey: "seat-a",
          verdict: "pass",
          summary: "Replay attempt",
          findings: [],
          closures: [],
        },
        { threadId: seatRow.actor_id, projectId: "proj_sample0001", signal: new AbortController().signal },
      );
      assert.match(replayOut, /error: SEAT_NOT_RUNNING/u);

      // Settled seat gets empty tools on reconfigure
      const settledCfg = runtime.configureAgent(makeAgentCfgCtx(seatRow.actor_id, seatMeta)) as { tools: string[]; skills: string[] };
      assert.deepEqual(settledCfg.tools, []);

      // Completing a session requires the effective finish gate tier (default `milestone`).
      const milestoneRes = (await runtime.executeAction(
        "gate.run",
        { sessionId, tier: "milestone", waitSec: 2 },
        agentToolCaller({}),
      )) as { ledger: { status: string } };
      assert.equal(milestoneRes.ledger.status, "passed");

      // Session finishes cleanly
      const finished = (await runtime.executeAction(
        "session.finish",
        { sessionId, status: "completed" },
        agentToolCaller({}),
      )) as { session: { status: string } };
      assert.equal(finished.session.status, "completed");
      assert.ok(fake.published.length > 0);
      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("enforces Poka-Yoke security, monotonic policy merge, waiver auto-revocation, and breaker reset", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-sec-"));
    try {
      const { db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
      });

      // 1. Structurally absent from ALL agent tool schemas
      for (const tool of fake.tools.values()) {
        assert.equal(UI_ONLY_HIGH_AUTHORITY_ACTIONS.includes(tool.name as never), false);
        const shape = tool.parameters.shape ?? {};
        const actionEnum = shape["action"] as { options?: string[] } | undefined;
        if (actionEnum?.options) {
          for (const forbidden of ["waive", "review.waive", "debt.waive", "approve_signoff", "reset_breaker", "policy.update", "profile.upsert"]) {
            assert.equal(actionEnum.options.includes(forbidden), false, `${tool.name} exposed ${forbidden}`);
          }
        }
      }

      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Security Check", repoPath: REPO_PATH, projectId: "proj_sample0001" },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      // Seed a P1 finding and a debt and a tripped breaker
      const finding: ReviewFindingRecord = {
        findingKey: "sec:null-check",
        sessionId,
        roundId: "rvr_sample0001",
        defectClass: "null_deref",
        severity: "P1",
        status: "open",
        title: "Missing null check",
        detail: "Detail",
        file: "src/a.ts",
        line: 10,
        symbol: "fn",
        evidence: ["ev"],
        raisedBy: ["seat-a"],
        disputeCount: 0,
        disputeReason: null,
        closureProof: null,
        closedBy: null,
        updatedAt: 10,
      };
      runtime.stores.review.upsertFindings([finding], 10);
      const debt = await runtime.workspace.debtAdd({
        sessionId,
        repoPath: REPO_PATH,
        kind: "deferred_gate",
        scopeRef: "milestone",
        reason: "Waiting on CI environment setup",
      });
      runtime.stores.loop.putLoopState({
        sessionId,
        stateJson: JSON.stringify({
          ...createInitialCircuitBreakerState(10),
          status: "TRIPPED",
          tripReason: "NO_PROGRESS_LIMIT",
        }),
        updatedAt: 10,
      });

      // 2. All 5 high-authority actions rejected for agent, cli, and unverified rpc
      const payloads: Record<(typeof UI_ONLY_HIGH_AUTHORITY_ACTIONS)[number], unknown> = {
        "profile.upsert": {
          profile: {
            id: "review-sample",
            label: "Sample Reviewer",
            description: "Sample seat profile for UI-only authority checks.",
            seatKey: "seat-sample",
            providerId: "pi",
            model: "auto",
            reasoningLevel: "high",
            enabled: true,
          },
        },
        "review.waive": { sessionId, findingKey: "sec:null-check", reason: "Accepted risk by operator" },
        "debt.waive": { sessionId, debtId: debt.debtId, reason: "Accepted temporary debt" },
        "session.approve_signoff": { sessionId, note: "Verified locally" },
        "session.signoff": { sessionId, note: "Verified locally", reversibility: "two_way" },
        "loop.reset_breaker": { sessionId },
        "policy.update": { scope: "global", global: { ...DEFAULT_BELAY_GLOBAL_POLICY, requireSignoff: true } },
        "decision.supersede": {
          sessionId,
          supersedesId: "dec_sample0001",
          kind: "decision",
          outcome: "accepted",
          reversibility: "two_way",
          title: "Synthetic supersede",
          rationale: "Synthetic UI-only decision supersede payload",
        },
      };
      for (const action of UI_ONLY_HIGH_AUTHORITY_ACTIONS) {
        for (const caller of [agentToolCaller({}), cliCaller({}), uiRpcCaller(false)]) {
          await assert.rejects(
            () => runtime.executeAction(action, payloads[action], caller),
            (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
            `Expected AUTHORITY_REQUIRED for ${action} from ${caller.kind}`,
          );
        }
      }

      // 3. Succeed for verified UI RPC caller
      const waiveRes = (await runtime.executeAction("review.waive", payloads["review.waive"], uiRpcCaller(true))) as {
        waiver: { waivedSeverity: string };
      };
      assert.equal(waiveRes.waiver.waivedSeverity, "P1");
      assert.equal(runtime.metaStore.listWaivers(sessionId).length, 1);

      // Escalate P1 -> P0: waiver MUST auto-revoke!
      runtime.stores.review.upsertFindings([{ ...finding, severity: "P0", status: "open" }], 20);
      const detail = await runtime.buildSessionDetail(sessionId);
      assert.equal(detail.waivers.length, 0);
      assert.ok(detail.events.some((e) => e.eventType === "finding_waiver_revoked"));

      // Reset tripped breaker via verified UI
      const brkRes = (await runtime.executeAction("loop.reset_breaker", payloads["loop.reset_breaker"], uiRpcCaller(true))) as {
        breaker: { status: string };
      };
      assert.equal(brkRes.breaker.status, "CLOSED");

      // Monotonic policy merge: project cannot relax global floors
      await runtime.executeAction("policy.update", payloads["policy.update"], uiRpcCaller(true));
      const merged = mergeBelayPoliciesMonotonic(
        {
          ...DEFAULT_BELAY_GLOBAL_POLICY,
          protectedGlobs: [".belay/**", "secrets/**"],
          protectedBranches: ["main", "release/*"],
          requireSignoff: true,
          minBlockingSeverity: "P1",
          maxDeferredDebtPerBranch: 2,
        },
        {
          protectedGlobs: ["config/**"],
          protectedBranches: ["staging"],
          requireSignoff: false,
          minBlockingSeverity: "P2",
          maxDeferredDebtPerBranch: 99,
        },
      );
      assert.ok(merged.protectedGlobs.includes("secrets/**"));
      assert.ok(merged.protectedGlobs.includes("config/**"));
      assert.ok(merged.protectedBranches.includes("release/*"));
      assert.equal(merged.requireSignoff, true);
      // P2 is stricter than P1 (blocks P0+P1+P2), so project P2 tightens global P1.
      assert.equal(merged.minBlockingSeverity, "P2");
      assert.equal(merged.maxDeferredDebtPerBranch, 2);

      // Project P0 (looser) MUST NOT relax global P1.
      const relaxedAttempt = mergeBelayPoliciesMonotonic(
        { ...DEFAULT_BELAY_GLOBAL_POLICY, minBlockingSeverity: "P1" },
        { minBlockingSeverity: "P0" },
      );
      assert.equal(relaxedAttempt.minBlockingSeverity, "P1");

      // Signoff required blocks finish until UI approves
      await runtime.executeAction(
        "scenario.add",
        { sessionId, scenarioId: "scn-1", title: "ok", expectedProducer: "e2e-smoke", requiredChecks: ["smoke-ok"] },
        agentToolCaller({}),
      );
      await runtime.executeAction("accept.run", { sessionId, scenarioId: "scn-1" }, agentToolCaller({}));
      await runtime.executeAction("review.waive", { sessionId, findingKey: "sec:null-check", reason: "Re-waived at P0" }, uiRpcCaller(true));
      await runtime.executeAction("debt.waive", payloads["debt.waive"], uiRpcCaller(true));
      await runtime.executeAction("gate.run", { sessionId, tier: "milestone", waitSec: 2 }, agentToolCaller({}));
      await assert.rejects(
        () => runtime.executeAction("session.finish", { sessionId, status: "completed" }, agentToolCaller({})),
        (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
      );
      await runtime.executeAction("session.approve_signoff", payloads["session.approve_signoff"], uiRpcCaller(true));
      const done = (await runtime.executeAction("session.finish", { sessionId, status: "completed" }, agentToolCaller({}))) as {
        session: { status: string };
      };
      assert.equal(done.session.status, "completed");
      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("blocks completion on cross-session branch debt until verified UI debt.waive clears it", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-debt-"));
    try {
      const { db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
      });

      const s1 = (await runtime.executeAction("session.init", { title: "Session 1", repoPath: REPO_PATH }, agentToolCaller({}))) as {
        session: { sessionId: string };
      };
      const debt = await runtime.workspace.debtAdd({
        sessionId: s1.session.sessionId,
        repoPath: REPO_PATH,
        kind: "deferred_gate",
        scopeRef: "milestone",
        reason: "Deferring flaky integration suite",
      });

      const s2 = (await runtime.executeAction("session.init", { title: "Session 2", repoPath: REPO_PATH }, agentToolCaller({}))) as {
        session: { sessionId: string };
      };
      await runtime.executeAction(
        "scenario.add",
        { sessionId: s2.session.sessionId, scenarioId: "scn-2", title: "Pass", expectedProducer: "e2e-smoke", requiredChecks: ["smoke-ok"] },
        agentToolCaller({}),
      );
      await runtime.executeAction("accept.run", { sessionId: s2.session.sessionId, scenarioId: "scn-2" }, agentToolCaller({}));
      // A fresh passed finish-tier gate is required before the debt guard can be observed.
      await runtime.executeAction(
        "gate.run",
        { sessionId: s2.session.sessionId, tier: "milestone", waitSec: 2 },
        agentToolCaller({}),
      );

      // Open debt from s1 blocks s2 completion
      await assert.rejects(
        () => runtime.executeAction("session.finish", { sessionId: s2.session.sessionId, status: "completed" }, agentToolCaller({})),
        (err: { code?: string }) => err.code === "OPEN_BRANCH_DEBT",
      );

      // Direct untrusted authorityProof fails closed because trustedChannel=false
      await assert.rejects(
        () =>
          runtime.workspace.debtResolve({
            sessionId: s2.session.sessionId,
            debtId: debt.debtId,
            repoPath: REPO_PATH,
            authorityProof: { forged: true },
          }),
        (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
      );

      // Verified UI waive clears debt and unblocks completion
      await runtime.executeAction(
        "debt.waive",
        { sessionId: s2.session.sessionId, debtId: debt.debtId, reason: "Verified manually by operator" },
        uiRpcCaller(true),
      );
      const finished = (await runtime.executeAction(
        "session.finish",
        { sessionId: s2.session.sessionId, status: "completed" },
        agentToolCaller({}),
      )) as { session: { status: string } };
      assert.equal(finished.session.status, "completed");
      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("enforces ACI concise budgets, 0o600 spill handles, secret redaction, and spill pruning", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-aci-"));
    try {
      const { db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
      });

      const s = (await runtime.executeAction("session.init", { title: "ACI Budget Test", repoPath: REPO_PATH }, agentToolCaller({}))) as {
        session: { sessionId: string };
      };
      for (let i = 0; i < 40; i += 1) {
        await runtime.executeAction(
          "scenario.add",
          {
            sessionId: s.session.sessionId,
            scenarioId: `scn-${String(i).padStart(2, "0")}`,
            title: `Scenario ${i} verifying deterministic contract behavior ${"x".repeat(60)}`,
            expectedProducer: "e2e-smoke",
            requiredChecks: ["smoke-ok"],
          },
          agentToolCaller({}),
        );
      }

      const sessionTool = fake.tools.get("belay_session");
      const verifyTool = fake.tools.get("belay_verify");
      assert.ok(sessionTool && verifyTool);
      const ctx = { threadId: "thr_sample0001", projectId: "proj_sample0001", signal: new AbortController().signal };
      const statusOut = await sessionTool.execute({ action: "status", sessionId: s.session.sessionId }, ctx);
      assert.ok(statusOut.length <= 1500, `concise status exceeded 1500 chars: ${statusOut.length}`);

      const listConcise = await verifyTool.execute({ action: "scenario_list", sessionId: s.session.sessionId, format: "concise" }, ctx);
      assert.ok(listConcise.length <= 1500, `concise scenario_list exceeded 1500 chars: ${listConcise.length}`);

      const listDetailed = await verifyTool.execute({ action: "scenario_list", sessionId: s.session.sessionId, format: "detailed" }, ctx);
      assert.match(listDetailed, /spill:\s+/u);
      const spillMatch = /spill:\s+(.+)/u.exec(listDetailed);
      assert.ok(spillMatch?.[1]);
      const spillPath = spillMatch[1].trim();
      assert.ok(spillPath.startsWith(path.join(dataDir, "spills")));
      if (process.platform !== "win32") {
        assert.equal(statSync(spillPath).mode & 0o777, 0o600);
      }

      // Redacts secrets in spill header
      const spillPort = createBbSpillPort(dataDir);
      const redactedOut = await formatAciOutput({
        text: `header BELAY_SEAT_TOKEN=supersecretvalue123456 Bearer abcdefghijklmnop ${"z".repeat(4500)}`,
        format: "detailed",
        spillName: "secret-check",
        spillPort,
      });
      assert.equal(redactedOut.includes("supersecretvalue123456"), false);
      assert.match(redactedOut, /\[REDACTED\]/u);

      // Prunes to <= 40 spill files
      for (let i = 0; i < 45; i += 1) {
        const res = await spillPort.writeSpill(`prune-${i}`, `payload-${i}`);
        chmodSync(res.path, 0o600);
      }
      const remaining = readdirSync(path.join(dataDir, "spills"));
      assert.ok(remaining.length <= 40, `expected <= 40 spills, got ${remaining.length}`);

      // CLI commands return compact plain text
      const cli = fake.cliCommands.find((c) => c.name === "belay");
      assert.ok(cli);
      for (const sub of ["status", "audit", "scenarios", "debts", "skills"]) {
        const res = await cli.run([sub, "--session", s.session.sessionId, "--repo", REPO_PATH], { cwd: REPO_PATH });
        assert.equal(res.exitCode, 0, `bb belay ${sub} failed: ${res.stderr}`);
        assert.ok((res.stdout ?? "").length > 0 && (res.stdout ?? "").length <= 1550);
      }

      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps SKILL.md lean and splits multi-skill mention budgets fairly", async () => {
    const skillPath = path.join(PLUGIN_ROOT, "skills", "belay", "SKILL.md");
    const content = readFileSync(skillPath, "utf8");
    const lineCount = content.replace(/\n$/u, "").split("\n").length;
    const byteCount = Buffer.byteLength(content, "utf8");
    assert.ok(lineCount <= 55, `SKILL.md has ${lineCount} lines (limit 55)`);
    assert.ok(byteCount <= 3072, `SKILL.md has ${byteCount} bytes (limit 3072)`);
    assert.equal(/\/Users\/(?!example\/)[a-zA-Z0-9._-]+\//u.test(content), false);

    const bundles = ["alpha", "beta", "gamma"].map((name) => ({
      name,
      entryPath: `${REPO_PATH}/skills/${name}/SKILL.md`,
      frontmatter: { name, description: `Desc ${name}` },
      body: `${name}-line `.repeat(800),
    }));
    const block = formatMultiSkillMentionBlock(bundles, 1800);
    for (const b of bundles) {
      assert.ok(block.includes(`## Skill: ${b.name}`), `missing ${b.name}`);
      assert.ok(block.includes(`read_file: ${b.entryPath}`), `missing read_file handle for ${b.name}`);
    }

    const fake = createFakeBb(os.tmpdir());
    const provider = createBelayMentionProvider({
      bb: fake.bb,
      hosts: {
        forHost: () => createFakeHost(),
        resolveDefaultHostId: async () => "host_local",
        onSignal: () => () => undefined,
        onWorkerExit: () => () => undefined,
      },
    });
    const items = await provider.search({
      trigger: "@",
      query: "review",
      projectId: "proj_sample0001",
      threadId: null,
      experimental_signal: new AbortController().signal,
    });
    assert.ok(items.some((item) => item.id === "recipe:blind-review"));
    const resolved = await provider.resolve("recipe:blind-review");
    assert.match(resolved.context, /Belay Recipe: Blind Review/u);
  });

  it("closes Wave 4 P0/P1/P2 regressions end-to-end", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-w4-"));
    try {
      const { raw, db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const spawnCalls: Array<Record<string, unknown>> = [];
      let verifyCalls = 0;
      const otherRepo = "/Users/example/acme-other";
      (fake.bb as unknown as { sdk: Record<string, unknown> }).sdk = {
        threads: {
          get: async () => ({ projectId: "proj_a", environmentId: "env_a", status: "idle", deletedAt: null }),
          spawn: async (args: Record<string, unknown>) => {
            spawnCalls.push(args);
            return { id: `thr_seat_w4_${spawnCalls.length}` };
          },
          send: async () => {},
          output: async () => ({ output: null }),
          stop: async () => {},
        },
        environments: {
          get: async ({ environmentId }: { environmentId: string }) =>
            environmentId === "env_a"
              ? { id: "env_a", projectId: "proj_a", hostId: "host_local", path: REPO_PATH, baseBranch: "main", status: "ready" }
              : { id: "env_b", projectId: "proj_b", hostId: "host_local", path: otherRepo, baseBranch: "main", status: "ready" },
          list: async ({ projectId }: { projectId: string }) =>
            projectId === "proj_a"
              ? [{ id: "env_a", projectId: "proj_a", hostId: "host_local", path: REPO_PATH, baseBranch: "main", status: "ready" }]
              : projectId === "proj_b"
                ? [{ id: "env_b", projectId: "proj_b", hostId: "host_local", path: otherRepo, baseBranch: "main", status: "ready" }]
                : [],
        },
        projects: {
          list: async () => [
            { id: "proj_a", name: "acme-app", sources: [{ hostId: "host_local", path: REPO_PATH, isDefault: true }] },
            { id: "proj_b", name: "acme-other", sources: [{ hostId: "host_local", path: otherRepo, isDefault: true }] },
          ],
          get: async ({ projectId }: { projectId: string }) => ({
            sources: [{ hostId: "host_local", path: projectId === "proj_a" ? REPO_PATH : otherRepo, isDefault: true }],
          }),
        },
        hosts: {
          list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }],
        },
      };

      const host = createFakeHost({
        loadTrustedConfig: async () => ({ dirty: false, config: { ...DEFAULT_BELAY_CONFIG, gates: {} } }),
        evaluateAntiGoodhart: async () => ({
          baseRef: BASE_SHA,
          findings: [
            {
              ruleId: "language_parser_unavailable",
              severity: "P1",
              path: ".",
              evidence: "missing belay binary",
              suggestion: "install belay",
            },
          ],
          hasBlocking: true,
          degradedLanguages: ["ast-cli"],
        }),
        verifySignedReceipt: async (input) => {
          verifyCalls += 1;
          assert.equal("keysDir" in input, false);
          throw new Error("NO_KEYS");
        },
      });

      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
      });

      const sA = (await runtime.executeAction(
        "session.init",
        { title: "Proj A Session", repoPath: REPO_PATH, projectId: "proj_a", environmentId: "env_a", threadId: "thr_a" },
        agentToolCaller({ projectId: "proj_a", threadId: "thr_a" }),
      )) as { session: { sessionId: string } };
      const sB = (await runtime.executeAction(
        "session.init",
        { title: "Proj B Session", repoPath: otherRepo, projectId: "proj_b", environmentId: "env_b", threadId: "thr_b" },
        agentToolCaller({ projectId: "proj_b", threadId: "thr_b" }),
      )) as { session: { sessionId: string } };

      // P0-1: belay_verify and accept.verify reject caller-supplied keysDir
      const verifyTool = fake.tools.get("belay_verify");
      assert.ok(verifyTool);
      const badToolOut = await verifyTool.execute(
        { action: "accept_verify", scenarioId: "scn-1", receiptPath: "/tmp/fake.json", keysDir: "/tmp/evil-keys" },
        { threadId: "thr_a", projectId: "proj_a", signal: new AbortController().signal },
      );
      assert.match(badToolOut, /error:|Unrecognized key/iu);
      await assert.rejects(
        () =>
          runtime.executeAction(
            "accept.verify",
            { sessionId: sA.session.sessionId, scenarioId: "scn-1", receiptPath: "/tmp/fake.json", keysDir: "/tmp/evil-keys" },
            uiRpcCaller(true),
          ),
        (err: { code?: string }) => err.code === "INVALID_INPUT",
      );
      assert.equal(verifyCalls, 0);

      // P1-5: session.list includes originThreadId and projectId; P1-4 filters cross-project
      const listA = (await runtime.executeAction(
        "session.list",
        {},
        agentToolCaller({ projectId: "proj_a" }),
      )) as { sessions: Array<{ sessionId: string; originThreadId: string | null; projectId: string | null }> };
      assert.equal(listA.sessions.length, 1);
      assert.equal(listA.sessions[0]?.sessionId, sA.session.sessionId);
      assert.equal(listA.sessions[0]?.originThreadId, "thr_a");
      assert.equal(listA.sessions[0]?.projectId, "proj_a");

      // P1-4: proj_a agent cannot access proj_b session or repoPath
      await assert.rejects(
        () => runtime.executeAction("session.status", { sessionId: sB.session.sessionId }, agentToolCaller({ projectId: "proj_a" })),
        (err: { code?: string }) => err.code === "CROSS_PROJECT_FORBIDDEN",
      );
      await assert.rejects(
        () => runtime.executeAction("session.status", { repoPath: otherRepo }, agentToolCaller({ projectId: "proj_a" })),
        (err: { code?: string }) => err.code === "CROSS_PROJECT_FORBIDDEN",
      );

      // P1-2: agent cannot downgrade isolationMode to inplace or pass 1 weak arbitrary seat; timeouts clamp to policy
      await runtime.executeAction(
        "policy.update",
        {
          scope: "project",
          projectId: "proj_a",
          project: {
            softTimeoutMin: 5,
            hardTimeoutMin: 10,
            minBlockingSeverity: "P2",
            gates: { fast: ["npm run check"] },
          },
        },
        uiRpcCaller(true),
      );
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            { sessionId: sA.session.sessionId, isolationMode: "inplace" },
            agentToolCaller({ projectId: "proj_a", threadId: "thr_a" }),
          ),
        (err: { code?: string }) => err.code === "POLICY_VIOLATION",
      );
      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId: sA.session.sessionId,
              seats: [{ seatKey: "weak", providerId: "weak-prov", model: "tiny" }],
            },
            agentToolCaller({ projectId: "proj_a", threadId: "thr_a" }),
          ),
        (err: { code?: string }) => err.code === "POLICY_VIOLATION",
      );

      // P0-2 + P1-2: snapshot seat spawns unmanaged pointing at snapshotPath (NOT reuse env_a!), timeouts clamped
      const snapRound = (await runtime.executeAction(
        "review.start",
        {
          sessionId: sA.session.sessionId,
          isolationMode: "snapshot",
          softTimeoutMin: 120,
          hardTimeoutMin: 240,
        },
        agentToolCaller({ projectId: "proj_a", threadId: "thr_a" }),
      )) as { round: { roundId: string; snapshotPath: string; softTimeoutMin: number; hardTimeoutMin: number } };
      assert.equal(snapRound.round.softTimeoutMin, 5);
      assert.equal(snapRound.round.hardTimeoutMin, 10);
      assert.equal(spawnCalls.length, 2);
      for (const call of spawnCalls) {
        const env = call["environment"] as { type: string; hostId?: string; workspace?: { type: string; path: string } };
        assert.equal(env.type, "host");
        assert.equal(env.hostId, "host_local");
        assert.equal(env.workspace?.type, "unmanaged");
        assert.equal(env.workspace?.path, snapRound.round.snapshotPath);
      }

      // Cancel snapshot round, then verify P1-3: policy.gates fallback powers gate.run
      await runtime.executeAction("review.cancel", { sessionId: sA.session.sessionId, roundId: snapRound.round.roundId }, uiRpcCaller(true));
      const gateRes = (await runtime.executeAction("gate.run", { sessionId: sA.session.sessionId, tier: "fast", waitSec: 1 }, uiRpcCaller(true))) as {
        ledger: { commands: string[]; status: string };
      };
      assert.deepEqual(gateRes.ledger.commands, ["npm run check"]);
      assert.equal(gateRes.ledger.status, "passed");

      // P1-3: minBlockingSeverity = "P2" blocks session.finish("completed") and commit
      await runtime.executeAction(
        "scenario.add",
        { sessionId: sA.session.sessionId, scenarioId: "scn-p2", title: "Pass", expectedProducer: "e2e-smoke", requiredChecks: ["smoke-ok"] },
        uiRpcCaller(true),
      );
      await runtime.executeAction("accept.run", { sessionId: sA.session.sessionId, scenarioId: "scn-p2" }, uiRpcCaller(true));
      const p2Finding: ReviewFindingRecord = {
        findingKey: "qual:p2-issue",
        sessionId: sA.session.sessionId,
        roundId: snapRound.round.roundId,
        defectClass: "maintainability",
        severity: "P2",
        status: "open",
        title: "P2 issue",
        detail: "Detail",
        file: "src/a.ts",
        line: 1,
        symbol: "a",
        evidence: ["ev"],
        raisedBy: ["seat-primary"],
        disputeCount: 0,
        disputeReason: null,
        closureProof: null,
        closedBy: null,
        updatedAt: Date.now() + 10,
      };
      runtime.stores.review.upsertFindings([p2Finding], p2Finding.updatedAt);
      assert.equal((await runtime.buildSessionDetail(sA.session.sessionId)).audit.openBlockingFindings, 1);
      await assert.rejects(
        () => runtime.executeAction("session.finish", { sessionId: sA.session.sessionId, status: "completed" }, uiRpcCaller(true)),
        (err: { code?: string }) => err.code === "OPEN_BLOCKING_FINDINGS",
      );
      await assert.rejects(
        () => runtime.workspace.commit({ sessionId: sA.session.sessionId, repoPath: REPO_PATH, message: "feat: blocked by p2" }),
        (err: { code?: string }) => err.code === "OPEN_BLOCKING_FINDINGS",
      );

      // P1-6 + P2-5: waive P2 (bumps updated_at), re-raise at SAME severity P2 -> waiver auto-revokes!
      const beforeUpdate = runtime.stores.ledger.getSessionById(sA.session.sessionId)?.updatedAt ?? 0;
      await new Promise((r) => setTimeout(r, 10));
      await runtime.executeAction(
        "review.waive",
        { sessionId: sA.session.sessionId, findingKey: "qual:p2-issue", reason: "Temporarily waived P2" },
        uiRpcCaller(true),
      );
      const afterWaive = runtime.stores.ledger.getSessionById(sA.session.sessionId)?.updatedAt ?? 0;
      assert.ok(afterWaive >= beforeUpdate);
      assert.equal(runtime.metaStore.listWaivers(sA.session.sessionId).length, 1);
      const waiverTime = runtime.metaStore.listWaivers(sA.session.sessionId)[0]?.waivedAt ?? 0;
      runtime.stores.review.upsertFindings([{ ...p2Finding, status: "open", updatedAt: waiverTime + 50 }], waiverTime + 50);
      const detailAfterReopen = await runtime.buildSessionDetail(sA.session.sessionId);
      assert.equal(detailAfterReopen.waivers.length, 0);
      assert.equal(detailAfterReopen.audit.openBlockingFindings, 1);

      // P1-1: after waiving P2, commit fails closed with AST_ENGINE_UNAVAILABLE when belay CLI missing
      await runtime.executeAction(
        "review.waive",
        { sessionId: sA.session.sessionId, findingKey: "qual:p2-issue", reason: "Waived again after reopen" },
        uiRpcCaller(true),
      );
      await assert.rejects(
        () => runtime.workspace.commit({ sessionId: sA.session.sessionId, repoPath: REPO_PATH, message: "feat: blocked by missing ast" }),
        (err: { code?: string }) => err.code === "AST_ENGINE_UNAVAILABLE",
      );

      // Wave E1b: runtime CircuitBreaker may have tripped on repeated failed commit
      // observations; reset via verified UI before starting the final review round.
      if ((await runtime.buildSessionDetail(sA.session.sessionId)).breaker.status === "TRIPPED") {
        await runtime.executeAction("loop.reset_breaker", { sessionId: sA.session.sessionId }, uiRpcCaller(true));
      }

      // P2-7: restart reconciles running review round to failed with restart message
      const staleRound = (await runtime.executeAction(
        "review.start",
        { sessionId: sA.session.sessionId, isolationMode: "inplace" },
        uiRpcCaller(true),
      )) as { round: { roundId: string } };
      // Verify P0-2 inplace explicitly reused env_a when env.path === REPO_PATH
      const lastSpawnEnv = spawnCalls.at(-1)?.["environment"] as { type: string; environmentId?: string };
      assert.equal(lastSpawnEnv.type, "reuse");
      assert.equal(lastSpawnEnv.environmentId, "env_a");
      runtime.dispose();

      const runtime2 = createBelayServerRuntime({ bb: fake.bb, db, dataDir, host, defaultHostId: "host_local" });
      await waitFor(() => {
        const row = raw
          .prepare(`SELECT status FROM belay_review_rounds WHERE round_id = ?`)
          .get(staleRound.round.roundId) as { status: string } | undefined;
        return row?.status === "failed";
      }, "deferred startup reconcile");
      const rowAfterRestart = raw
        .prepare(`SELECT status, summary FROM belay_review_rounds WHERE round_id = ?`)
        .get(staleRound.round.roundId) as { status: string; summary: string };
      assert.equal(rowAfterRestart.status, "failed");
      assert.match(rowAfterRestart.summary, /Server restarted/u);
      runtime2.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("validates gate.run, gate.cancel, review.dispute, review.waive, and session.status against strict RPC output schemas", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-strict-out-"));
    try {
      const { db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const host = createFakeHost();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
      });
      const initRes = BELAY_ACTIONS["session.init"].output.parse(
        await runtime.executeAction(
          "session.init",
          { title: "Strict Output Test", repoPath: REPO_PATH, hostId: "host_local" },
          uiRpcCaller(true),
        ),
      );
      const sid = initRes.session.sessionId;
      const gateRunRes = BELAY_ACTIONS["gate.run"].output.parse(
        await runtime.executeAction(
          "gate.run",
          { sessionId: sid, tier: "fast", waitSec: 0 },
          uiRpcCaller(true),
        ),
      );
      BELAY_ACTIONS["gate.cancel"].output.parse(
        await runtime.executeAction(
          "gate.cancel",
          { sessionId: sid, ledgerId: gateRunRes.ledger.ledgerId },
          uiRpcCaller(true),
        ),
      );
      const finding: ReviewFindingRecord = {
        findingKey: "sec:strict-out",
        sessionId: sid,
        roundId: "rvr_strict001",
        defectClass: "auth_scope_escalation",
        severity: "P1",
        status: "open",
        title: "Strict finding projection",
        detail: "Ensures StoredReviewFinding extra columns never leak past strict RPC output schema.",
        file: "src/app.ts",
        line: 10,
        symbol: "handler",
        evidence: ["proof"],
        raisedBy: ["seat-primary"],
        disputeCount: 0,
        disputeReason: null,
        closureProof: null,
        closedBy: null,
        updatedAt: Date.now(),
      };
      runtime.stores.review.upsertFindings([finding], Date.now());
      BELAY_ACTIONS["review.dispute"].output.parse(
        await runtime.executeAction(
          "review.dispute",
          { sessionId: sid, findingKey: "sec:strict-out", reason: "Disputed with concrete test proof" },
          uiRpcCaller(true),
        ),
      );
      BELAY_ACTIONS["review.waive"].output.parse(
        await runtime.executeAction(
          "review.waive",
          { sessionId: sid, findingKey: "sec:strict-out", reason: "Waived cleanly from verified UI" },
          uiRpcCaller(true),
        ),
      );
      BELAY_ACTIONS["session.status"].output.parse(
        await runtime.executeAction("session.status", { sessionId: sid }, uiRpcCaller(true)),
      );
      BELAY_ACTIONS["session.list"].output.parse(
        await runtime.executeAction("session.list", { limit: 10 }, uiRpcCaller(true)),
      );
      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("enforces ExperimentalPluginRpcCaller object checks, maps refusals, and appends mutation audit events", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-rpc-refusal-"));
    try {
      const { db } = createMemorySqliteAdapter();
      const fake = createFakeBb(dataDir);
      const fp = makeFingerprint();
      const host = createFakeHost({
        verifySignedReceipt: async () => ({
          receipt: {
            scenarioId: "scn-signed",
            producer: "e2e-smoke",
            candidateSha: HEAD_SHA,
            treeFingerprintDigest: ALT_HASH,
            artifactDigest: ALT_HASH,
            controlPassed: true,
            checks: { "smoke-ok": true },
            durationMs: 15,
          },
          receiptDigest: ALT_HASH,
          candidateSha: HEAD_SHA,
          treeFingerprintDigest: ALT_HASH,
          treeContentDigest: ALT_HASH,
          expectedArtifactDigest: ALT_HASH,
          signatureValid: true,
          signatureReason: null,
        }),
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
      });
      const callRpc = (
        action: (typeof BELAY_ACTION_NAMES)[number],
        input: unknown,
        ctx: { experimental_caller?: unknown } = { experimental_caller: { kind: "client" } },
      ) => {
        const handler = fake.rpcMethods.get(toBelayRpcMethodName(action));
        assert.ok(handler, `missing RPC handler for ${action}`);
        return handler(input, ctx);
      };

      const initRes = (await callRpc("session.init", {
        title: "RPC Caller & Events",
        repoPath: REPO_PATH,
      })) as { session: { sessionId: string } };
      const sid = initRes.session.sessionId;

      // P3-4: scenario.add, accept.run, accept.verify, workspace.checkpoint, workspace.rollback append events
      await callRpc("scenario.add", {
        sessionId: sid,
        scenarioId: "scn-blocked",
        title: "Blocked scenario",
        expectedProducer: "e2e-smoke",
        requiredChecks: ["smoke-ok"],
      });
      await callRpc("scenario.add", {
        sessionId: sid,
        scenarioId: "scn-run",
        title: "Run scenario",
        expectedProducer: "e2e-smoke",
        requiredChecks: ["smoke-ok"],
      });
      await callRpc("scenario.add", {
        sessionId: sid,
        scenarioId: "scn-signed",
        title: "Signed scenario",
        expectedProducer: "e2e-smoke",
        requiredChecks: ["smoke-ok"],
      });
      await callRpc("accept.run", { sessionId: sid, scenarioId: "scn-run" });
      await callRpc("accept.verify", {
        sessionId: sid,
        scenarioId: "scn-signed",
        receiptPath: "/Users/example/receipt.json",
      });
      await callRpc("workspace.checkpoint", { sessionId: sid, label: "pre-qa" });
      await callRpc("workspace.rollback", { sessionId: sid, targetSha: HEAD_SHA });

      // P3-5: refusal code mapping via experimental_PluginRpcRefusal
      await assert.rejects(
        () => callRpc("session.status", { sessionId: "ses_missing0001" }),
        (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
      );
      await assert.rejects(
        () => callRpc("session.init", { repoPath: REPO_PATH }),
        (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
      );
      await assert.rejects(
        () => callRpc("session.finish", { sessionId: sid, status: "completed" }),
        (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "conflict",
      );
      await assert.rejects(
        () => callRpc("debt.waive", { sessionId: sid, debtId: "dbt_missing", reason: "Missing debt test" }),
        (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
      );
      await assert.rejects(
        () => callRpc("review.waive", { sessionId: sid, findingKey: "missing:key", reason: "Missing finding test" }),
        (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
      );

      // P0-1: seed finding, debt, and tripped breaker; verify plugin/missing callers denied, client object succeeds
      const finding: ReviewFindingRecord = {
        findingKey: "sec:rpc-caller",
        sessionId: sid,
        roundId: "rvr_rpc001",
        defectClass: "auth_scope_escalation",
        severity: "P1",
        status: "open",
        title: "Caller check finding",
        detail: "Detail",
        file: "src/app.ts",
        line: 1,
        symbol: "fn",
        evidence: ["ev"],
        raisedBy: ["seat-a"],
        disputeCount: 0,
        disputeReason: null,
        closureProof: null,
        closedBy: null,
        updatedAt: Date.now(),
      };
      runtime.stores.review.upsertFindings([finding], Date.now());
      const debt = await runtime.workspace.debtAdd({
        sessionId: sid,
        repoPath: REPO_PATH,
        kind: "deferred_gate",
        scopeRef: "milestone",
        reason: "Temporary CI outage",
      });
      runtime.stores.loop.putLoopState({
        sessionId: sid,
        stateJson: JSON.stringify({
          ...createInitialCircuitBreakerState(10),
          status: "TRIPPED",
          tripReason: "NO_PROGRESS_LIMIT",
        }),
        updatedAt: 10,
      });

      const seedDecision = (await runtime.executeAction(
        "decision.add",
        {
          sessionId: sid,
          decision: {
            kind: "decision",
            outcome: "accepted",
            reversibility: "two_way",
            title: "Synthetic seed decision",
            rationale: "Synthetic decision used to exercise UI-only supersede",
          },
        },
        agentToolCaller({}),
      )) as { decision: { decisionId: string } };

      const highPayloads: Record<(typeof UI_ONLY_HIGH_AUTHORITY_ACTIONS)[number], unknown> = {
        "profile.upsert": {
          profile: {
            id: "review-sample",
            label: "Sample Reviewer",
            description: "Sample seat profile for UI-only authority checks.",
            seatKey: "seat-sample",
            providerId: "pi",
            model: "auto",
            reasoningLevel: "high",
            enabled: true,
          },
        },
        "debt.waive": { sessionId: sid, debtId: debt.debtId, reason: "Verified live UI debt waiver" },
        "review.waive": { sessionId: sid, findingKey: "sec:rpc-caller", reason: "Verified UI finding waiver" },
        "session.approve_signoff": { sessionId: sid, note: "Verified locally" },
        "session.signoff": { sessionId: sid, note: "Verified locally", reversibility: "one_way" },
        "loop.reset_breaker": { sessionId: sid },
        "policy.update": { scope: "global", global: { ...DEFAULT_BELAY_GLOBAL_POLICY, requireSignoff: true } },
        "decision.supersede": {
          sessionId: sid,
          supersedesId: seedDecision.decision.decisionId,
          kind: "decision",
          outcome: "accepted",
          reversibility: "two_way",
          title: "Verified UI supersede",
          rationale: "Verified UI supersedes the seeded agent decision",
        },
      };

      for (const action of UI_ONLY_HIGH_AUTHORITY_ACTIONS) {
        for (const deniedCtx of [
          { experimental_caller: { kind: "plugin", pluginId: "other-plugin" } },
          {},
        ]) {
          await assert.rejects(
            () => callRpc(action, highPayloads[action], deniedCtx),
            (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "forbidden",
            `Expected forbidden refusal for ${action}`,
          );
        }
        await callRpc(action, highPayloads[action], { experimental_caller: { kind: "client" } });
      }

      const detail = (await callRpc("session.status", { sessionId: sid })) as {
        events: Array<{ eventType: string }>;
      };
      const eventTypes = new Set(detail.events.map((e) => e.eventType));
      for (const expected of [
        "scenario_added",
        "accept_run",
        "accept_verified",
        "workspace_checkpoint",
        "workspace_rollback",
        "debt_waived",
        "finding_waived",
        "session_signoff_approved",
        "breaker_reset",
      ]) {
        assert.ok(eventTypes.has(expected), `missing event ${expected}`);
      }

      // Unexpected HOST_ERROR must NOT be masked as experimental_PluginRpcRefusal
      assert.equal(fp.dirty, false);
      const crashRuntime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost({
          prepareCheckpoint: async () => {
            throw new Error("boom unexpected host crash");
          },
        }),
        defaultHostId: "host_local",
      });
      const crashHandler = fake.rpcMethods.get(toBelayRpcMethodName("workspace.checkpoint"));
      assert.ok(crashHandler);
      await assert.rejects(
        () => crashHandler({ sessionId: sid }, { experimental_caller: { kind: "client" } }),
        (err: unknown) => !(err instanceof experimental_PluginRpcRefusal) && err instanceof Error,
      );
      crashRuntime.dispose();
      runtime.dispose();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
