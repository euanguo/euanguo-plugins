import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildSimulatedFlow } from "../lib/pipeline-simulator.ts";
import {
  DEFAULT_GLOBAL_SETTINGS,
  EFFICIENCY_PRESETS,
  type RunRecord,
} from "../lib/schemas.ts";
import { SPEC_HARNESS_MIGRATIONS, createSpecHarnessStore } from "../server/db.ts";
import { executeOperatorAction } from "../server/operator-actions.ts";
import { buildCompactArchitecturalDigestLines } from "../server/parent-oversight.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

function createOversightTestEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls = {
    spawns: [] as Array<Record<string, unknown>>,
    sends: [] as Array<Record<string, unknown>>,
    hostCalls: [] as Array<{ readonly method: string; readonly input: Record<string, unknown> }>,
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
                passed: true,
                scannedFiles: 1,
                violations: [],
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
      assert.ok(
        env.calls.sends.some(
          (s) =>
            s.threadId === "thr_parent_chief" &&
            JSON.stringify(s.input).includes("主线程最终交付终验待签收"),
        ),
      );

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
});
