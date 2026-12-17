import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildSimulatedFlow } from "../lib/pipeline-simulator.ts";
import {
  DEFAULT_GLOBAL_SETTINGS,
  EFFICIENCY_PRESETS,
  type GlobalSettings,
} from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import { applyReviewVerdict } from "../server/findings.ts";
import { executeOperatorAction } from "../server/operator-actions.ts";
import {
  buildDiffReviewPrompt,
  buildIncrementalReverifyPrompt,
} from "../server/prompts.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

function createArbitrationTestEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  let fingerprintHash = "fp_clean_v1";
  let spawnCounter = 0;
  const sends: Array<Record<string, unknown>> = [];
  const spawns: Array<Record<string, unknown>> = [];
  const threadStatusById: Record<string, string> = {
    thr_origin_main: "idle",
  };

  const bb = {
    storage: {
      database: () => db,
      migrate: () => {},
    },
    events: {
      on: () => {},
    },
    realtime: {
      publish: () => {},
    },
    agents: {
      configure: () => {},
      registerTool: () => {},
    },
    rpc: {
      register: () => {},
    },
    cli: {
      register: () => {},
    },
    hosts: {
      experimental_client: () => ({
        experimental_onSignal: () => () => {},
        async call(method: string, input: Record<string, unknown> = {}) {
          switch (method) {
            case "resolveProjectWorkspace":
            case "inspectWorkspace":
              return {
                cwd: "/repos/acme-app",
                isGit: true,
                normalizedRemote: "github.com/example/acme-app",
                commonDir: "/repos/acme-app/.git",
                headSha: "sha_base_0001",
                branch: "main",
                branchName: "main",
                openspecDetected: true,
                openspecCliAvailable: true,
                openspecRoot: "/tmp/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
              };
            case "listLocalOpenSpecChanges":
            case "listOpenSpecChanges":
              return {
                openspecExists: true,
                openspecRoot: "/tmp/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
                changes: [
                  {
                    id: "arb-change",
                    title: "Arbitration Test Change",
                    path: "/tmp/specs/acme-app/openspec/changes/arb-change",
                    source: "local",
                    hasProposal: true,
                    hasDesign: true,
                    hasSpecs: false,
                    hasTasks: true,
                    tasksTotal: 1,
                    tasksCompleted: 0,
                    taskItems: ["Implement feature"],
                  },
                ],
              };
            case "listHoldouts":
              return { slots: [] };
            case "captureTreeFingerprint":
              return {
                isGit: true,
                branch: "main",
                headSha: "sha_base_0001",
                statusHash: fingerprintHash,
                diffHash: fingerprintHash,
                combinedHash: fingerprintHash,
                dirtyCount: 0,
                capturedAt: Date.now(),
              };
            case "createCheckpoint":
              return {
                ok: true,
                headSha: "sha_base_0001",
                stashTreeSha: "stash_tree_1",
                branchName: "main",
                untrackedFiles: [],
                untrackedHashes: {},
                error: null,
              };
            case "runGates":
              return {
                kind: String(input.kind ?? "fast"),
                passed: true,
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results: [],
                ranAt: Date.now(),
              };
            case "scanAntiGoodhart":
              return {
                passed: true,
                scannedFiles: 1,
                violations: [],
                ranAt: Date.now(),
              };
            case "readDiff":
              return {
                baseSha: "sha_base_0001",
                headSha: "sha_base_0001",
                stat: "src/app.ts | 10 ++++\n",
                statusShort: " M src/app.ts",
                unifiedDiff: "diff --git a/src/app.ts b/src/app.ts\n+const ok = true;\n",
                truncated: false,
                changedFiles: ["src/app.ts"],
                deletedFiles: [],
                untrackedFiles: [],
                addedLines: 10,
                deletedLines: 0,
                baseRefInvalid: false,
                lineMetricsIncomplete: false,
              };
            case "validateOpenSpec":
            case "archiveOpenSpec":
              return {
                passed: true,
                exitCode: 0,
                output: "Archived cleanly",
                openspecRoot: "/tmp/specs/acme-app/openspec",
                archivePath: "/tmp/specs/acme-app/openspec/changes/archive/arb-change",
                isExternalSpec: true,
              };
            case "checkCommitReady":
              return { ok: true, error: null };
            case "localCommit":
              return {
                ok: true,
                commitSha: "sha_commit_done1",
                squashed: false,
                error: null,
              };
            default:
              return {};
          }
        },
      }),
    },
    sdk: {
      hosts: {
        list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }],
      },
      projects: {
        list: async () => [
          {
            id: "proj_sample01",
            name: "acme-app",
            sources: [{ isDefault: true, hostId: "host_local", path: "/repos/acme-app" }],
          },
        ],
        get: async () => ({
          id: "proj_sample01",
          name: "acme-app",
          gitRemoteUrl: "https://github.com/example/acme-app.git",
          sources: [{ isDefault: true, hostId: "host_local", path: "/repos/acme-app" }],
        }),
      },
      environments: {
        list: async () => [
          {
            id: "env_1",
            projectId: "proj_sample01",
            hostId: "host_local",
            path: "/repos/acme-app",
          },
        ],
        get: async () => ({
          id: "env_1",
          projectId: "proj_sample01",
          hostId: "host_local",
          path: "/repos/acme-app",
        }),
      },
      providers: {
        list: async () => [],
      },
      threads: {
        spawn: async (args: Record<string, unknown>) => {
          spawnCounter += 1;
          const id = `thr_spawn_${spawnCounter}`;
          threadStatusById[id] = "idle";
          spawns.push({ id, ...args });
          return { id, status: "active", updatedAt: Date.now() };
        },
        get: async (args: { threadId: string }) => ({
          id: args.threadId,
          status: threadStatusById[args.threadId] ?? "idle",
          updatedAt: Date.now(),
          projectId: "proj_sample01",
          originKind: null,
          deletedAt: null,
          archivedAt: null,
          parentThreadId: null,
          sourceThreadId: null,
        }),
        getPluginMetadata: async () => null,
        experimental_listAncestors: async (args: { threadIds: string[] }) => ({
          threads: args.threadIds.map((tid) => ({ threadId: tid, ancestorIds: [] })),
        }),
        send: async (args: Record<string, unknown>) => {
          sends.push(args);
          return { ok: true };
        },
        stop: async () => ({ ok: true }),
        experimental_headState: async () => ({}),
      },
    },
  } as unknown as BbPluginApi;

  const settings: GlobalSettings = {
    ...DEFAULT_GLOBAL_SETTINGS,
    p0WaiverPolicy: "human_ui_only",
    bindOriginParentThread: true,
    parentMilestoneNotifications: "milestones",
    cascades: {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker: [
        {
          id: "cand_worker_1",
          providerId: "pi",
          model: "model-worker-a",
          reasoningLevel: "high",
          permissionMode: "full",
          enabled: true,
        },
      ],
      diff_review: [
        {
          id: "cand_rev_1",
          providerId: "anthropic",
          model: "claude-sonnet-4",
          reasoningLevel: "high",
          permissionMode: "auto",
          enabled: true,
        },
        {
          id: "cand_rev_2",
          providerId: "google",
          model: "gemini-2.5-pro",
          reasoningLevel: "high",
          permissionMode: "auto",
          enabled: true,
        },
      ],
      remediation: [
        {
          id: "cand_rem_1",
          providerId: "pi",
          model: "model-rem-a",
          reasoningLevel: "high",
          permissionMode: "full",
          enabled: true,
        },
      ],
    },
  };
  store.saveSettings(settings);

  const runtime = createSpecHarnessRuntime({
    bb,
    store,
    parentNoticeRetryDelayMs: 5,
  });

  return {
    bb,
    store,
    runtime,
    sends,
    spawns,
    setFingerprint: (next: string) => {
      fingerprintHash = next;
    },
  };
}

describe("Review Single-Round Arbitration & P0 Waiver Guardrail", () => {
  it("supports remediation dispute (max 1), uphold -> forced fix, waive -> Settled Decision + clean-tree fast pass, and dirty-tree zero-trust gate", async () => {
    const env = createArbitrationTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);

    // 1. Submit wave -> enters review (lite = 1 reviewer)
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Implemented feature cleanly.",
    });
    assert.equal(afterWave.run.stage, "review");
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);

    // 2. Reviewer raises 2 open P1 findings -> routes to remediation
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "Found two P1 items.",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "src/app.ts",
            line: 12,
            title: "Missing null guard on input",
            detail: "input can be null at line 12",
            fix: "Add null check",
          },
          {
            severity: "P1",
            dimension: "spec",
            file: "src/app.ts",
            line: 25,
            title: "Async return instead of sync",
            detail: "Expected sync call",
            fix: "Make sync",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterReview.run.stage, "remediation");
    assert.equal(afterReview.run.status, "waiting_agent");
    const remThread = afterReview.run.activeThreadId;
    assert.ok(remThread);
    const [f1, f2] = afterReview.findings;
    assert.ok(f1 && f2);

    // 3. Remediation disputes f1 with substantive evidence -> pauses waiting_approval & notifies parent
    const disputed = await env.runtime.disputeFinding({
      runId,
      callerThreadId: remThread,
      findingId: f1.id,
      category: "false_positive",
      evidence: "src/app.ts:4 validates input via Zod z.string().min(1) before line 12.",
      rebuttal: "Null cannot reach line 12 on any caller path.",
    });
    assert.equal(disputed.disputeStatus, "disputed");
    assert.equal(disputed.disputeCount, 1);
    await env.runtime.flushParentNotifications();

    const parentNotice = env.sends.find((s) => s.threadId === "thr_origin_main");
    assert.ok(parentNotice, "Parent thread should be woken for single-round arbitration");
    const detailDisputed = await env.runtime.getRunDetail(runId);
    assert.equal(detailDisputed.run.status, "waiting_approval");

    // 4. resumeRun / advanceRun CANNOT bypass pending arbitration
    await assert.rejects(
      () => env.runtime.resumeRun(runId),
      /finding arbitration or P0 waiver confirmation is pending/i,
    );
    await assert.rejects(
      () => env.runtime.advanceRun(runId),
      /finding arbitration or P0 waiver confirmation is pending/i,
    );

    // 5. Operator upholds f1 -> locks out 2nd dispute and wakes Remediation
    const afterUphold = await env.runtime.upholdFinding({
      runId,
      findingId: f1.id,
      guidance: "Add explicit defensive check because helper is exported directly.",
      callerSource: "agent_tool",
    });
    assert.equal(afterUphold.run.status, "waiting_agent");
    const f1Upheld = afterUphold.findings.find((f) => f.id === f1.id);
    assert.equal(f1Upheld?.disputeStatus, "upheld");
    assert.equal(f1Upheld?.disputeCount, 1);

    // 6. Hard single-round cap: disputing f1 a second time MUST fail
    await assert.rejects(
      () =>
        env.runtime.disputeFinding({
          runId,
          callerThreadId: remThread,
          findingId: f1.id,
          category: "false_positive",
          evidence: "Trying to argue a second time with more text here.",
          rebuttal: "Still think it is fine.",
        }),
      /max 1 dispute per finding/i,
    );

    // 7. Waiving f2 via agent tool succeeds for P1, records arbitration Settled Decision,
    // and injects into Review prompts to prevent re-raising
    await env.runtime.disputeFinding({
      runId,
      callerThreadId: remThread,
      findingId: f2.id,
      category: "intentional_design",
      evidence: "Settled architecture uses async I/O to avoid blocking event loop.",
      rebuttal: "Sync I/O violates agreed architecture.",
    });
    const afterWaiveF2 = await env.runtime.waiveFinding({
      runId,
      findingId: f2.id,
      reason: "Confirmed intentional async design decision.",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    const f2Waived = afterWaiveF2.findings.find((f) => f.id === f2.id);
    assert.equal(f2Waived?.status, "waived");
    assert.ok(
      afterWaiveF2.settledDecisions.some(
        (d) => d.source === "arbitration" && d.sourceId === f2.id,
      ),
      "Waiving must persist an arbitration Settled Decision",
    );

    // Verify anti-re-raise injection in BOTH full & incremental review prompts
    const fullPrompt = buildDiffReviewPrompt({
      run: afterWaiveF2.run,
      findings: afterWaiveF2.findings,
      settledDecisions: afterWaiveF2.settledDecisions,
      diffStat: "src/app.ts | 1 +",
      unifiedDiff: "+ok",
      diffTruncated: false,
    });
    assert.match(fullPrompt, /Arbitrated Waivers & Settled Rulings/);
    assert.match(fullPrompt, new RegExp(f2.id));

    const incPrompt = buildIncrementalReverifyPrompt({
      run: afterWaiveF2.run,
      targetRound: 2,
      reuseCount: 1,
      findings: afterWaiveF2.findings,
      deltaStat: "src/app.ts | 1 +",
      deltaUnifiedDiff: "+ok",
      deltaTruncated: false,
      diffRenderMode: "inline",
      deltaChangedFiles: ["src/app.ts"],
      deltaDeletedFiles: [],
      deltaUntrackedFiles: [],
      deltaBaseSha: "sha_base_0001",
      waves: afterWaiveF2.waves,
    });
    assert.match(incPrompt, /Arbitrated Waivers & Settled Rulings/);
    assert.match(incPrompt, new RegExp(f2.id));

    // Reopening f2 cleans up its stale arbitration Settled Decision
    const afterReopen = await env.runtime.reopenFinding({
      runId,
      findingId: f2.id,
      note: "Need to inspect again",
    });
    assert.equal(
      afterReopen.settledDecisions.some((d) => d.sourceId === f2.id),
      false,
    );

    // 8. Dirty-tree Zero-Trust check: if workspace mutated during remediation,
    // waiving all remaining open blocking findings MUST NOT bypass Fast Gate / Diff Guard
    env.setFingerprint("fp_mutated_during_remediation");
    await env.runtime.waiveFinding({
      runId,
      findingId: f1.id,
      reason: "Waived f1 after re-check",
      callerSource: "human_ui",
    });
    await env.runtime.waiveFinding({
      runId,
      findingId: f2.id,
      reason: "Waived f2 after re-check",
      callerSource: "human_ui",
    });
    const afterDirtyWaive = await env.runtime.getRunDetail(runId);
    assert.notEqual(
      afterDirtyWaive.run.status,
      "completed",
      "Dirty workspace must never skip Fast Gate / Diff Guard after waiving findings",
    );
  });

  it("auto-routes split heterogeneous review panels (PASS vs FAIL) to single-round arbitration when split_and_dispute is enabled and fast-passes when waived on clean tree", async () => {
    const env = createArbitrationTestEnv();
    const cur = env.store.getSettings();
    env.store.saveSettings({
      ...cur,
      efficiency: {
        ...EFFICIENCY_PRESETS.fast,
        reviewArbitrationMode: "split_and_dispute",
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "standard",
      skipPlan: true,
      originThreadId: "thr_origin_main",
      optionsOverride: { parallelReviewers: 2 },
      waves: [
        {
          waveKey: "w1",
          title: "Single slice",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Implement"],
          allowedScope: ["src/app.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
        },
      ],
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    assert.equal(afterWave.run.stage, "review");
    assert.equal(afterWave.reviewVotes.length, 2);

    const [slot0, slot1] = afterWave.reviewVotes;
    assert.ok(slot0 && slot1);

    // Slot 0 votes PASS, Slot 1 votes FAIL with 1 P1 -> Split panel!
    await env.runtime.submitReview({
      runId,
      callerThreadId: slot0.threadId,
      verdict: { verdict: "pass", summary: "Looks solid.", findings: [], closures: [] },
    });
    const afterSplit = await env.runtime.submitReview({
      runId,
      callerThreadId: slot1.threadId,
      verdict: {
        verdict: "fail",
        summary: "Stylistic worry raised as P1.",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "src/app.ts",
            line: 5,
            title: "Prefer helper extraction",
            detail: "Could split function",
            fix: "Extract helper",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterSplit.run.stage, "review");
    assert.equal(afterSplit.run.status, "waiting_approval");
    assert.equal(afterSplit.run.reviewRound, 1);
    const splitFinding = afterSplit.findings[0];
    assert.ok(splitFinding);
    assert.equal(splitFinding.disputeStatus, "disputed");
    assert.equal(splitFinding.disputeCategory, "panel_split");

    // Waiving the split finding on unchanged clean tree immediately completes review -> archive -> completed
    const afterArbitratedPass = await env.runtime.waiveFinding({
      runId,
      findingId: splitFinding.id,
      reason: "Reviewer #1 confirmed clean; pure style preference.",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    assert.equal(afterArbitratedPass.run.status, "completed");
    assert.equal(afterArbitratedPass.run.reviewRound, 1, "Must not double-count reviewRound");
  });

  it("enforces tamper-proof P0 waiver guardrail (human_ui_only blocks AI direct waive, approve_p0_waiver, and policy downgrade; human UI approves cleanly)", async () => {
    const env = createArbitrationTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "Critical security flaw.",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/auth.ts",
            line: 42,
            title: "Auth token check bypassed on empty header",
            detail: "Empty header skips verification.",
            fix: "Fail closed on empty header.",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterReview.run.stage, "remediation");
    const p0Finding = afterReview.findings[0];
    assert.ok(p0Finding);
    assert.equal(p0Finding.severity, "P0");

    // 1. AI parent thread tries to weaken p0WaiverPolicy via settings.update -> MUST BE DENIED
    await assert.rejects(
      () =>
        executeOperatorAction({
          action: "settings.update",
          params: { p0WaiverPolicy: "ui_or_explicit_chat" },
          ctx: {
            bb: env.bb,
            runtime: env.runtime,
            threadId: "thr_origin_main",
            projectId: "proj_sample01",
            allowNoThread: false,
          },
        }),
      /Cannot weaken p0WaiverPolicy/i,
    );

    // 2. AI parent thread calls finding.waive on P0 -> INTERCEPTED into pending_p0_waiver (still open!)
    const waiveRes = (await executeOperatorAction({
      action: "finding.waive",
      params: {
        runId,
        findingId: p0Finding.id,
        reason: "Upstream proxy enforces header presence.",
        humanConfirmed: true,
      },
      ctx: {
        bb: env.bb,
        runtime: env.runtime,
        threadId: "thr_origin_main",
        projectId: "proj_sample01",
        allowNoThread: false,
      },
    })) as Record<string, unknown>;
    assert.equal(waiveRes.pendingHumanApproval, true);
    const interceptedDetail = await env.runtime.getRunDetail(runId);
    assert.equal(interceptedDetail.run.status, "waiting_approval");
    assert.equal(interceptedDetail.findings[0]?.status, "open");
    assert.equal(interceptedDetail.findings[0]?.disputeStatus, "pending_p0_waiver");

    // 3. AI thread tries to self-approve via finding.approve_p0_waiver -> DENIED
    await assert.rejects(
      () =>
        executeOperatorAction({
          action: "finding.approve_p0_waiver",
          params: {
            runId,
            findingId: p0Finding.id,
            humanConfirmed: true,
          },
          ctx: {
            bb: env.bb,
            runtime: env.runtime,
            threadId: "thr_origin_main",
            projectId: "proj_sample01",
            allowNoThread: false,
          },
        }),
      /Unauthorized caller/i,
    );

    // 4. Human UI rejects P0 waiver -> upholds P0 and wakes Remediation!
    const afterReject = await env.runtime.rejectP0Waiver({
      runId,
      findingId: p0Finding.id,
      guidance: "Never rely only on upstream proxy; add local fail-closed check.",
      callerSource: "human_ui",
    });
    assert.equal(afterReject.run.status, "waiting_agent");
    assert.equal(afterReject.findings[0]?.disputeStatus, "upheld");

    // 5. Re-request P0 waiver and approve from Human UI -> succeeds and fast-passes on clean tree!
    await env.runtime.waiveFinding({
      runId,
      findingId: p0Finding.id,
      reason: "Verified defense-in-depth at gateway.",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    const afterHumanApprove = await env.runtime.approveP0Waiver({
      runId,
      findingId: p0Finding.id,
      note: "Human security sign-off confirmed.",
      callerSource: "human_ui",
    });
    assert.equal(afterHumanApprove.findings[0]?.status, "waived");
    assert.equal(afterHumanApprove.run.status, "completed");
  });

  it("computes accurate dynamic pipeline simulator nodes across presets, tracks, and scenarios", () => {
    const balancedStrict = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.balanced,
      track: "strict",
      scenario: "happy",
    });
    assert.equal(
      balancedStrict.nodes.find((n) => n.id === "preflight")?.skipped,
      true,
      "balanced merges preflight into plan on strict",
    );

    const auditStrict = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.strict_audit,
      track: "strict",
      scenario: "gate_fail",
    });
    assert.equal(
      auditStrict.nodes.find((n) => n.id === "preflight")?.skipped,
      false,
      "strict_audit runs separate preflight",
    );
    assert.match(
      auditStrict.nodes.find((n) => n.id === "gate_recovery")?.label ?? "",
      /冷修复/,
    );

    const fastSplit = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.fast,
      track: "standard",
      scenario: "dispute",
    });
    assert.ok(
      fastSplit.nodes.some((n) => n.id === "split_arb"),
      "fast preset uses split_and_dispute direct arbitration node",
    );

    const auditNoArb = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.strict_audit,
      track: "standard",
      scenario: "dispute",
    });
    assert.ok(
      auditNoArb.nodes.some((n) => n.id === "no_arb"),
      "strict_audit disables arbitration in simulator",
    );

    const p0Sim = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.balanced,
      track: "standard",
      scenario: "p0_waiver",
      p0WaiverPolicy: "human_ui_only",
    });
    assert.ok(p0Sim.nodes.some((n) => n.id === "p0_guard"));
    assert.equal(p0Sim.humanStops, 2);

    // P2-5: in_place parallel isolation disables warm worker fix and reflects higher thread cost
    const worktreeGateFail = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.balanced,
      track: "standard",
      scenario: "gate_fail",
      parallelIsolation: "worktree",
    });
    const inPlaceGateFail = buildSimulatedFlow({
      efficiency: EFFICIENCY_PRESETS.balanced,
      track: "standard",
      scenario: "gate_fail",
      parallelIsolation: "in_place",
    });
    assert.match(
      worktreeGateFail.nodes.find((n) => n.id === "gate_recovery")?.label ?? "",
      /热修/,
    );
    assert.match(
      inPlaceGateFail.nodes.find((n) => n.id === "gate_recovery")?.label ?? "",
      /冷修复/,
    );
    assert.equal(
      inPlaceGateFail.estimatedThreads,
      worktreeGateFail.estimatedThreads + 1,
    );

    // Main-spine + hanging-branch topology assertions
    assert.equal(
      balancedStrict.ghostBranches.length,
      2,
      "happy scenario exposes clickable ghost branch hints for gate_fail and review",
    );
    const gateRecoveryNode = worktreeGateFail.nodes.find((n) => n.id === "gate_recovery");
    assert.equal(gateRecoveryNode?.lane, "branch");
    assert.equal(gateRecoveryNode?.anchorId, "host_gate");
    assert.equal(worktreeGateFail.ghostBranches.length, 0);

    const splitArbNode = fastSplit.nodes.find((n) => n.id === "split_arb");
    assert.equal(splitArbNode?.lane, "branch");
    assert.equal(splitArbNode?.anchorId, "review");

    const p0GuardNode = p0Sim.nodes.find((n) => n.id === "p0_guard");
    assert.equal(p0GuardNode?.lane, "branch");
    assert.equal(p0GuardNode?.anchorId, "review");
  });

  it("blocks handleTurnFailed, switchNextModel, retryFailedWave, and submitWave while pending arbitration or P0 waiver awaits approval (P0-1)", async () => {
    const env = createArbitrationTestEnv();
    const cur = env.store.getSettings();
    env.store.saveSettings({
      ...cur,
      cascades: {
        ...cur.cascades,
        remediation: [
          ...cur.cascades.remediation,
          {
            id: "cand_rem_2",
            providerId: "anthropic",
            model: "claude-sonnet-4",
            reasoningLevel: "high",
            permissionMode: "full",
            enabled: true,
          },
        ],
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "Critical P0 issue",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/app.ts",
            line: 10,
            title: "Missing auth check",
            detail: "Endpoint lacks auth check",
            fix: "Enforce auth middleware",
          },
        ],
        closures: [],
      },
    });
    const remThread = afterReview.run.activeThreadId;
    const p0 = afterReview.findings[0];
    assert.ok(remThread && p0);

    // Trigger pending_p0_waiver -> waiting_approval
    await env.runtime.waiveFinding({
      runId,
      findingId: p0.id,
      reason: "Attempting AI P0 waiver",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    const beforeSpawns = env.spawns.length;

    // 1. handleTurnFailed MUST be ignored while waiting_approval / pending finding
    await env.runtime.handleTurnFailed({
      threadId: remThread,
      attemptNumber: 1,
      inputAccepted: true,
      errorMessage: "429 rate limit exceeded",
      sourceEvent: "turn.failed",
    });
    const afterFailedTurn = await env.runtime.getRunDetail(runId);
    assert.equal(afterFailedTurn.run.status, "waiting_approval");
    assert.equal(env.spawns.length, beforeSpawns, "Must not failover during pending P0 waiver");
    assert.equal(afterFailedTurn.findings[0]?.disputeStatus, "pending_p0_waiver");

    // 2. switchNextModel MUST throw
    await assert.rejects(
      () => env.runtime.switchNextModel({ runId }),
      /awaiting approval or pending finding arbitration/i,
    );

    // 3. submitWave MUST throw while waiting_approval AND even if status were tampered back to waiting_agent
    await assert.rejects(
      () =>
        env.runtime.submitWave({
          runId,
          callerThreadId: remThread,
          summary: "Sneaky submit while P0 pending",
        }),
      /waiting_approval|awaiting approval or pending finding arbitration/i,
    );
    const curRun = env.store.getRun(runId);
    assert.ok(curRun);
    env.store.updateRun({ ...curRun, status: "waiting_agent" });
    await assert.rejects(
      () =>
        env.runtime.submitWave({
          runId,
          callerThreadId: remThread,
          summary: "Sneaky submit with tampered status while P0 pending",
        }),
      /awaiting approval or pending finding arbitration/i,
    );
    env.store.updateRun({ ...curRun, status: "waiting_approval" });

    // 4. retryFailedWave MUST throw even if a wave is marked failed
    const wave = afterFailedTurn.waves[0];
    assert.ok(wave);
    env.store.upsertWave({ ...wave, status: "failed" });
    await assert.rejects(
      () => env.runtime.retryFailedWave({ runId, waveId: wave.id }),
      /awaiting approval or pending finding arbitration/i,
    );
  });

  it("revokes AI waiver & settled decision when a waived P1 finding escalates to P0, and guards pending closures (P0-2 & P2-8)", async () => {
    const env = createArbitrationTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "Found P1 issue",
        findings: [
          {
            severity: "P1",
            dimension: "security",
            file: "src/auth.ts",
            line: 20,
            title: "Token validation edge case",
            detail: "Empty token branch not handled",
            fix: "Reject empty token",
          },
        ],
        closures: [],
      },
    });
    const p1 = afterReview.findings[0];
    assert.ok(p1);

    // AI waives P1 (allowed for P1) -> records arbitration settled decision
    // Mutate tree first so waiving does not fast-pass directly to completed
    env.setFingerprint("fp_edited_v2");
    await env.runtime.waiveFinding({
      runId,
      findingId: p1.id,
      reason: "Initially believed unreachable.",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    const afterWaive = await env.runtime.getRunDetail(runId);
    const waivedRec = afterWaive.findings[0];
    assert.equal(waivedRec?.status, "waived");
    assert.equal(
      afterWaive.settledDecisions.some((d) => d.source === "arbitration" && d.sourceId === p1.id),
      true,
    );

    // Same-severity P1 re-raise preserves anti-re-raise waiver (remains waived, 0 open blocking)
    const sameSev = applyReviewVerdict({
      runId,
      reviewRound: 2,
      existing: afterWaive.findings,
      now: Date.now(),
      verdict: {
        verdict: "pass",
        summary: "Re-raised same P1 note",
        findings: [
          {
            findingId: p1.id,
            severity: "P1",
            dimension: "security",
            file: "src/auth.ts",
            line: 20,
            title: "Token validation edge case",
            detail: "Still P1",
            fix: "Reject empty token",
          },
        ],
        closures: [],
      },
    });
    assert.equal(sameSev.effectivePassed, true);
    assert.equal(sameSev.openBlockingCount, 0);
    assert.equal(sameSev.upserts[0]?.status, "waived");
    assert.equal(sameSev.revokedWaiverIds.length, 0);

    // Escalated P0 re-raise via real runtime submitReview MUST revoke waiver + delete settled decision!
    const remThread = afterWaive.run.activeThreadId;
    assert.ok(remThread);
    const backToReview = await env.runtime.submitWave({
      runId,
      callerThreadId: remThread,
      summary: "Submitted updated wave",
    });
    assert.equal(backToReview.run.stage, "review");
    const reviewThread2 = backToReview.run.activeThreadId;
    assert.ok(reviewThread2);

    const afterEscalated = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread2,
      verdict: {
        verdict: "fail",
        summary: "Escalated to P0 auth bypass!",
        findings: [
          {
            findingId: p1.id,
            severity: "P0",
            dimension: "security",
            file: "src/auth.ts",
            line: 20,
            title: "Token validation edge case",
            detail: "Exploitable auth bypass confirmed",
            fix: "Fail closed immediately",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterEscalated.run.stage, "remediation");
    const escalated = afterEscalated.findings.find((f) => f.id === p1.id);
    assert.ok(escalated);
    assert.equal(escalated.status, "open");
    assert.equal(escalated.severity, "P0");
    assert.equal(escalated.maxSeverity, "P0");
    assert.equal(escalated.arbitrationNote, null);
    assert.equal(
      afterEscalated.settledDecisions.some((d) => d.sourceId === p1.id),
      false,
      "Stale arbitration settled decision must be revoked on severity escalation",
    );

    // P2-8: applyReviewVerdict rejects closure on pending finding & clears disputeStatus on upheld closure
    const disputedFixture = {
      ...escalated,
      disputeStatus: "pending_p0_waiver" as const,
      pendingWaiverReason: "pending",
    };
    const rejectPendingClose = applyReviewVerdict({
      runId,
      reviewRound: 3,
      existing: [disputedFixture],
      now: Date.now(),
      verdict: {
        verdict: "pass",
        summary: "Tried closing pending finding",
        findings: [],
        closures: [{ findingId: disputedFixture.id, proof: "Fixed at line 20" }],
      },
    });
    assert.equal(rejectPendingClose.effectivePassed, false);
    assert.equal(rejectPendingClose.rejectedClosures.length, 1);

    const upheldFixture = {
      ...escalated,
      disputeStatus: "upheld" as const,
      pendingWaiverReason: null,
    };
    const validClose = applyReviewVerdict({
      runId,
      reviewRound: 3,
      existing: [upheldFixture],
      now: Date.now(),
      verdict: {
        verdict: "pass",
        summary: "Properly fixed upheld finding",
        findings: [],
        closures: [{ findingId: upheldFixture.id, proof: "Verified fix at src/auth.ts:20" }],
      },
    });
    assert.equal(validClose.effectivePassed, true);
    assert.equal(validClose.upserts[0]?.status, "fixed");
    assert.equal(validClose.upserts[0]?.disputeStatus, "none");
  });

  it("blocks CLI callers without threadId from weakening p0WaiverPolicy or approving/waiving P0 under human_ui_only (P1-1) and rejects waiving non-open findings (P1-2)", async () => {
    const env = createArbitrationTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "P0 bug",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/app.ts",
            line: 8,
            title: "SQL injection",
            detail: "Unsanitized query",
            fix: "Parameterize query",
          },
        ],
        closures: [],
      },
    });
    const p0 = afterReview.findings[0];
    assert.ok(p0);

    // P1-1a: CLI with NO threadId (simulating `env -u BB_THREAD_ID`) CANNOT weaken p0WaiverPolicy
    await assert.rejects(
      () =>
        executeOperatorAction({
          action: "settings.update",
          params: { p0WaiverPolicy: "ui_or_explicit_chat" },
          ctx: {
            bb: env.bb,
            runtime: env.runtime,
            threadId: null,
            projectId: "proj_sample01",
            allowNoThread: true,
          },
        }),
      /Cannot weaken p0WaiverPolicy/i,
    );

    // P1-1b: CLI with NO threadId calling finding.waive on P0 is STILL intercepted into pending_p0_waiver
    const cliWaiveRes = (await executeOperatorAction({
      action: "finding.waive",
      params: {
        runId,
        findingId: p0.id,
        reason: "Trying CLI bypass without BB_THREAD_ID",
        humanConfirmed: true,
      },
      ctx: {
        bb: env.bb,
        runtime: env.runtime,
        threadId: null,
        projectId: "proj_sample01",
        allowNoThread: true,
      },
    })) as Record<string, unknown>;
    assert.equal(cliWaiveRes.pendingHumanApproval, true);
    const afterCliWaive = await env.runtime.getRunDetail(runId);
    assert.equal(afterCliWaive.findings[0]?.status, "open");
    assert.equal(afterCliWaive.findings[0]?.disputeStatus, "pending_p0_waiver");

    // P1-1c: CLI with NO threadId calling finding.approve_p0_waiver is STILL rejected under human_ui_only
    await assert.rejects(
      () =>
        executeOperatorAction({
          action: "finding.approve_p0_waiver",
          params: {
            runId,
            findingId: p0.id,
            humanConfirmed: true,
          },
          ctx: {
            bb: env.bb,
            runtime: env.runtime,
            threadId: null,
            projectId: "proj_sample01",
            allowNoThread: true,
          },
        }),
      /Unauthorized caller/i,
    );

    // P1-2: Waiving or approving/rejecting a non-open (fixed) P0 finding MUST throw and never enter waiting_approval
    const cliFinding = afterCliWaive.findings[0];
    const runRec = env.store.getRun(runId);
    assert.ok(cliFinding && runRec);
    env.store.upsertFindings([{ ...cliFinding, status: "fixed", disputeStatus: "none" }]);
    env.store.updateRun({ ...runRec, status: "waiting_agent", blockedReason: null });

    await assert.rejects(
      () =>
        env.runtime.waiveFinding({
          runId,
          findingId: p0.id,
          reason: "Try waiving already-fixed P0",
          callerSource: "agent_tool",
          callerThreadId: "thr_origin_main",
        }),
      /already "fixed" and cannot be waived/i,
    );
    const afterRejectedWaive = await env.runtime.getRunDetail(runId);
    assert.equal(afterRejectedWaive.run.status, "waiting_agent");
    assert.equal(afterRejectedWaive.findings[0]?.disputeStatus, "none");

    await assert.rejects(
      () =>
        env.runtime.approveP0Waiver({
          runId,
          findingId: p0.id,
          callerSource: "human_ui",
        }),
      /already "fixed"/i,
    );
  });

  it("clears all arbitration fields on reopenFinding, preserves non-arbitration settled decisions, and unblocks wedged waiting_approval (P1-3)", async () => {
    const env = createArbitrationTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "lite",
      originThreadId: "thr_origin_main",
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const reviewThread = afterWave.run.activeThreadId;
    assert.ok(reviewThread);
    const afterReview = await env.runtime.submitReview({
      runId,
      callerThreadId: reviewThread,
      verdict: {
        verdict: "fail",
        summary: "P0 bug",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/app.ts",
            line: 5,
            title: "Missing CSRF check",
            detail: "No CSRF token check",
            fix: "Add CSRF verification",
          },
        ],
        closures: [],
      },
    });
    const p0 = afterReview.findings[0];
    const remThread = afterReview.run.activeThreadId;
    assert.ok(p0 && remThread);

    // Insert an unrelated operator settled decision with same sourceId to verify source='arbitration' scoping
    env.store.insertSettledDecision({
      id: "dec_op_keep",
      runId,
      topic: "Operator note",
      decision: "Keep this non-arbitration decision",
      rationale: "Operator",
      source: "operator",
      sourceId: p0.id,
      decisionClass: "user-directed",
      createdAt: Date.now(),
    });

    await env.runtime.disputeFinding({
      runId,
      callerThreadId: remThread,
      findingId: p0.id,
      category: "false_positive",
      evidence: "src/csrf.ts:12 enforces CSRF token globally on all POST handlers.",
      rebuttal: "Global middleware covers this route.",
    });
    await env.runtime.waiveFinding({
      runId,
      findingId: p0.id,
      reason: "Middleware verified.",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    const pendingDetail = await env.runtime.getRunDetail(runId);
    assert.equal(pendingDetail.run.status, "waiting_approval");
    assert.equal(pendingDetail.findings[0]?.disputeStatus, "pending_p0_waiver");

    // Reopen the pending_p0_waiver finding -> clears ALL arbitration fields & wakes run out of waiting_approval
    const afterReopen = await env.runtime.reopenFinding({
      runId,
      findingId: p0.id,
      note: "Resetting for fresh investigation",
    });
    const reopened = afterReopen.findings[0];
    assert.equal(reopened?.status, "open");
    assert.equal(reopened?.disputeStatus, "none");
    assert.equal(reopened?.disputeCategory, null);
    assert.equal(reopened?.disputeEvidence, null);
    assert.equal(reopened?.disputeRebuttal, null);
    assert.equal(reopened?.arbitrationNote, null);
    assert.equal(reopened?.pendingWaiverReason, null);
    assert.equal(
      afterReopen.run.status,
      "waiting_agent",
      "Reopening the sole pending finding must advance run out of waiting_approval",
    );
    assert.equal(
      afterReopen.settledDecisions.some((d) => d.id === "dec_op_keep"),
      true,
      "deleteSettledDecisionBySourceId must not delete non-arbitration settled decisions",
    );
  });

  it("fails closed when reviewPreFingerprint is null during split-panel arbitration pass (P1-4)", async () => {
    const env = createArbitrationTestEnv();
    const cur = env.store.getSettings();
    env.store.saveSettings({
      ...cur,
      efficiency: {
        ...EFFICIENCY_PRESETS.fast,
        reviewArbitrationMode: "split_and_dispute",
      },
    });
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "standard",
      skipPlan: true,
      originThreadId: "thr_origin_main",
      optionsOverride: { parallelReviewers: 2 },
      waves: [
        {
          waveKey: "w1",
          title: "Slice",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Build"],
          allowedScope: ["src/app.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
        },
      ],
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const [slot0, slot1] = afterWave.reviewVotes;
    assert.ok(slot0 && slot1);

    await env.runtime.submitReview({
      runId,
      callerThreadId: slot0.threadId,
      verdict: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
    });
    const afterSplit = await env.runtime.submitReview({
      runId,
      callerThreadId: slot1.threadId,
      verdict: {
        verdict: "fail",
        summary: "Minor P1",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "src/app.ts",
            line: 2,
            title: "Naming nit",
            detail: "Rename variable",
            fix: "Rename",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterSplit.run.status, "waiting_approval");
    const splitFinding = afterSplit.findings[0];
    assert.ok(splitFinding);

    // Simulate missing pre-review fingerprint (e.g., host capture failed at dispatch)
    env.store.updateRun({ ...afterSplit.run, reviewPreFingerprint: null });

    const afterWaive = await env.runtime.waiveFinding({
      runId,
      findingId: splitFinding.id,
      reason: "Confirmed false positive",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
    });
    assert.equal(afterWaive.run.status, "blocked", "Missing reviewPreFingerprint must fail closed");
    assert.match(afterWaive.run.blockedReason ?? "", /tree changed during read-only review/i);
  });

  it("refreshes run.blockedReason on partial pending approval resolution (P1-5) and formats ui_or_explicit_chat parent notice dynamically (P2-6)", async () => {
    const env = createArbitrationTestEnv();
    const cur = env.store.getSettings();
    env.store.saveSettings({
      ...cur,
      p0WaiverPolicy: "ui_or_explicit_chat",
      efficiency: {
        ...EFFICIENCY_PRESETS.fast,
        reviewArbitrationMode: "split_and_dispute",
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "arb-change",
      track: "standard",
      skipPlan: true,
      originThreadId: "thr_origin_main",
      optionsOverride: { parallelReviewers: 2 },
      waves: [
        {
          waveKey: "w1",
          title: "Slice",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Build"],
          allowedScope: ["src/app.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
        },
      ],
    });
    const runId = started.run.id;
    const waveThread = started.run.activeThreadId;
    assert.ok(waveThread);
    const afterWave = await env.runtime.submitWave({
      runId,
      callerThreadId: waveThread,
      summary: "Done",
    });
    const [slot0, slot1] = afterWave.reviewVotes;
    assert.ok(slot0 && slot1);

    await env.runtime.submitReview({
      runId,
      callerThreadId: slot0.threadId,
      verdict: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
    });
    const afterSplit = await env.runtime.submitReview({
      runId,
      callerThreadId: slot1.threadId,
      verdict: {
        verdict: "fail",
        summary: "Two issues",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/app.ts",
            line: 10,
            title: "P0 issue",
            detail: "P0 detail",
            fix: "Fix P0",
          },
          {
            severity: "P1",
            dimension: "code",
            file: "src/app.ts",
            line: 20,
            title: "P1 issue",
            detail: "P1 detail",
            fix: "Fix P1",
          },
        ],
        closures: [],
      },
    });
    const fP0 = afterSplit.findings.find((f) => f.severity === "P0");
    const fP1 = afterSplit.findings.find((f) => f.severity === "P1");
    assert.ok(fP0 && fP1);

    // 1. Request P0 waiver without humanConfirmed -> pending_p0_waiver + ui_or_explicit_chat parent notice
    env.sends.length = 0;
    await env.runtime.waiveFinding({
      runId,
      findingId: fP0.id,
      reason: "Awaiting user confirmation in chat",
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
      humanConfirmed: false,
    });
    await env.runtime.flushParentNotifications();

    const p0Notice = env.sends.find((s) => s.threadId === "thr_origin_main");
    const serializedNotice = JSON.stringify(p0Notice ?? {});
    assert.match(serializedNotice, /ui_or_explicit_chat/);
    assert.match(serializedNotice, /humanConfirmed: true/);
    assert.doesNotMatch(serializedNotice, /`human_ui_only`/);

    // 2. Approve fP0 while fP1 is STILL disputed -> blockedReason MUST refresh from fP0 to fP1!
    const afterApproveP0 = await env.runtime.approveP0Waiver({
      runId,
      findingId: fP0.id,
      callerSource: "agent_tool",
      callerThreadId: "thr_origin_main",
      humanConfirmed: true,
    });
    assert.equal(afterApproveP0.run.status, "waiting_approval");
    assert.match(afterApproveP0.run.blockedReason ?? "", new RegExp(fP1.id));
    assert.doesNotMatch(afterApproveP0.run.blockedReason ?? "", new RegExp(fP0.id));
  });
});
