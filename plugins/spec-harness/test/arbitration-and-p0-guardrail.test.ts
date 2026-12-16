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
  });
});
