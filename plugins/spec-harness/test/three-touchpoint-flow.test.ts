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
import { registerSpecHarnessCli } from "../server/cli-spec.ts";
import { SPEC_HARNESS_MIGRATIONS, createSpecHarnessStore } from "../server/db.ts";
import { sanitizeAndClampEphemeralProfile } from "../server/ephemeral-workflow.ts";
import { registerSpecHarnessMentionProvider } from "../server/mention-provider.ts";
import { OPERATOR_ACTIONS, executeOperatorAction } from "../server/operator-actions.ts";
import {
  buildManagedThreadInstructions,
  buildPlanPrompt,
  buildRemediationPrompt,
  buildWarmWorkerFixPrompt,
} from "../server/prompts.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";
import { getBuiltInStagePlaybook } from "../server/stage-playbooks.ts";
import { classifyStructuredToolError } from "../server/tool-io.ts";

function createFlowTestEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls = {
    spawns: [] as Array<Record<string, unknown>>,
    sends: [] as Array<Record<string, unknown>>,
    mentionProvider: null as {
      search: (ctx: Record<string, unknown>) => Promise<unknown[]>;
      resolve: (itemId: string) => Promise<{ context: string }>;
    } | null,
    cliHandler: null as {
      run: (
        argv: readonly string[],
        ctx: Record<string, unknown>,
      ) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
    } | null,
    mockThreads: {
      thr_parent_lead: {
        status: "idle",
        updatedAt: Date.now(),
        projectId: "proj_acme",
        environmentId: "env_primary",
        deletedAt: null as number | null,
        archivedAt: null as number | null,
      },
    } as Record<
      string,
      {
        status: string;
        updatedAt: number;
        projectId?: string;
        environmentId?: string;
        deletedAt?: number | null;
        archivedAt?: number | null;
      }
    >,
  };

  let spawnCounter = 0;
  const mockBb = {
    realtime: { publish() {} },
    cli: {
      register(spec: {
        run: (
          argv: readonly string[],
          ctx: Record<string, unknown>,
        ) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
      }) {
        calls.cliHandler = spec;
      },
    },
    ui: {
      registerMentionProvider(provider: {
        search: (ctx: Record<string, unknown>) => Promise<unknown[]>;
        resolve: (itemId: string) => Promise<{ context: string }>;
      }) {
        calls.mentionProvider = provider;
      },
    },
    hosts: {
      experimental_client() {
        return {
          experimental_onSignal() {
            return () => {};
          },
          async call(method: string, input: Record<string, unknown> = {}) {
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
                stat: "src/service.ts | 10 ++++++++++",
                statusShort: " M src/service.ts",
                changedFiles: ["src/service.ts"],
                deletedFiles: [],
                untrackedFiles: [],
                addedLines: 10,
                deletedLines: 0,
                baseRefInvalid: false,
                lineMetricsIncomplete: false,
                unifiedDiff: "+export const ok = true;",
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
              return { ok: true, commitSha: "commit_touchpoint3_777", squashed: false, error: null };
            }
            if (method === "listOpenSpecChanges") {
              return {
                openspecRoot: "/work/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
                changes: [
                  {
                    id: "chg-flow",
                    title: "Refactor checkout pipeline",
                    hasProposal: true,
                    hasDesign: true,
                    hasTasks: true,
                    tasksTotal: 2,
                    tasksCompleted: 0,
                    taskItems: ["Implement core service", "Add behavior tests"],
                  },
                ],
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
              models: [
                {
                  model: "worker-a",
                  displayName: "Worker A",
                  reasoningLevels: ["high"],
                },
              ],
              modelLoadError: null,
            };
          }
          if (args?.providerId === "review-prov") {
            return {
              models: [
                {
                  model: "reviewer-a",
                  displayName: "Reviewer A",
                  reasoningLevels: ["high"],
                },
              ],
              modelLoadError: null,
            };
          }
          return { models: [], modelLoadError: null };
        },
      },
      projects: {
        async list() {
          return [
            {
              id: "proj_acme",
              name: "acme-app",
              hostId: "host_local",
              sources: [{ hostId: "host_local", path: "/repos/acme-app", isDefault: true }],
              environments: [{ id: "env_primary", path: "/repos/acme-app", branch: "main" }],
            },
          ];
        },
        async get(args: { projectId: string }) {
          return {
            id: args.projectId,
            name: "acme-app",
            hostId: "host_local",
            sources: [{ hostId: "host_local", path: "/repos/acme-app", isDefault: true }],
            environments: [{ id: "env_primary", path: "/repos/acme-app", branch: "main" }],
          };
        },
      },
      environments: {
        async list() {
          return [
            {
              id: "env_primary",
              projectId: "proj_acme",
              hostId: "host_local",
              path: "/repos/acme-app",
              branch: "main",
            },
          ];
        },
      },
      skills: {
        async list() {
          return { skills: [] };
        },
      },
      threads: {
        async getPluginMetadata() {
          return null;
        },
        async experimental_listAncestors(args: { threadIds: string[] }) {
          return {
            threads: args.threadIds.map((tid) => ({ threadId: tid, ancestorIds: [] })),
          };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 1200 } };
        },
        async get(args: { threadId: string }) {
          const mock = calls.mockThreads[args.threadId];
          return {
            id: args.threadId,
            projectId: mock?.projectId ?? "proj_acme",
            environmentId: mock?.environmentId ?? "env_primary",
            originKind: "user",
            status: mock?.status ?? "idle",
            updatedAt: mock?.updatedAt ?? Date.now(),
            deletedAt: mock?.deletedAt ?? null,
            archivedAt: mock?.archivedAt ?? null,
          };
        },
        async spawn(args: Record<string, unknown>) {
          spawnCounter += 1;
          const id = `thr_stage_${spawnCounter}`;
          calls.spawns.push({ id, ...args });
          calls.mockThreads[id] = {
            status: "active",
            updatedAt: Date.now(),
            projectId: "proj_acme",
          };
          return { id };
        },
        async send(args: Record<string, unknown>) {
          calls.sends.push(args);
          return { ok: true };
        },
        async stop() {
          return { ok: true };
        },
      },
    },
  } as unknown as BbPluginApi;

  const cand = (id: string, providerId: string, model: string) => ({
    id,
    providerId,
    model,
    reasoningLevel: "high",
    permissionMode: "full" as const,
    enabled: true,
    maxRetries: 1,
    cooldownMs: 60_000,
  });

  store.saveSettings({
    ...DEFAULT_GLOBAL_SETTINGS,
    cascades: {
      plan: [cand("p1", "worker-prov", "worker-a")],
      spec_review: [cand("sr1", "review-prov", "reviewer-a")],
      preflight: [cand("pf1", "worker-prov", "worker-a")],
      worker: [cand("w1", "worker-prov", "worker-a")],
      worker_strong: [cand("ws1", "review-prov", "reviewer-a")],
      diff_review: [
        cand("r1", "review-prov", "reviewer-a"),
        cand("r2", "worker-prov", "worker-a"),
      ],
      simplify: [cand("s1", "worker-prov", "worker-a")],
      remediation: [cand("rem1", "worker-prov", "worker-a")],
    },
    efficiency: EFFICIENCY_PRESETS.balanced,
  });

  store.upsertProject({
    projectKey: "git:acme-app",
    displayName: "acme-app",
    bbProjectId: "proj_acme",
    identitySource: "git-remote",
    normalizedRemote: "github.com/example/acme-app",
    commonDir: "/repos/acme-app/.git",
    workspacePath: "/repos/acme-app",
    hostId: "host_local",
    defaultEntryMode: "auto",
    defaultTrack: "standard",
    openspecRoot: null,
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
    parentNoticeRetryDelayMs: 0,
  });
  registerSpecHarnessMentionProvider(mockBb, runtime);
  registerSpecHarnessCli(mockBb, runtime);

  return { db, store, bb: mockBb, runtime, calls };
}

describe("Three-Touchpoint Autonomous Tech Lead Flow & Anti-Echo Invariants", () => {
  it("allows Path A auto + high_risk_arch + skipPlan + settledDecisions while pinning 7-key Safety Floor and still blocking explicit strict", async () => {
    const env = createFlowTestEnv();
    try {
      // Defaults: quiet heartbeat = 0 & autonomous Tech Lead
      const defaults = env.store.getSettings();
      assert.equal(defaults.parentProgressHeartbeatMin, 0);
      assert.equal(defaults.parentLeadAutonomy, "autonomous");

      // 1. Auto + high_risk_arch + skipPlan + initial settledDecisions succeeds and jumps straight to waves
      const autoHighRisk = (await executeOperatorAction({
        action: "run.start",
        params: {
          changeId: "chg-flow",
          entryMode: "auto",
          skipPlan: true,
          planSummary: "Parent-approved 2-wave high-risk auth rollout",
          ephemeralProfile: {
            difficultyTier: "high_risk_arch",
            difficultySignals: ["Auth permission seam", "Cross-module session state"],
            rationale: "Core auth refactor requiring strict safety floor.",
            profileOverrides: {
              parallelReviewers: 1, // must be clamped -> 2
              parallelIsolation: "in_place", // must be clamped -> worktree
            },
          },
          settledDecisions: [
            {
              topic: "Legacy token fallback",
              decision: "Drop legacy v1 token path completely",
              rationale: "Settled in Touchpoint 1 discussion",
            },
          ],
          waves: [
            {
              waveKey: "w1",
              title: "Auth contract & tests",
              executionMode: "serial",
              workerTier: "strong",
              shapeReason: "Core auth state invariant",
              allowedScope: ["src/auth.ts", "test/auth.test.ts"],
              taskItems: ["Implement auth v2 contract and negative tests"],
            },
          ],
          autoDispatch: false,
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as { runId: string; stage: string; track: string; planStatus: string };

      assert.equal(autoHighRisk.stage, "waves");
      assert.equal(autoHighRisk.track, "strict");
      assert.equal(autoHighRisk.planStatus, "approved");
      assert.equal(env.calls.spawns.length, 0, "Must not spawn a redundant plan child thread");

      const detail = await env.runtime.getRunDetail(autoHighRisk.runId);
      // All 7 Safety Floor keys pinned
      assert.equal(detail.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(detail.run.optionsOverride?.parallelIsolation, "worktree");
      assert.equal(detail.run.optionsOverride?.enableParallelWorktrees, true);
      assert.equal(detail.run.optionsOverride?.efficiency?.runWaveVerifyCommands, true);
      assert.equal(detail.run.optionsOverride?.efficiency?.outOfScopeReviewMode, "per_slice_judge");
      assert.equal(detail.run.optionsOverride?.efficiency?.parentDeliverySignOff, "non_lite");
      assert.equal(detail.run.optionsOverride?.efficiency?.parentMilestoneReviewMode, "advisory");
      assert.ok(detail.run.skippedStages?.includes("spec_review"));
      assert.ok(detail.events.some((e) => e.kind === "spec_review.skipped"));
      // Touchpoint 1 settled decisions locked immediately
      assert.equal(detail.settledDecisions.length, 1);
      assert.equal(detail.settledDecisions[0]?.topic, "Legacy token fallback");

      // 2. Explicit strict still rejects BOTH skipPlan and initialPlanDraft Fail-Closed
      await assert.rejects(
        () =>
          env.runtime.startRun({
            bbProjectId: "proj_acme",
            changeId: "chg-flow",
            entryMode: "explicit",
            track: "strict",
            skipPlan: true,
            waves: [{ waveKey: "w1", title: "X", taskItems: ["Do X"] }],
          }),
        /skipPlan is not allowed on explicit "strict"/i,
      );
      await assert.rejects(
        () =>
          env.runtime.startRun({
            bbProjectId: "proj_acme",
            changeId: "chg-flow",
            entryMode: "explicit",
            track: "strict",
            initialPlanDraft: true,
            waves: [{ waveKey: "w1", title: "X", taskItems: ["Do X"] }],
          }),
        /initialPlanDraft is not allowed on explicit "strict"/i,
      );
      await assert.rejects(
        () =>
          env.runtime.startRun({
            bbProjectId: "proj_acme",
            changeId: "chg-flow",
            entryMode: "explicit",
            track: "lite",
            initialPlanDraft: true,
            waves: [{ waveKey: "w1", title: "X", taskItems: ["Do X"] }],
          }),
        /initialPlanDraft is not allowed on explicit "lite"/i,
      );

      // 3. Conflicting startRun flags fail closed with invalid_value classification
      for (const badInput of [
        {
          initialPlanDraft: true,
          skipPlan: true,
          waves: [{ waveKey: "w1", title: "X", taskItems: ["Do X"] }],
        },
        {
          initialPlanDraft: true,
          autoApprovePlan: true,
          waves: [{ waveKey: "w1", title: "X", taskItems: ["Do X"] }],
        },
        { initialPlanDraft: true },
        {
          skipPlan: true,
          ephemeralProfile: {
            difficultyTier: "focused" as const,
            difficultySignals: ["2 files"],
            rationale: "Small focused change.",
          },
        },
      ]) {
        try {
          await env.runtime.startRun({
            bbProjectId: "proj_acme",
            changeId: "chg-flow",
            entryMode: "auto",
            ...badInput,
          });
          assert.fail("Expected startRun to reject invalid combination");
        } catch (err) {
          const classified = classifyStructuredToolError(err, { action: "run.start" });
          assert.equal(classified.code, "invalid_value");
        }
      }
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("supports Path A-2 initialPlanDraft + plan.update_draft with No Self-Echo, Safety Floor enforcement, and clean lite approval", async () => {
    const env = createFlowTestEnv();
    try {
      // Parent creates a focused (lite) auto run with initialPlanDraft=true -> pauses at plan:draft WITHOUT planner thread or self-echo
      const created = (await executeOperatorAction({
        action: "run.start",
        params: {
          changeId: "chg-flow",
          entryMode: "auto",
          initialPlanDraft: true,
          planSummary: "Draft 1: single focused slice",
          ephemeralProfile: {
            difficultyTier: "focused",
            difficultySignals: ["2 files in checkout"],
            rationale: "Small self-contained update.",
          },
          waves: [
            {
              waveKey: "w1",
              title: "Update service helper",
              executionMode: "serial",
              allowedScope: ["src/service.ts", "test/service.test.ts"],
              taskItems: ["Update helper"],
            },
          ],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as { runId: string; stage: string; status: string; planStatus: string; track: string };

      await env.runtime.flushParentNotifications();
      assert.equal(created.stage, "plan");
      assert.equal(created.status, "waiting_approval");
      assert.equal(created.planStatus, "draft");
      assert.equal(created.track, "lite");
      assert.equal(env.calls.spawns.length, 0, "initialPlanDraft must NOT spawn a planner thread");
      assert.equal(
        env.calls.sends.length,
        0,
        "No Self-Echo: parent calling run.start(initialPlanDraft) must NOT receive duplicate draft echo",
      );

      // Parent refines the draft in-place via plan.update_draft (escalating to high_risk_arch while trying to weaken reviewers=1)
      await executeOperatorAction({
        action: "plan.update_draft",
        params: {
          runId: created.runId,
          summary: "Draft 2: upgraded to high-risk with preflight grounding",
          preflight: {
            exemplars: ["src/exemplar.ts"],
            negativeCases: ["Reject empty payload"],
          },
          ephemeralProfile: {
            difficultyTier: "high_risk_arch",
            difficultySignals: ["Shared DB ledger invariant"],
            rationale: "Discovered ledger coupling during Touchpoint 2 tweak.",
            profileOverrides: { parallelReviewers: 1 },
          },
          waves: [
            {
              waveKey: "w1",
              title: "Core ledger update",
              executionMode: "serial",
              allowedScope: ["src/service.ts", "test/service.test.ts"],
              taskItems: ["Update core ledger"],
            },
          ],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      await env.runtime.flushParentNotifications();

      assert.equal(env.calls.spawns.length, 0, "plan.update_draft must NOT spawn a planner thread");
      assert.equal(
        env.calls.sends.length,
        0,
        "No Self-Echo: parent calling plan.update_draft must NOT echo back to itself",
      );
      const afterDraftUpdate = await env.runtime.getRunDetail(created.runId);
      assert.equal(afterDraftUpdate.run.track, "strict");
      assert.equal(afterDraftUpdate.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(afterDraftUpdate.run.optionsOverride?.parallelIsolation, "worktree");
      assert.deepEqual(afterDraftUpdate.waves[0]?.exemplars, ["src/exemplar.ts"]);
      assert.ok(afterDraftUpdate.events.some((e) => e.kind === "spec_review.skipped"));

      // External UI edit (callerThreadId omitted) DOES notify parent thread cleanly
      await env.runtime.updatePlanDraft({
        runId: created.runId,
        summary: "Draft 3: tweaked from Workbench UI",
        callerSource: "human_ui",
      });
      await env.runtime.flushParentNotifications();
      assert.equal(
        env.calls.sends.length,
        1,
        "External UI draft edit must notify bound parent thread",
      );

      // Approving the draft launches waves cleanly
      const approved = (await executeOperatorAction({
        action: "plan.approve",
        params: { runId: created.runId, note: "User approved Touchpoint 2 blueprint" },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as { stage: string; planStatus: string };
      assert.equal(approved.stage, "waves");
      assert.equal(approved.planStatus, "approved");
      assert.equal(env.calls.spawns.length, 1, "Worker thread spawned after approval");

      // Calling plan.update_draft after plan is approved fails closed with invalid_stage_state
      try {
        await env.runtime.updatePlanDraft({
          runId: created.runId,
          summary: "Too late",
        });
        assert.fail("Expected plan.update_draft to fail outside plan:draft");
      } catch (err) {
        const classified = classifyStructuredToolError(err, { action: "plan.update_draft" });
        assert.equal(classified.code, "invalid_stage_state");
      }
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("eliminates approveParentDelivery + completed double-reply via No Self-Echo while keeping UI sign-off completion notice", async () => {
    const env = createFlowTestEnv();
    try {
      const seedAwaitingSignoffRun = (id: string): RunRecord => {
        const now = Date.now();
        const run: RunRecord = {
          id,
          projectKey: "git:acme-app",
          projectName: "acme-app",
          bbProjectId: "proj_acme",
          environmentId: "env_primary",
          environmentPath: "/repos/acme-app",
          hostId: "host_local",
          openspecRoot: "/work/specs/acme-app/openspec",
          specLocation: "external_managed",
          changeId: "chg-flow",
          title: "Refactor checkout pipeline",
          track: "standard",
          entryMode: "auto",
          ephemeralProfile: null,
          handoffCount: 0,
          stage: "archive_commit",
          status: "waiting_approval",
          baseSha: "base_sha_100",
          baseBranch: "main",
          currentWaveIndex: 0,
          activeThreadId: null,
          originThreadId: "thr_parent_lead",
          lastParentNoticeKey: null,
          lastParentProgressAt: null,
          parentOversightStatus: "awaiting_delivery_signoff",
          parentReviewFocus: [],
          parentOversightNote: null,
          parentOversightUpdatedAt: now,
          activeModelStage: null,
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          lastWorkerProviderId: null,
          lastWorkerModel: null,
          reviewPreFingerprint: null,
          reviewRound: 1,
          premiseStrikes: 0,
          lastPremiseHash: null,
          tokensUsed: 0,
          attemptedCandidateIds: [],
          compactedThreadIds: [],
          autoApprovePlan: false,
          planStatus: "approved",
          planSummary: null,
          maxWaveConcurrency: 2,
          effectiveConcurrency: 2,
          preflight: null,
          holdoutGate: null,
          milestoneGate: null,
          commitSha: null,
          blockedReason: "Awaiting final delivery sign-off.",
          activeDurationMs: 0,
          activeSince: null,
          optionsOverride: null,
          wipCommitCount: 0,
          startedAt: now,
          updatedAt: now,
          completedAt: null,
        };
        env.store.insertRun(run);
        return run;
      };

      // Case 1: Parent thread calls oversight.approve_delivery -> synchronous archive_commit completes, ZERO duplicate completed echo!
      const run1 = seedAwaitingSignoffRun("run_self_echo_1");
      const res1 = (await executeOperatorAction({
        action: "oversight.approve_delivery",
        params: { runId: run1.id, note: "Verified all requirements cleanly." },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as { status: string; commitSha: string | null };
      await env.runtime.flushParentNotifications();

      assert.equal(res1.status, "completed");
      assert.equal(res1.commitSha, "commit_touchpoint3_777");
      const dupCompleted = env.calls.sends.filter((s) =>
        JSON.stringify(s.input).includes("交付完成"),
      );
      assert.equal(
        dupCompleted.length,
        0,
        "No Self-Echo must suppress duplicate completed notice when parent thread synchronously signs off",
      );
      const detail1 = await env.runtime.getRunDetail(run1.id);
      assert.ok(
        detail1.events.some(
          (e) =>
            e.kind === "parent.notify_skipped" &&
            e.message.includes("Suppressed self-echo completed notification"),
        ),
      );

      // Case 2: Workbench UI clicks Approve Delivery (no callerThreadId) -> parent thread DOES receive Touchpoint 3 completed notice!
      const run2 = seedAwaitingSignoffRun("run_ui_signoff_2");
      const res2 = await env.runtime.approveParentDelivery({
        runId: run2.id,
        note: "Signed off in Workbench UI",
        callerSource: "human_ui",
      });
      await env.runtime.flushParentNotifications();

      assert.equal(res2.run.status, "completed");
      const uiCompleted = env.calls.sends.find(
        (s) =>
          s.threadId === "thr_parent_lead" &&
          JSON.stringify(s.input).includes("交付完成") &&
          JSON.stringify(s.input).includes(run2.id),
      );
      assert.ok(uiCompleted, "UI delivery sign-off must still send Touchpoint 3 completed report directive to parent");
      assert.match(JSON.stringify(uiCompleted.input), /Touchpoint 3 — Final User Effect Inspection Report/i);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("routes curated Tech Lead directives across plan revision rounds, clarification triage, parentLeadAutonomy modes, blocked recovery, archived parent fallback, and mention/remediation alignment", async () => {
    const env = createFlowTestEnv();
    try {
      // 1. Path B plan draft -> Round 1 advises pre-audit + auto plan.reject; Round 3 caps auto-reject
      const started = await env.runtime.startRun({
        bbProjectId: "proj_acme",
        changeId: "chg-flow",
        entryMode: "auto",
        originThreadId: "thr_parent_lead",
      });
      const plannerThread1 = started.run.activeThreadId;
      assert.ok(
        plannerThread1,
        `Expected planner thread, got status=${started.run.status} stage=${started.run.stage} reason=${started.run.blockedReason}`,
      );
      await env.runtime.submitPlan({
        runId: started.run.id,
        callerThreadId: plannerThread1,
        plan: {
          summary: "Draft v1",
          waves: [
            {
              waveKey: "w1",
              title: "Slice 1",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              allowedScope: ["src/service.ts"],
              taskItems: ["Implement"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
          ],
        },
      });
      await env.runtime.flushParentNotifications();
      const planNotice1 = JSON.stringify(env.calls.sends.at(-1)?.input ?? "");
      assert.match(planNotice1, /Plan Revision #1/);
      assert.match(planNotice1, /auto-rejection cap: 2 rounds/i);

      // Two rejections -> Round 3 stops looping with plan.reject
      await env.runtime.rejectPlan({ runId: started.run.id, feedback: "Add missing test files to scope" });
      const plannerThread2 = (await env.runtime.getRunDetail(started.run.id)).run.activeThreadId;
      assert.ok(plannerThread2);
      await env.runtime.submitPlan({
        runId: started.run.id,
        callerThreadId: plannerThread2,
        plan: {
          summary: "Draft v2",
          waves: [
            {
              waveKey: "w1",
              title: "Slice 1 v2",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              allowedScope: ["src/service.ts", "test/service.test.ts"],
              taskItems: ["Implement v2"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
          ],
        },
      });
      await env.runtime.rejectPlan({ runId: started.run.id, feedback: "Fix wave tiering" });
      const plannerThread3 = (await env.runtime.getRunDetail(started.run.id)).run.activeThreadId;
      assert.ok(plannerThread3);
      await env.runtime.submitPlan({
        runId: started.run.id,
        callerThreadId: plannerThread3,
        plan: {
          summary: "Draft v3",
          waves: [
            {
              waveKey: "w1",
              title: "Slice 1 v3",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              allowedScope: ["src/service.ts", "test/service.test.ts"],
              taskItems: ["Implement v3"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
          ],
        },
      });
      await env.runtime.flushParentNotifications();
      const planNotice3 = JSON.stringify(env.calls.sends.at(-1)?.input ?? "");
      assert.match(planNotice3, /Plan Revision #3/);
      assert.match(planNotice3, /do NOT loop further with `plan\.reject`/i);

      // 2. Clarification triage instructs checking Touchpoint 1 history before asking user
      await env.runtime.approvePlan({ runId: started.run.id });
      const activeAfterApprove = await env.runtime.getRunDetail(started.run.id);
      const workerThread = activeAfterApprove.run.activeThreadId;
      assert.ok(workerThread);
      // Insert pending clarification on a planning run to inspect directive
      env.store.insertClarification({
        id: "clr_test_1",
        runId: started.run.id,
        stage: "plan",
        question: "Keep legacy v1 fallback?",
        context: "Not mentioned in tasks.md",
        options: [
          { label: "Drop v1", description: "Cleaner", recommended: true },
          { label: "Keep v1", description: "Compat", recommended: false },
        ],
        recommendedOption: "Drop v1",
        status: "pending",
        answer: null,
        decisionClass: "user-approved",
        createdAt: Date.now(),
        answeredAt: null,
      });
      env.store.updateRun({
        ...activeAfterApprove.run,
        status: "waiting_approval",
        lastParentNoticeKey: null,
        updatedAt: Date.now(),
      });
      await env.runtime.pauseRun(started.run.id, "temp");
      env.store.updateRun({
        ...(await env.runtime.getRunDetail(started.run.id)).run,
        status: "waiting_approval",
        lastParentNoticeKey: null,
        updatedAt: Date.now(),
      });
      // Trigger clarification notification by answering nothing -> use runtime pause/advance? Directly trigger via addSettledDecision which calls publishRunUpdate!
      await env.runtime.addSettledDecision({
        runId: started.run.id,
        topic: "Trigger notice",
        decision: "Test",
      });
      await env.runtime.flushParentNotifications();
      const clrNotice = JSON.stringify(env.calls.sends.at(-1)?.input ?? "");
      assert.match(clrNotice, /Touchpoint 1 discussion history/i);
      assert.match(clrNotice, /do NOT re-ask the user/i);
      assert.match(
        clrNotice,
        new RegExp(`bb spec-harness clarify answer ${started.run.id} --id clr_test_1 --answer`),
      );

      // Dismiss clarification, then test amendment directive under autonomous vs conservative
      await env.runtime.dismissClarification({
        runId: started.run.id,
        clarificationId: "clr_test_1",
        note: "Handled",
      });
      const workerThreadAfter = (await env.runtime.getRunDetail(started.run.id)).run.activeThreadId ?? workerThread;
      await env.runtime.proposeAmendment({
        runId: started.run.id,
        callerThreadId: workerThreadAfter,
        targetFile: "tasks.md",
        reason: "Add missed consumer test file to allowedScope",
        proposedChange: "Include test/consumer.test.ts in w1 allowedScope",
        scopeAdditions: ["test/consumer.test.ts"],
      });
      await env.runtime.flushParentNotifications();
      const amdAutonomous = JSON.stringify(env.calls.sends.at(-1)?.input ?? "");
      assert.match(amdAutonomous, /parentLeadAutonomy=autonomous/);
      assert.match(amdAutonomous, /Mechanical \/ Scope-Alignment Amendment/i);

      // Switch to conservative via settings.update and verify amendment directive switches cleanly
      await executeOperatorAction({
        action: "settings.update",
        params: { parentLeadAutonomy: "conservative" },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      env.store.setRunLastParentNoticeKey(started.run.id, null);
      await env.runtime.addSettledDecision({
        runId: started.run.id,
        topic: "Re-emit amendment notice",
        decision: "Conservative check",
      });
      await env.runtime.flushParentNotifications();
      const amdConservative = JSON.stringify(env.calls.sends.at(-1)?.input ?? "");
      assert.match(amdConservative, /parentLeadAutonomy=conservative/);
      assert.match(amdConservative, /await their explicit decision/i);

      // Reject pending amendment first so delivery_signoff branch matches
      const pendingAmds = (await env.runtime.getRunDetail(started.run.id)).amendments.filter(
        (a) => a.status === "pending",
      );
      for (const a of pendingAmds) {
        await env.runtime.decideAmendment({
          runId: started.run.id,
          amendmentId: a.id,
          status: "rejected",
          note: "Clear for archived parent test",
        });
      }
      const parentMock = env.calls.mockThreads.thr_parent_lead;
      assert.ok(parentMock);
      parentMock.archivedAt = Date.now();
      const curRun = (await env.runtime.getRunDetail(started.run.id)).run;
      env.store.updateRun({
        ...curRun,
        stage: "archive_commit",
        status: "waiting_approval",
        parentOversightStatus: "awaiting_delivery_signoff",
        lastParentNoticeKey: null,
        blockedReason: "Waiting on parent.",
        updatedAt: Date.now(),
      });
      await env.runtime.addSettledDecision({
        runId: started.run.id,
        topic: "Archived parent check",
        decision: "Verify fallback",
      });
      await env.runtime.flushParentNotifications();
      const archivedDetail = await env.runtime.getRunDetail(started.run.id);
      assert.match(
        archivedDetail.run.blockedReason ?? "",
        /Origin parent thread was archived or deleted/i,
      );

      // 4. Mention provider & Remediation prompt alignment
      assert.ok(env.calls.mentionProvider);
      const autoMention = await env.calls.mentionProvider.resolve("flow:auto");
      assert.match(autoMention.context, /Touchpoint 1/i);
      assert.match(autoMention.context, /initialPlanDraft: true/);
      const overviewMention = await env.calls.mentionProvider.resolve("overview");
      assert.match(overviewMention.context, /all 61 actions/);

      const remPrompt = buildRemediationPrompt({
        run: archivedDetail.run,
        wave: archivedDetail.waves[0] ?? null,
        findings: [],
        lastGateFailure: null,
        lastDiffGuard: null,
        scopeEnforcementMode: "flexible",
      });
      assert.match(remPrompt, /Nominal Allowed Wave Scope \(3-Tier Flexible Scope/);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("closes Round-1 Review P1-1 & P2-2..P2-7: monotonic safety floor on update_draft/approve, archived plan-draft fallback, conservative & explicit mentions, strict-scope prompts, CLI help parity, and lite advisory simulator", async () => {
    const env = createFlowTestEnv();
    try {
      // P1-1A: auto + high_risk_arch initialPlanDraft CANNOT be downgraded via plan.update_draft OR plan.approve
      const autoHigh = (await executeOperatorAction({
        action: "run.start",
        params: {
          changeId: "chg-flow",
          entryMode: "auto",
          initialPlanDraft: true,
          ephemeralProfile: {
            difficultyTier: "high_risk_arch",
            difficultySignals: ["Auth session invariants", "Schema migration"],
            rationale: "High-risk core change.",
          },
          waves: [
            {
              waveKey: "w1",
              title: "Auth change",
              executionMode: "serial",
              allowedScope: ["src/auth.ts"],
              taskItems: ["Implement auth"],
            },
          ],
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      })) as { runId: string };

      const downgradeAttempt = {
        difficultyTier: "focused" as const,
        difficultySignals: ["Attempted downgrade"],
        rationale: "Trying to weaken safety floor.",
        profileOverrides: {
          track: "lite" as const,
          parallelReviewers: 1,
          parallelIsolation: "in_place" as const,
          efficiency: {
            runWaveVerifyCommands: false,
            outOfScopeReviewMode: "review_panel" as const,
            parentDeliverySignOff: "off" as const,
            parentMilestoneReviewMode: "off" as const,
          },
        },
      };

      await executeOperatorAction({
        action: "plan.update_draft",
        params: { runId: autoHigh.runId, ephemeralProfile: downgradeAttempt },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const afterDraftDowngrade = await env.runtime.getRunDetail(autoHigh.runId);
      assert.equal(afterDraftDowngrade.run.track, "strict");
      assert.equal(afterDraftDowngrade.run.ephemeralProfile?.difficultyTier, "high_risk_arch");
      assert.equal(afterDraftDowngrade.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(afterDraftDowngrade.run.optionsOverride?.parallelIsolation, "worktree");
      assert.equal(afterDraftDowngrade.run.optionsOverride?.enableParallelWorktrees, true);
      assert.equal(afterDraftDowngrade.run.optionsOverride?.efficiency?.runWaveVerifyCommands, true);
      assert.equal(
        afterDraftDowngrade.run.optionsOverride?.efficiency?.outOfScopeReviewMode,
        "per_slice_judge",
      );
      assert.notEqual(afterDraftDowngrade.run.optionsOverride?.efficiency?.parentDeliverySignOff, "off");
      assert.notEqual(
        afterDraftDowngrade.run.optionsOverride?.efficiency?.parentMilestoneReviewMode,
        "off",
      );

      // Same downgrade attempt via plan.approve must also remain pinned
      await executeOperatorAction({
        action: "plan.approve",
        params: { runId: autoHigh.runId, ephemeralProfile: downgradeAttempt },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const afterApproveDowngrade = await env.runtime.getRunDetail(autoHigh.runId);
      assert.equal(afterApproveDowngrade.run.track, "strict");
      assert.equal(afterApproveDowngrade.run.ephemeralProfile?.difficultyTier, "high_risk_arch");
      assert.equal(afterApproveDowngrade.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(afterApproveDowngrade.run.optionsOverride?.parallelIsolation, "worktree");

      // P1-1B: explicit standard + high_risk_arch CANNOT strip Safety Floor by lowering difficultyTier to multi_module
      const explicitStdHigh = await env.runtime.startRun({
        bbProjectId: "proj_acme",
        changeId: "chg-flow",
        entryMode: "explicit",
        track: "standard",
        initialPlanDraft: true,
        ephemeralProfile: {
          difficultyTier: "high_risk_arch",
          difficultySignals: ["Cross-module lock invariant"],
          rationale: "High-risk on explicit standard.",
        },
        waves: [{ waveKey: "w1", title: "Core", taskItems: ["Implement"] }],
      });
      const afterStdDowngrade = await env.runtime.updatePlanDraft({
        runId: explicitStdHigh.run.id,
        callerSource: "agent_tool",
        ephemeralProfile: {
          difficultyTier: "multi_module",
          difficultySignals: ["Downgrade attempt"],
          rationale: "Trying to strip high_risk_arch floor.",
          profileOverrides: {
            parallelReviewers: 1,
            parallelIsolation: "in_place",
            efficiency: {
              runWaveVerifyCommands: false,
              outOfScopeReviewMode: "review_panel",
              parentDeliverySignOff: "off",
              parentMilestoneReviewMode: "off",
            },
          },
        },
      });
      assert.equal(afterStdDowngrade.run.ephemeralProfile?.difficultyTier, "high_risk_arch");
      assert.equal(afterStdDowngrade.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(afterStdDowngrade.run.optionsOverride?.parallelIsolation, "worktree");
      assert.equal(afterStdDowngrade.run.optionsOverride?.efficiency?.runWaveVerifyCommands, true);

      // P1-1C: E3-ratcheted run cannot weaken ratcheted reviewers/sign-off/oversight (including always->non_lite, checkpoint->advisory)
      // via EITHER sanitizeAndClampEphemeralProfile OR runtime `run.update_options` / `efficiencyPreset: "fast"`!
      const ratchetedCheck = sanitizeAndClampEphemeralProfile({
        input: {
          difficultyTier: "focused",
          difficultySignals: ["Re-evaluating"],
          rationale: "Attempt to drop ratcheted controls.",
          profileOverrides: {
            parallelReviewers: 1,
            efficiency: {
              parentDeliverySignOff: "non_lite",
              parentMilestoneReviewMode: "advisory",
            },
          },
        },
        source: "parent_chat",
        entryMode: "auto",
        currentTrack: "lite",
        existingOptionsOverride: {
          parallelReviewers: 2,
          parallelIsolation: "worktree",
          efficiency: {
            parentDeliverySignOff: "always",
            parentMilestoneReviewMode: "checkpoint",
            outOfScopeReviewMode: "per_slice_judge",
            simplifyPolicy: "always",
          },
        },
        existingProfile: {
          source: "parent_chat",
          difficultyTier: "focused",
          difficultySignals: ["2 files"],
          rationale: "Initially focused.",
          recommendedDirectEdit: false,
          profileOverrides: { track: "lite", parallelReviewers: 2 },
          floorClamps: [],
          ratchets: [
            {
              id: "r1",
              trigger: "diff_size_exceeded",
              reason: "9 files changed",
              appliedChanges: ["parallelReviewers 1 -> 2"],
              triggeredAt: Date.now(),
            },
          ],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        allowTrackChange: true,
        now: Date.now(),
      });
      assert.equal(ratchetedCheck.mergedOptionsOverride?.parallelReviewers, 2);
      assert.equal(ratchetedCheck.mergedOptionsOverride?.parallelIsolation, "worktree");
      assert.equal(ratchetedCheck.mergedOptionsOverride?.efficiency?.parentDeliverySignOff, "always");
      assert.equal(
        ratchetedCheck.mergedOptionsOverride?.efficiency?.parentMilestoneReviewMode,
        "checkpoint",
      );
      assert.equal(ratchetedCheck.mergedOptionsOverride?.efficiency?.simplifyPolicy, "always");

      // Also verify `run.update_options` (direct overrides + `efficiencyPreset: "fast"`) cannot strip E3 ratchets!
      const ratchetedRun = await env.runtime.startRun({
        bbProjectId: "proj_acme",
        changeId: "chg-flow",
        entryMode: "auto",
        initialPlanDraft: true,
        ephemeralProfile: {
          difficultyTier: "focused",
          difficultySignals: ["2 files"],
          rationale: "Focused run later upgraded by E3 ratchet.",
        },
        waves: [{ waveKey: "w1", title: "Slice", taskItems: ["Implement"] }],
      });
      env.store.updateRun({
        ...ratchetedRun.run,
        ephemeralProfile: {
          ...(ratchetedRun.run.ephemeralProfile ?? {
            source: "parent_chat",
            difficultyTier: "focused",
            difficultySignals: ["2 files"],
            rationale: "Focused",
            recommendedDirectEdit: false,
            profileOverrides: {},
            floorClamps: [],
            ratchets: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }),
          ratchets: [
            {
              id: "rat_p0",
              trigger: "p0_finding_detected",
              reason: "P0 found in review",
              appliedChanges: ["parallelReviewers -> 2", "parallelIsolation -> worktree"],
              triggeredAt: Date.now(),
            },
          ],
        },
        optionsOverride: {
          parallelReviewers: 2,
          parallelIsolation: "worktree",
          enableParallelWorktrees: true,
          efficiency: {
            parentDeliverySignOff: "always",
            parentMilestoneReviewMode: "checkpoint",
            outOfScopeReviewMode: "per_slice_judge",
            reviewReverifyPanelMode: "full_panel",
          },
        },
        updatedAt: Date.now(),
      });
      await executeOperatorAction({
        action: "run.update_options",
        params: {
          runId: ratchetedRun.run.id,
          efficiencyPreset: "fast",
          parallelReviewers: 1,
          parallelIsolation: "in_place",
          efficiency: {
            parentDeliverySignOff: "non_lite",
            parentMilestoneReviewMode: "advisory",
          },
        },
        ctx: {
          bb: env.bb,
          runtime: env.runtime,
          threadId: "thr_parent_lead",
          projectId: "proj_acme",
          allowNoThread: false,
        },
      });
      const afterFastPreset = await env.runtime.getRunDetail(ratchetedRun.run.id);
      assert.equal(afterFastPreset.run.optionsOverride?.parallelReviewers, 2);
      assert.equal(afterFastPreset.run.optionsOverride?.parallelIsolation, "worktree");
      assert.equal(
        afterFastPreset.run.optionsOverride?.efficiency?.parentDeliverySignOff,
        "always",
      );
      assert.equal(
        afterFastPreset.run.optionsOverride?.efficiency?.parentMilestoneReviewMode,
        "checkpoint",
      );
      assert.equal(
        afterFastPreset.run.optionsOverride?.efficiency?.outOfScopeReviewMode,
        "per_slice_judge",
      );
      assert.equal(
        afterFastPreset.run.optionsOverride?.efficiency?.reviewReverifyPanelMode,
        "full_panel",
      );

      // P2-2: Archived origin parent thread updates blockedReason even for non-oversight plan:draft waiting_approval
      const parentMock = env.calls.mockThreads.thr_parent_lead;
      assert.ok(parentMock);
      const draftWithArchivedParent = await env.runtime.startRun({
        bbProjectId: "proj_acme",
        changeId: "chg-flow",
        entryMode: "auto",
        initialPlanDraft: true,
        originThreadId: "thr_parent_lead",
        callerThreadId: "thr_parent_lead",
        waves: [{ waveKey: "w1", title: "Draft wave", taskItems: ["Do work"] }],
      });
      await env.runtime.flushParentNotifications();
      // Now parent thread gets archived, and an external draft update triggers milestone notice
      parentMock.archivedAt = Date.now();
      await env.runtime.updatePlanDraft({
        runId: draftWithArchivedParent.run.id,
        summary: "Updated while parent archived",
        callerSource: "human_ui",
      });
      await env.runtime.flushParentNotifications();
      const refreshedArchivedDraft = await env.runtime.getRunDetail(draftWithArchivedParent.run.id);
      assert.match(
        refreshedArchivedDraft.run.blockedReason ?? "",
        /Origin parent thread was archived or deleted/i,
      );
      parentMock.archivedAt = null;

      // P2-3: mention-provider reflects conservative autonomy AND gates explicit strict/lite Path A directives
      assert.ok(env.calls.mentionProvider);
      env.store.saveSettings({
        ...env.store.getSettings(),
        parentLeadAutonomy: "conservative",
        defaultEntryMode: "explicit",
        defaultTrack: "strict",
      });
      const existingProj = env.store.getProject("git:acme-app");
      assert.ok(existingProj);
      env.store.upsertProject({
        ...existingProj,
        defaultEntryMode: "explicit",
        defaultTrack: "strict",
      });

      const autoConservative = await env.calls.mentionProvider.resolve("flow:auto");
      assert.match(autoConservative.context, /parentLeadAutonomy: conservative/);
      assert.match(autoConservative.context, /ALWAYS escalate ALL Spec Amendments/i);

      const strictFlow = await env.calls.mentionProvider.resolve("flow:strict");
      assert.match(strictFlow.context, /forbids `skipPlan` \/ `initialPlanDraft`/i);

      const strictChange = await env.calls.mentionProvider.resolve("change:proj_acme:chg-flow");
      assert.match(strictChange.context, /forbids `skipPlan` \/ `initialPlanDraft`/i);
      assert.match(strictChange.context, /ALWAYS escalate ALL Spec Amendments/i);

      // P2-5: Strict scope enforcement parity across warm-fix prompt, managed instructions, and playbooks
      const firstWave = refreshedArchivedDraft.waves[0];
      assert.ok(firstWave);
      const strictWarm = buildWarmWorkerFixPrompt({
        run: refreshedArchivedDraft.run,
        wave: firstWave,
        attemptNumber: 1,
        maxAttempts: 2,
        fastGateFailure: null,
        diffGuardFailure: null,
        scopeEnforcementMode: "strict",
      });
      assert.match(strictWarm, /strict Allowed File Scope/i);
      assert.doesNotMatch(strictWarm, /outOfScopeJustifications/);

      const strictManaged = buildManagedThreadInstructions({
        run: { ...refreshedArchivedDraft.run, stage: "waves" },
        wave: refreshedArchivedDraft.waves[0] ?? null,
        openBlockingCount: 0,
        pendingAmendmentsCount: 0,
        scopeEnforcementMode: "strict",
        builtInPlaybook: getBuiltInStagePlaybook("waves", true),
      });
      assert.match(strictManaged, /Scope Enforcement Mode: strict/);
      assert.match(strictManaged, /Under `strict`/);

      // P2-1 Round 2: strict scope parity across plan prompt, remediation playbook, and read-only scope_judge
      const strictPlanPrompt = buildPlanPrompt({
        run: refreshedArchivedDraft.run,
        existingWaves: refreshedArchivedDraft.waves,
        scopeEnforcementMode: "strict",
      });
      assert.match(strictPlanPrompt, /Scope Enforcement Mode: strict/);
      assert.match(strictPlanPrompt, /STRICT SCOPE ENFORCEMENT ACTIVE/);

      const remPlaybook = getBuiltInStagePlaybook("remediation", true);
      assert.ok(remPlaybook);
      assert.match(remPlaybook.content, /Reserve `spec_harness_propose_amendment` for: \(a\)/);
      assert.doesNotMatch(
        remPlaybook.content,
        /Call `spec_harness_propose_amendment` ONLY if the root cause is an actual contradiction/,
      );

      const scopeJudgeInstructions = buildManagedThreadInstructions({
        run: { ...refreshedArchivedDraft.run, stage: "waves" },
        wave: refreshedArchivedDraft.waves[0] ?? null,
        openBlockingCount: 0,
        pendingAmendmentsCount: 0,
        scopeEnforcementMode: "strict",
        role: "scope_judge",
      });
      assert.doesNotMatch(scopeJudgeInstructions, /spec_harness_propose_amendment/);

      // P2-6 + P2-4: CLI `call --help` dynamically matches OPERATOR_ACTIONS.length (61) AND `clarify answer <runId> --id <clarId>` parses cleanly
      assert.ok(env.calls.cliHandler);
      const callHelpRes = await env.calls.cliHandler.run(["call", "--help"], {
        threadId: "thr_parent_lead",
        projectId: "proj_acme",
      });
      assert.equal(callHelpRes.exitCode, 0);
      assert.match(
        callHelpRes.stdout ?? "",
        new RegExp(`all ${OPERATOR_ACTIONS.length} backend capabilities`),
      );
      assert.doesNotMatch(callHelpRes.stdout ?? "", /all 52 backend capabilities/);

      const clrHelpRes = await env.calls.cliHandler.run(["clarify", "answer", "--help"], {
        threadId: "thr_parent_lead",
        projectId: "proj_acme",
      });
      assert.equal(clrHelpRes.exitCode, 0);
      assert.match(clrHelpRes.stdout ?? "", /--id/);
      assert.match(clrHelpRes.stdout ?? "", /--answer/);

      // P2-7: Pipeline simulator reflects track-agnostic advisory on lite track
      const liteBalancedSim = buildSimulatedFlow({
        efficiency: EFFICIENCY_PRESETS.balanced,
        track: "lite",
        scenario: "happy",
      });
      assert.ok(
        liteBalancedSim.nodes.some((n) => n.id === "parent_milestone"),
        "Lite track with balanced advisory mode must display risk-triggered advisory node matching runtime",
      );
      const liteFastSim = buildSimulatedFlow({
        efficiency: EFFICIENCY_PRESETS.fast,
        track: "lite",
        scenario: "happy",
      });
      assert.ok(!liteFastSim.nodes.some((n) => n.id === "parent_milestone"));
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });
});
