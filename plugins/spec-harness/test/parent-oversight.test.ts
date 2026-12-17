import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildSimulatedFlow } from "../lib/pipeline-simulator.ts";
import {
  DEFAULT_GLOBAL_SETTINGS,
  EFFICIENCY_PRESETS,
  type FindingRecord,
  type RunRecord,
} from "../lib/schemas.ts";
import { SPEC_HARNESS_MIGRATIONS, createSpecHarnessStore } from "../server/db.ts";
import { executeOperatorAction } from "../server/operator-actions.ts";
import {
  buildCompactArchitecturalDigestLines,
  hasWaveRiskSignal,
} from "../server/parent-oversight.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

function createOversightTestEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls = {
    spawns: [] as Array<Record<string, unknown>>,
    sends: [] as Array<Record<string, unknown>>,
    hostCalls: [] as Array<{ readonly method: string; readonly input: Record<string, unknown> }>,
    scanViolations: [] as Array<Record<string, unknown>>,
    mockThreads: {
      thr_parent_chief: {
        status: "idle",
        updatedAt: Date.now(),
        projectId: "proj_acme",
        deletedAt: null as number | null,
        archivedAt: null as number | null,
      },
    } as Record<
      string,
      {
        status: string;
        updatedAt: number;
        projectId?: string;
        deletedAt?: number | null;
        archivedAt?: number | null;
      }
    >,
  };

  let spawnCounter = 0;
  const mockBb = {
    realtime: { publish() {} },
    hosts: {
      experimental_client() {
        return {
          experimental_onSignal() {
            return () => {};
          },
          async call(method: string, input: Record<string, unknown> = {}) {
            calls.hostCalls.push({ method, input });
            if (method === "captureTreeFingerprint") {
              return {
                isGit: true,
                branch: "main",
                headSha: "base_sha_100",
                dirtyCount: 0,
                statusHash: "fp_clean_v1",
                diffHash: "fp_clean_v1",
                combinedHash: "fp_clean_v1",
              };
            }
            if (method === "createCheckpoint") {
              return {
                ok: true,
                headSha: "base_sha_100",
                stashTreeSha: null,
                branchName: "main",
                untrackedFiles: [],
                untrackedHashes: {},
                error: null,
              };
            }
            if (method === "readDiff") {
              return {
                baseSha: "base_sha_100",
                headSha: "head_sha_200",
                stat: "src/service.ts | 14 ++++++++++++++",
                statusShort: " M src/service.ts",
                changedFiles: ["src/service.ts"],
                deletedFiles: [],
                untrackedFiles: [],
                addedLines: 14,
                deletedLines: 0,
                baseRefInvalid: false,
                lineMetricsIncomplete: false,
                unifiedDiff: "+export function runCleanly() { return true; }",
                truncated: false,
              };
            }
            if (method === "runGates") {
              return {
                kind: input.kind ?? "fast",
                passed: true,
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results: [],
                ranAt: Date.now(),
              };
            }
            if (method === "scanAntiGoodhart") {
              return {
                passed: !calls.scanViolations.some((v) => v.severity === "error"),
                scannedFiles: 1,
                violations: [...calls.scanViolations],
                ranAt: Date.now(),
              };
            }
            if (method === "validateOpenSpec" || method === "archiveOpenSpec") {
              return { passed: true, output: "ok" };
            }
            if (method === "checkCommitReady") {
              return { ok: true, error: null };
            }
            if (method === "localCommit") {
              return { ok: true, commitSha: "commit_final_999", squashed: false, error: null };
            }
            if (method === "listOpenSpecChanges") {
              return {
                openspecRoot: "/work/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
                changes: [],
              };
            }
            return { ok: true };
          },
        };
      },
    },
    sdk: {
      hosts: {
        async list() {
          return [{ id: "host_local", lifecycle: { phase: "active" } }];
        },
      },
      providers: {
        async list() {
          return [
            {
              id: "worker-prov",
              displayName: "Worker Provider",
              available: true,
              capabilities: { permissionModes: ["full", "auto"] },
            },
            {
              id: "review-prov",
              displayName: "Review Provider",
              available: true,
              capabilities: { permissionModes: ["full", "auto"] },
            },
          ];
        },
        async models(args?: { providerId?: string }) {
          if (args?.providerId === "worker-prov") {
            return {
              models: [{ model: "deepseek-v4", displayName: "DeepSeek V4" }],
              modelLoadError: null,
            };
          }
          if (args?.providerId === "review-prov") {
            return {
              models: [{ model: "gemini-4-hydrogen", displayName: "Gemini 4" }],
              modelLoadError: null,
            };
          }
          return { models: [], modelLoadError: null };
        },
      },
      threads: {
        async spawn(payload: Record<string, unknown>) {
          spawnCounter += 1;
          const id = `thr_child_${spawnCounter}`;
          calls.spawns.push(payload);
          calls.mockThreads[id] = {
            status: "idle",
            updatedAt: Date.now(),
            projectId: "proj_acme",
            deletedAt: null,
            archivedAt: null,
          };
          return { id };
        },
        async send(payload: Record<string, unknown>) {
          calls.sends.push(payload);
          return { ok: true };
        },
        async get(params: { threadId: string }) {
          const t = calls.mockThreads[params.threadId];
          if (!t) throw new Error(`thread not found: ${params.threadId}`);
          return {
            id: params.threadId,
            status: t.status,
            updatedAt: t.updatedAt,
            projectId: t.projectId ?? "proj_acme",
            deletedAt: t.deletedAt ?? null,
            archivedAt: t.archivedAt ?? null,
          };
        },
        async getPluginMetadata() {
          return null;
        },
        async experimental_listAncestors(args: { threadIds: string[] }) {
          return {
            threads: args.threadIds.map((tid) => ({ threadId: tid, ancestorIds: [] })),
          };
        },
        async stop() {
          return { ok: true };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 1200 } };
        },
      },
      skills: {
        async list() {
          return { skills: [] };
        },
      },
    },
  } as unknown as BbPluginApi;

  store.saveSettings({
    ...DEFAULT_GLOBAL_SETTINGS,
    bindOriginParentThread: true,
    parentMilestoneNotifications: "milestones",
    failover: {
      ...DEFAULT_GLOBAL_SETTINGS.failover,
      parallelReviewers: 1,
    },
    cascades: {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker: [{ id: "c_w", providerId: "worker-prov", model: "deepseek-v4", enabled: true }],
      remediation: [{ id: "c_rem", providerId: "worker-prov", model: "deepseek-v4", enabled: true }],
      diff_review: [
        { id: "c_rev", providerId: "review-prov", model: "gemini-4-hydrogen", enabled: true },
      ],
    },
  });

  store.upsertProject({
    projectKey: "proj_acme_key",
    displayName: "acme-app",
    bbProjectId: "proj_acme",
    identitySource: "explicit-directory",
    normalizedRemote: "github.com/example/acme-app",
    commonDir: "/work/acme-app/.git",
    workspacePath: "/work/acme-app",
    hostId: "host_local",
    defaultTrack: "standard",
    openspecRoot: "/work/specs/acme-app/openspec",
    fastGates: [],
    milestoneGates: [],
    antiGoodhartOverride: null,
    cascadeOverrides: {},
    stageSkillsOverrides: {},
    updatedAt: Date.now(),
  });

  const runtime = createSpecHarnessRuntime({
    bb: mockBb,
    store,
    parentNoticeRetryDelayMs: 5,
  });
  return { db, store, runtime, bb: mockBb, calls };
}

function seedStandardRun(
  store: ReturnType<typeof createSpecHarnessStore>,
  id: string,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  const now = Date.now();
  const run: RunRecord = {
    id,
    projectKey: "proj_acme_key",
    projectName: "acme-app",
    bbProjectId: "proj_acme",
    environmentId: "env_primary",
    environmentPath: "/work/acme-app",
    hostId: "host_local",
    openspecRoot: "/work/specs/acme-app/openspec",
    specLocation: "external_managed",
    changeId: "oversight-demo",
    title: "Parent Oversight Demo",
    track: "standard",
    stage: "waves",
    status: "running",
    baseSha: "base_sha_100",
    currentWaveIndex: 0,
    activeThreadId: null,
    originThreadId: "thr_parent_chief",
    lastParentNoticeKey: null,
    activeModelStage: null,
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    lastWorkerProviderId: null,
    lastWorkerModel: null,
    reviewPreFingerprint: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 0,
    attemptedCandidateIds: [],
    compactedThreadIds: [],
    autoApprovePlan: true,
    planStatus: "approved",
    planSummary: "demo",
    maxWaveConcurrency: 2,
    effectiveConcurrency: 2,
    preflight: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: null,
    startedAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
  store.insertRun(run);
  return run;
}

function makeOversightWave(
  runId: string,
  id: string,
  overrides: Partial<import("../lib/schemas.ts").WaveRecord> = {},
): import("../lib/schemas.ts").WaveRecord {
  const now = Date.now();
  return {
    id,
    runId,
    seq: 1,
    waveKey: "w1",
    title: "Oversight wave",
    dependsOn: [],
    executionMode: "serial",
    maxConcurrency: 1,
    taskItems: ["Implement"],
    allowedScope: ["src/service.ts"],
    exemplars: [],
    negativeCases: [],
    verifyCommands: [],
    status: "pending",
    threadId: null,
    checkpointId: null,
    worktreePath: null,
    branchName: null,
    baseSha: null,
    mergedSha: null,
    mergeStatus: "none",
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    attemptedCandidateIds: [],
    lastActivityAt: null,
    lastSideEffectHash: null,
    stalledAt: null,
    fastGate: null,
    diffGuard: null,
    summary: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function extractAgentInstruction(entry: Record<string, unknown> | undefined): string {
  const input = entry?.input;
  if (Array.isArray(input)) {
    const agentOnly = input.find(
      (part) => (part as Record<string, unknown> | undefined)?.visibility === "agent-only",
    ) as Record<string, unknown> | undefined;
    if (agentOnly) return String(agentOnly.text ?? "");
    return input.map((p) => String((p as Record<string, unknown>)?.text ?? "")).join("\n");
  }
  return String(entry?.message ?? "");
}

function makeP2Finding(
  runId: string,
  id: string,
  overrides: Partial<FindingRecord> = {},
): FindingRecord {
  const now = Date.now();
  return {
    id,
    runId,
    chainKey: `code:src/a.ts:${id}`,
    severity: "P2",
    maxSeverity: "P2",
    dimension: "code",
    file: "src/a.ts",
    line: 10,
    title: `Minor cleanup ${id}`,
    detail: `Detail for ${id}`,
    fix: "",
    status: "open",
    closureProof: null,
    reviewRound: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Parent Thread Lightweight Architectural Oversight & Delivery Sign-Off", () => {
  it("enforces checkpoint milestone review, injects parent focus into Blind Review, pauses for final delivery sign-off, routes parent remediation, and enforces Zero-Trust", async () => {
    const env = createOversightTestEnv();
    try {
      const run = seedStandardRun(env.store, "run_oversight_full", {
        optionsOverride: {
          efficiency: {
            parentMilestoneReviewMode: "checkpoint",
            parentDeliverySignOff: "non_lite",
          },
        },
      });
      const now = Date.now();
      env.store.replaceRunWaves(run.id, [
        {
          id: "w_ov_1",
          runId: run.id,
          seq: 1,
          waveKey: "w1",
          title: "Implement core service",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Implement service"],
          allowedScope: ["src/service.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
          status: "pending",
          threadId: null,
          checkpointId: null,
          worktreePath: null,
          branchName: null,
          baseSha: null,
          mergedSha: null,
          mergeStatus: "none",
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          attemptedCandidateIds: [],
          lastActivityAt: null,
          lastSideEffectHash: null,
          stalledAt: null,
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const dispatched = await env.runtime.advanceRun(run.id, true);
      const workerThread = dispatched.run.activeThreadId;
      assert.ok(workerThread);

      // 1. Worker submits -> gates pass -> pauses at awaiting_milestone_review BEFORE Blind Review!
      const afterWave = await env.runtime.submitWave({
        runId: run.id,
        callerThreadId: workerThread,
        summary: "Implemented service cleanly",
      });
      await env.runtime.flushParentNotifications();

      assert.equal(afterWave.run.stage, "review");
      assert.equal(afterWave.run.status, "waiting_approval");
      assert.equal(afterWave.run.parentOversightStatus, "awaiting_milestone_review");
      assert.equal(afterWave.reviewVotes.length, 0, "Blind review must not start before milestone approval");

      const milestoneNotice = env.calls.sends.find(
        (s) =>
          s.threadId === "thr_parent_chief" &&
          JSON.stringify(s.input).includes("主线程里程碑架构复核待放行"),
      );
      assert.ok(milestoneNotice, "Origin parent thread must receive compact milestone digest");
      const milestoneInstruction = extractAgentInstruction(milestoneNotice);
      assert.ok(milestoneInstruction.length <= 650, `milestone directive too long: ${milestoneInstruction.length}`);
      assert.match(milestoneInstruction, /oversight\.approve_milestone/);
      assert.match(milestoneInstruction, /oversight\.request_remediation/);

      // Advance/resume MUST NOT bypass pending parent oversight
      await assert.rejects(() => env.runtime.advanceRun(run.id, true), /parent oversight/i);
      await assert.rejects(() => env.runtime.resumeRun(run.id), /parent oversight/i);

      // Zero-Trust: managed worker child thread MUST be rejected from oversight actions
      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "oversight.approve_milestone",
            params: { runId: run.id, note: "Trying to self-approve" },
            ctx: {
              bb: env.bb,
              runtime: env.runtime,
              threadId: workerThread,
              projectId: "proj_acme",
              allowNoThread: false,
            },
          }),
        /Permission denied/i,
      );

      // 2. Parent approves milestone & pins mandatory architectural focus -> starts Blind Review with focus injected!
      const spawnsBeforeReview = env.calls.spawns.length;
      await executeOperatorAction({
        action: "oversight.approve_milestone",
        params: {
          runId: run.id,
          note: "Layering looks clean; inspect check script read-only invariant.",
          reviewFocus: [
            "Ensure scripts/check-artifacts.ts remains strictly read-only with zero auto-rebuild.",
          ],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_chief",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      assert.equal(env.calls.spawns.length, spawnsBeforeReview + 1);
      const reviewPrompt = String(env.calls.spawns[spawnsBeforeReview]?.prompt ?? "");
      assert.match(reviewPrompt, /### Mandatory Architectural Audit Focus/);
      assert.match(reviewPrompt, /scripts\/check-artifacts\.ts remains strictly read-only/);

      const inReview = await env.runtime.getRunDetail(run.id);
      const reviewThread = inReview.run.activeThreadId;
      assert.ok(reviewThread);

      // 3. Blind Review passes -> Milestone Gate passes -> pauses BEFORE archive_commit for Final Delivery Sign-Off!
      const archiveCallsBeforeSignOff = env.calls.hostCalls.filter(
        (c) => c.method === "archiveOpenSpec" || c.method === "localCommit",
      ).length;
      const awaitingDelivery = await env.runtime.submitReview({
        runId: run.id,
        callerThreadId: reviewThread,
        verdict: { verdict: "pass", summary: "All clean.", findings: [], closures: [] },
      });
      await env.runtime.flushParentNotifications();

      assert.equal(awaitingDelivery.run.stage, "archive_commit");
      assert.equal(awaitingDelivery.run.status, "waiting_approval");
      assert.equal(awaitingDelivery.run.parentOversightStatus, "awaiting_delivery_signoff");
      assert.equal(
        env.calls.hostCalls.filter(
          (c) => c.method === "archiveOpenSpec" || c.method === "localCommit",
        ).length,
        archiveCallsBeforeSignOff,
        "Host must NOT archive or commit before parent delivery sign-off",
      );
      const deliveryNotice = env.calls.sends.find(
        (s) =>
          s.threadId === "thr_parent_chief" &&
          JSON.stringify(s.input).includes("主线程最终交付终验待签收"),
      );
      assert.ok(deliveryNotice);
      const deliveryInstruction = extractAgentInstruction(deliveryNotice);
      assert.ok(deliveryInstruction.length <= 650, `delivery directive too long: ${deliveryInstruction.length}`);
      assert.match(deliveryInstruction, /oversight\.approve_delivery/);
      assert.match(deliveryInstruction, /oversight\.request_remediation/);
      assert.match(deliveryInstruction, /Touchpoint 3/);
      assert.match(deliveryInstruction, /p2Dispositions/);
      assert.match(deliveryInstruction, /deferAllOpenP2Reason/);
      assert.match(JSON.stringify(deliveryNotice?.input ?? ""), /open P2=0/);

      // 4. Parent rejects delivery via oversight.request_remediation -> creates blocking P1 & routes to remediation!
      await executeOperatorAction({
        action: "oversight.request_remediation",
        params: {
          runId: run.id,
          summary: "Found repository layer bypass during final audit.",
          findings: [
            {
              severity: "P1",
              dimension: "convergence",
              file: "src/service.ts",
              line: 12,
              title: "Service executes raw SQL bypassing repository",
              detail: "Direct SQL breaks DB encapsulation invariant.",
              fix: "Move timestamp update into repository store method.",
            },
          ],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_chief",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const inRemediation = await env.runtime.getRunDetail(run.id);
      assert.equal(inRemediation.run.stage, "remediation");
      assert.equal(inRemediation.run.status, "waiting_agent");
      assert.equal(inRemediation.findings.length, 1);
      const p1Id = inRemediation.findings[0]?.id;
      const remThread = inRemediation.run.activeThreadId;
      assert.ok(p1Id && remThread);

      // 5. Remediation submits -> Review Round 2 closes P1 -> pauses AGAIN for final delivery sign-off!
      const afterRem = await env.runtime.submitWave({
        runId: run.id,
        callerThreadId: remThread,
        summary: "Moved SQL into DB repository method",
      });
      assert.equal(afterRem.run.stage, "review");
      const reviewThread2 = afterRem.run.activeThreadId;
      assert.ok(reviewThread2);

      const awaitingDelivery2 = await env.runtime.submitReview({
        runId: run.id,
        callerThreadId: reviewThread2,
        verdict: {
          verdict: "pass",
          summary: "Repository encapsulation verified.",
          findings: [],
          closures: [{ findingId: p1Id, proof: "Moved query into repository store and verified tests." }],
        },
      });
      assert.equal(awaitingDelivery2.run.stage, "archive_commit");
      assert.equal(awaitingDelivery2.run.status, "waiting_approval");
      assert.equal(awaitingDelivery2.run.parentOversightStatus, "awaiting_delivery_signoff");

      // 6. Parent signs off delivery -> executes archiveOpenSpec + localCommit -> completed!
      await executeOperatorAction({
        action: "oversight.approve_delivery",
        params: {
          runId: run.id,
          note: "All original P0/P1 requirements cleanly resolved via repository layer.",
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_chief",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const completed = await env.runtime.getRunDetail(run.id);
      assert.equal(completed.run.stage, "completed");
      assert.equal(completed.run.status, "completed");
      assert.equal(completed.run.parentOversightStatus, "delivery_approved");
      assert.equal(completed.run.commitSha, "commit_final_999");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("stays silent on clean balanced waves, sends risk-signal-only advisory digest on risky waves, supports oversight.add_focus, and reflects oversight nodes in pipeline simulator", async () => {
    const env = createOversightTestEnv();
    try {
      // Part 1: Clean balanced run with ZERO risk signals stays 100% silent (no noisy advisory bubble)
      const cleanRun = seedStandardRun(env.store, "run_oversight_clean");
      const now = Date.now();
      env.store.replaceRunWaves(cleanRun.id, [
        {
          id: "w_clean_1",
          runId: cleanRun.id,
          seq: 1,
          waveKey: "w1",
          title: "Clean feature slice",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Implement cleanly"],
          allowedScope: ["src/service.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
          status: "pending",
          threadId: null,
          checkpointId: null,
          worktreePath: null,
          branchName: null,
          baseSha: null,
          mergedSha: null,
          mergeStatus: "none",
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          attemptedCandidateIds: [],
          lastActivityAt: null,
          lastSideEffectHash: null,
          stalledAt: null,
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const cleanDispatched = await env.runtime.advanceRun(cleanRun.id, true);
      assert.ok(cleanDispatched.run.activeThreadId);
      const afterCleanWave = await env.runtime.submitWave({
        runId: cleanRun.id,
        callerThreadId: cleanDispatched.run.activeThreadId,
        summary: "Implemented service feature cleanly within scope",
      });
      await env.runtime.flushParentNotifications();

      assert.equal(afterCleanWave.run.stage, "review");
      assert.equal(afterCleanWave.run.status, "waiting_agent", "Advisory mode must not pause pipeline");
      const cleanAdvisoryMsg = env.calls.sends.find(
        (s) =>
          s.threadId === "thr_parent_chief" &&
          JSON.stringify(s.input).includes("架构巡检简报") &&
          JSON.stringify(s.input).includes(cleanRun.id),
      );
      assert.equal(
        cleanAdvisoryMsg,
        undefined,
        "Clean zero-risk wave must NOT emit noisy advisory digest to parent chat",
      );

      // Part 2: Wave with a real risk signal (declared outOfScopeJustifications) DOES emit compact advisory digest
      const run = seedStandardRun(env.store, "run_oversight_advisory");
      env.store.replaceRunWaves(run.id, [
        {
          id: "w_adv_1",
          runId: run.id,
          seq: 1,
          waveKey: "w1",
          title: "Feature slice with cross-layer helper",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Implement"],
          allowedScope: ["src/service.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
          status: "pending",
          threadId: null,
          checkpointId: null,
          worktreePath: null,
          branchName: null,
          baseSha: null,
          mergedSha: null,
          mergeStatus: "none",
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          attemptedCandidateIds: [],
          lastActivityAt: null,
          lastSideEffectHash: null,
          stalledAt: null,
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const dispatched = await env.runtime.advanceRun(run.id, true);
      const workerThread = dispatched.run.activeThreadId;
      assert.ok(workerThread);

      const afterWave = await env.runtime.submitWave({
        runId: run.id,
        callerThreadId: workerThread,
        summary: "Implemented service feature with shared repository helper",
        outOfScopeJustifications: [
          {
            file: "src/db/repo.ts",
            category: "db_repository",
            reason: "Added typed repository query instead of bypassing DB layer",
          },
        ],
      });
      await env.runtime.flushParentNotifications();

      assert.equal(afterWave.run.stage, "review");
      assert.equal(afterWave.run.status, "waiting_agent", "Advisory mode must not pause pipeline");
      const advisoryMsg = env.calls.sends.find(
        (s) =>
          s.threadId === "thr_parent_chief" &&
          JSON.stringify(s.input).includes("架构巡检简报") &&
          JSON.stringify(s.input).includes(run.id),
      );
      assert.ok(
        advisoryMsg,
        "Balanced advisory mode must emit compact architectural digest when a real risk signal exists",
      );
      const advisoryInstruction = extractAgentInstruction(advisoryMsg);
      assert.ok(advisoryInstruction.length <= 550, `advisory directive too long: ${advisoryInstruction.length}`);
      assert.match(advisoryInstruction, /oversight\.add_focus/);
      assert.match(advisoryInstruction, /oversight\.request_remediation/);

      // Parent pins focus item mid-run via oversight.add_focus
      await executeOperatorAction({
        action: "oversight.add_focus",
        params: {
          runId: run.id,
          items: ["Verify no silent catch fallbacks were added in error handlers."],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_chief",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const updated = await env.runtime.getRunDetail(run.id);
      assert.deepEqual(updated.run.parentReviewFocus, [
        "Verify no silent catch fallbacks were added in error handlers.",
      ]);

      // Pipeline simulator exposes oversight nodes accurately across presets
      const balancedSim = buildSimulatedFlow({
        efficiency: EFFICIENCY_PRESETS.balanced,
        track: "standard",
        scenario: "happy",
      });
      assert.ok(balancedSim.nodes.some((n) => n.id === "parent_milestone"));
      assert.ok(balancedSim.nodes.some((n) => n.id === "parent_signoff"));

      const fastSim = buildSimulatedFlow({
        efficiency: EFFICIENCY_PRESETS.fast,
        track: "standard",
        scenario: "happy",
      });
      assert.ok(!fastSim.nodes.some((n) => n.id === "parent_milestone"));
      assert.ok(!fastSim.nodes.some((n) => n.id === "parent_signoff"));

      // Compact architectural digest summarizes all audit_warn violations concisely
      const digestLines = buildCompactArchitecturalDigestLines({
        run,
        waves: [
          {
            id: "w_digest",
            runId: run.id,
            seq: 1,
            waveKey: "w1",
            title: "Digest wave",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: [],
            allowedScope: ["src/**"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
            status: "passed",
            threadId: null,
            checkpointId: null,
            worktreePath: null,
            branchName: null,
            baseSha: null,
            mergedSha: null,
            mergeStatus: "none",
            activeCandidateId: null,
            activeProviderId: null,
            activeModel: null,
            attemptedCandidateIds: [],
            lastActivityAt: null,
            lastSideEffectHash: null,
            stalledAt: null,
            fastGate: null,
            diffGuard: {
              passed: true,
              scannedFiles: 3,
              violations: [
                {
                  ruleId: "type-escape-added",
                  severity: "warn",
                  file: "src/adapter.ts",
                  line: 12,
                  message: "as any",
                  excerpt: "x as any",
                },
                {
                  ruleId: "test-skip-added",
                  severity: "warn",
                  file: "test/foo.test.ts",
                  line: 9,
                  message: "Added .skip",
                  excerpt: "it.skip",
                },
                {
                  ruleId: "out-of-scope",
                  severity: "warn",
                  file: "src/shared.ts",
                  line: null,
                  message: "Out of scope",
                  excerpt: "src/shared.ts",
                },
              ],
              ranAt: Date.now(),
            },
            summary: "Done",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
        findings: [],
        settledDecisions: [],
      });
      const digestText = digestLines.join("\n");
      assert.match(digestText, /Type-Escape Signals.*src\/adapter\.ts:12/);
      assert.match(digestText, /Automated Audit Signals \(2\)/);
      assert.match(digestText, /test-skip-added×1.*test\/foo\.test\.ts:9/);
      assert.match(digestText, /out-of-scope×1.*src\/shared\.ts/);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("hasWaveRiskSignal wakes only on declared/high-risk signals and stays silent for ordinary audit_warn static signals", async () => {
    const baseWave = makeOversightWave("run_signal_unit", "w_signal");
    const warn = (ruleId: string) => ({
      ruleId,
      severity: "warn" as const,
      file: "src/a.ts",
      line: 1,
      message: ruleId,
      excerpt: "",
    });
    for (const ruleId of [
      "out-of-scope",
      "out-of-scope-justified",
      "assertion-drop",
      "test-skip-added",
      "test-file-deleted",
      "threshold-downgrade",
      "diff-truncated",
    ]) {
      assert.equal(
        hasWaveRiskSignal({ ...baseWave, diffGuard: { passed: true, scannedFiles: 1, violations: [warn(ruleId)], ranAt: Date.now() } }),
        false,
        `${ruleId} warn must not wake parent advisory`,
      );
    }
    assert.equal(
      hasWaveRiskSignal({ ...baseWave, diffGuard: { passed: true, scannedFiles: 1, violations: [warn("type-escape-added")], ranAt: Date.now() } }),
      true,
    );
    assert.equal(
      hasWaveRiskSignal({ ...baseWave, diffGuard: { passed: false, scannedFiles: 1, violations: [{ ...warn("assertion-drop"), severity: "error" }], ranAt: Date.now() } }),
      true,
    );
    assert.equal(
      hasWaveRiskSignal({ ...baseWave, outOfScopeJustifications: [{ file: "src/a.ts", reason: "clean cross-layer fix", category: "cross_layer_fix" }] }),
      true,
    );
    assert.equal(hasWaveRiskSignal({ ...baseWave, replanCount: 1 }), true);
    assert.equal(hasWaveRiskSignal({ ...baseWave, scopeJudgeStatus: "approved" }), true);
    assert.equal(hasWaveRiskSignal({ ...baseWave, scopeJudgeStatus: "rejected" }), true);

    const env = createOversightTestEnv();
    try {
      // Ordinary audit_warn static signals (out-of-scope / assertion-drop / diff-truncated) stay silent.
      const quietRun = seedStandardRun(env.store, "run_advisory_audit_warn_quiet");
      env.store.replaceRunWaves(quietRun.id, [makeOversightWave(quietRun.id, "w_quiet")]);
      const quietDispatched = await env.runtime.advanceRun(quietRun.id, true);
      assert.ok(quietDispatched.run.activeThreadId);
      env.calls.scanViolations = [
        { ruleId: "out-of-scope", severity: "warn", file: "src/shared.ts", line: null, message: "outside scope", excerpt: "" },
        { ruleId: "assertion-drop", severity: "warn", file: "test/a.test.ts", line: 3, message: "dropped assertion", excerpt: "" },
        { ruleId: "diff-truncated", severity: "warn", file: "src/a.ts", line: null, message: "truncated", excerpt: "" },
      ];
      const quietAfter = await env.runtime.submitWave({
        runId: quietRun.id,
        callerThreadId: quietDispatched.run.activeThreadId,
        summary: "Implemented cleanly",
      });
      await env.runtime.flushParentNotifications();
      assert.equal(quietAfter.run.stage, "review");
      assert.equal(quietAfter.run.status, "waiting_agent");
      const quietAdvisory = env.calls.sends.find(
        (send) =>
          send.threadId === "thr_parent_chief" &&
          JSON.stringify(send.input).includes("架构巡检简报") &&
          JSON.stringify(send.input).includes(quietRun.id),
      );
      assert.equal(quietAdvisory, undefined, "Ordinary audit_warn signals must not wake parent advisory");

      // High-risk type-escape warn still wakes parent advisory.
      env.calls.scanViolations = [];
      const riskyRun = seedStandardRun(env.store, "run_advisory_type_escape");
      env.store.replaceRunWaves(riskyRun.id, [makeOversightWave(riskyRun.id, "w_risky")]);
      const riskyDispatched = await env.runtime.advanceRun(riskyRun.id, true);
      assert.ok(riskyDispatched.run.activeThreadId);
      env.calls.scanViolations = [
        { ruleId: "type-escape-added", severity: "warn", file: "src/adapter.ts", line: 12, message: "as any", excerpt: "x as any" },
      ];
      const riskyAfter = await env.runtime.submitWave({
        runId: riskyRun.id,
        callerThreadId: riskyDispatched.run.activeThreadId,
        summary: "Implemented with type escape signal",
      });
      await env.runtime.flushParentNotifications();
      assert.equal(riskyAfter.run.stage, "review");
      const riskyAdvisory = env.calls.sends.find(
        (send) =>
          send.threadId === "thr_parent_chief" &&
          JSON.stringify(send.input).includes("架构巡检简报") &&
          JSON.stringify(send.input).includes(riskyRun.id),
      );
      assert.ok(riskyAdvisory, "High-risk type-escape warn must still wake parent advisory");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("summarizes compact open P2 digest lines with cap and reports residual P2 in completed notices", async () => {
    const env = createOversightTestEnv();
    try {
      const run = seedStandardRun(env.store, "run_digest_p2");
      const findings: FindingRecord[] = [
        ...Array.from({ length: 12 }, (_, index) =>
          makeP2Finding(run.id, `fnd_p2_${index}`, {
            line: 10 + index,
            title: `Residual polish item ${index}`,
            dimension: index % 2 === 0 ? "code" : "spec",
          }),
        ),
        makeP2Finding(run.id, "fnd_p2_fixed", { status: "fixed" }),
        makeP2Finding(run.id, "fnd_p2_waived", { status: "waived" }),
      ];
      const digestLines = buildCompactArchitecturalDigestLines({
        run,
        waves: [],
        findings,
        settledDecisions: [],
        includeDeliveryDetails: true,
      });
      const digestText = digestLines.join("\n");
      assert.match(digestText, /open P2=12/);
      assert.match(digestText, /`fnd_p2_0` \(code @ src\/a\.ts:10\): Residual polish item 0/);
      assert.match(digestText, /`fnd_p2_9` \(spec @ src\/a\.ts:19\): Residual polish item 9/);
      assert.doesNotMatch(digestText, /`fnd_p2_10`/);
      assert.match(digestText, /\.\.\. \(\+2 more\)/);

      // Backward compatibility: no P2 triage inputs still approves and reports remaining open P2 IDs.
      const legacyRun = seedStandardRun(env.store, "run_p2_legacy", {
        stage: "archive_commit",
        status: "waiting_approval",
        parentOversightStatus: "awaiting_delivery_signoff",
        blockedReason: "Awaiting final delivery sign-off.",
      });
      env.store.upsertFindings([
        makeP2Finding(legacyRun.id, "fnd_legacy_b", { line: 30 }),
        makeP2Finding(legacyRun.id, "fnd_legacy_a", { line: 28 }),
      ]);
      const legacyResult = await env.runtime.approveParentDelivery({
        runId: legacyRun.id,
        note: "Legacy sign-off without P2 triage",
        callerSource: "human_ui",
      });
      assert.deepEqual([...legacyResult.p2Triage.waivedIds].sort(), []);
      assert.deepEqual([...legacyResult.p2Triage.deferredIds].sort(), []);
      assert.deepEqual(
        [...legacyResult.p2Triage.remainingOpenP2Ids].sort(),
        ["fnd_legacy_a", "fnd_legacy_b"],
      );
      await env.runtime.flushParentNotifications();
      const legacyDetail = await env.runtime.getRunDetail(legacyRun.id);
      assert.equal(legacyDetail.run.status, "completed");
      const legacyFindings = legacyDetail.findings.filter((f) => f.status === "open");
      assert.equal(legacyFindings.length, 2);
      const legacyCompleted = env.calls.sends.find(
        (send) =>
          send.threadId === "thr_parent_chief" &&
          JSON.stringify(send.input).includes("交付完成") &&
          JSON.stringify(send.input).includes(legacyRun.id),
      );
      assert.ok(legacyCompleted, "Completed notice must still fire for non-origin callers");
      assert.match(JSON.stringify(legacyCompleted.input), /Residual P2: deferred=0 \| open=2/);
      assert.match(extractAgentInstruction(legacyCompleted), /0 deferred, 2 open/);

      // Deferred P2 count also surfaces in completed notice.
      const deferRun = seedStandardRun(env.store, "run_p2_defer_notice", {
        stage: "archive_commit",
        status: "waiting_approval",
        parentOversightStatus: "awaiting_delivery_signoff",
        blockedReason: "Awaiting final delivery sign-off.",
      });
      env.store.upsertFindings([
        makeP2Finding(deferRun.id, "fnd_defer_notice_1", { line: 41 }),
      ]);
      const deferResult = await env.runtime.approveParentDelivery({
        runId: deferRun.id,
        note: "Deferred residual P2",
        deferAllOpenP2Reason: "Non-blocking polish deferred to follow-up",
        callerSource: "human_ui",
      });
      assert.deepEqual(deferResult.p2Triage.deferredIds, ["fnd_defer_notice_1"]);
      assert.deepEqual(deferResult.p2Triage.remainingOpenP2Ids, []);
      await env.runtime.flushParentNotifications();
      const deferCompleted = env.calls.sends.find(
        (send) =>
          send.threadId === "thr_parent_chief" &&
          JSON.stringify(send.input).includes("交付完成") &&
          JSON.stringify(send.input).includes(deferRun.id),
      );
      assert.ok(deferCompleted);
      assert.match(JSON.stringify(deferCompleted.input), /Residual P2: deferred=1 \| open=0/);
      assert.match(extractAgentInstruction(deferCompleted), /1 deferred, 0 open/);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("applies P2 triage dispositions during approve_delivery and fails closed on P0/P1 or invalid inputs", async () => {
    const env = createOversightTestEnv();
    try {
      const run = seedStandardRun(env.store, "run_p2_triage", {
        stage: "archive_commit",
        status: "waiting_approval",
        parentOversightStatus: "awaiting_delivery_signoff",
        blockedReason: "Awaiting final delivery sign-off.",
      });
      env.store.upsertFindings([
        makeP2Finding(run.id, "fnd_p2_waive", { line: 12 }),
        makeP2Finding(run.id, "fnd_p2_defer", { line: 14 }),
        makeP2Finding(run.id, "fnd_p2_bulk_a", { line: 16 }),
        makeP2Finding(run.id, "fnd_p2_bulk_b", { line: 18 }),
        makeP2Finding(run.id, "fnd_p2_fixed", { line: 20, status: "fixed" }),
        makeP2Finding(run.id, "fnd_p0_fixed", {
          line: 22,
          severity: "P0",
          maxSeverity: "P0",
          dimension: "security",
          status: "fixed",
        }),
        makeP2Finding(run.id, "fnd_p1_fixed", {
          line: 24,
          severity: "P1",
          maxSeverity: "P1",
          status: "fixed",
        }),
      ]);

      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "oversight.approve_delivery",
            params: {
              runId: run.id,
              note: "Attempt P2 bypass on P1",
              p2Dispositions: [
                { findingId: "fnd_p1_fixed", action: "waive", reason: "bypass blocking" },
              ],
            },
            ctx: {
              bb: env.bb,
              runtime: env.runtime,
              threadId: "thr_parent_chief",
              projectId: "proj_acme",
              allowNoThread: false,
            },
          }),
        /Fail-Closed|P2/i,
      );
      await assert.rejects(
        () =>
          env.runtime.approveParentDelivery({
            runId: run.id,
            p2Dispositions: [
              { findingId: "fnd_p0_fixed", action: "defer", reason: "bypass p0" },
            ],
          }),
        /Fail-Closed.*P2/i,
      );
      await assert.rejects(
        () =>
          env.runtime.approveParentDelivery({
            runId: run.id,
            p2Dispositions: [
              { findingId: "fnd_unknown", action: "waive", reason: "unknown id" },
            ],
          }),
        /does not belong to run/i,
      );
      await assert.rejects(
        () =>
          env.runtime.approveParentDelivery({
            runId: run.id,
            p2Dispositions: [
              { findingId: "fnd_p2_waive", action: "waive", reason: "x" },
            ],
          }),
        />= 3 chars/i,
      );
      await assert.rejects(
        () =>
          env.runtime.approveParentDelivery({
            runId: run.id,
            deferAllOpenP2Reason: "no",
          }),
        />= 3 chars/i,
      );
      const afterRejects = await env.runtime.getRunDetail(run.id);
      assert.equal(afterRejects.run.parentOversightStatus, "awaiting_delivery_signoff");
      assert.equal(afterRejects.run.status, "waiting_approval");
      assert.equal(
        afterRejects.findings.find((f) => f.id === "fnd_p2_waive")?.status,
        "open",
        "Rejected approvals must not partially mutate findings",
      );

      const result = (await executeOperatorAction({
        action: "oversight.approve_delivery",
        params: {
          runId: run.id,
          note: "Signed off with explicit P2 triage",
          p2Dispositions: [
            {
              findingId: "fnd_p2_waive",
              action: "waive",
              reason: "Intentional compatibility tradeoff",
            },
            {
              findingId: "fnd_p2_defer",
              action: "defer",
              reason: "Tracked for follow-up cleanup",
            },
          ],
          deferAllOpenP2Reason: "Remaining non-blocking polish deferred",
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_chief",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as {
        ok: boolean;
        status: string;
        p2Triage: {
          waivedIds: string[];
          deferredIds: string[];
          remainingOpenP2Ids: string[];
        };
      };
      assert.equal(result.ok, true);
      assert.equal(result.status, "completed");
      assert.deepEqual(result.p2Triage.waivedIds, ["fnd_p2_waive"]);
      assert.deepEqual(
        [...result.p2Triage.deferredIds].sort(),
        ["fnd_p2_bulk_a", "fnd_p2_bulk_b", "fnd_p2_defer"],
      );
      assert.deepEqual(result.p2Triage.remainingOpenP2Ids, []);

      const detail = await env.runtime.getRunDetail(run.id);
      assert.equal(detail.run.status, "completed");
      const byId = new Map(detail.findings.map((f) => [f.id, f]));
      assert.equal(byId.get("fnd_p2_waive")?.status, "waived");
      assert.equal(
        byId.get("fnd_p2_waive")?.arbitrationNote,
        "[P2 triage: waive] Intentional compatibility tradeoff",
      );
      assert.equal(byId.get("fnd_p2_defer")?.status, "waived");
      assert.equal(
        byId.get("fnd_p2_defer")?.arbitrationNote,
        "[P2 triage: defer] Tracked for follow-up cleanup",
      );
      assert.equal(byId.get("fnd_p2_bulk_a")?.status, "waived");
      assert.equal(
        byId.get("fnd_p2_bulk_b")?.arbitrationNote,
        "[P2 triage: defer] Remaining non-blocking polish deferred",
      );
      assert.equal(byId.get("fnd_p2_fixed")?.status, "fixed");
      assert.equal(byId.get("fnd_p0_fixed")?.status, "fixed");
      assert.equal(byId.get("fnd_p1_fixed")?.status, "fixed");
      const approvedEvent = detail.events.find((e) => e.kind === "oversight.delivery_approved");
      assert.ok(approvedEvent);
      const payload = approvedEvent.payload as
        | {
            p2Triage?: {
              waivedIds?: string[];
              deferredIds?: string[];
              remainingOpenP2Ids?: string[];
            };
          }
        | null;
      assert.deepEqual(payload?.p2Triage?.waivedIds, ["fnd_p2_waive"]);
      assert.deepEqual(
        [...(payload?.p2Triage?.deferredIds ?? [])].sort(),
        ["fnd_p2_bulk_a", "fnd_p2_bulk_b", "fnd_p2_defer"],
      );
      assert.deepEqual(payload?.p2Triage?.remainingOpenP2Ids, []);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });
});
