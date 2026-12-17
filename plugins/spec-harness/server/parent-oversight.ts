import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SPEC_HARNESS_RUN_CHANNEL } from "../lib/realtime-channels.ts";
import {
  type BudgetConfig,
  type EfficiencyConfig,
  type FindingRecord,
  type GlobalSettings,
  type ParentLeadAutonomyMode,
  type RunOptionsOverride,
  type RunRecord,
  type SettledDecisionRecord,
  type WaveRecord,
  resolveEffectiveEfficiency,
} from "../lib/schemas.ts";
import type { SpecHarnessStore } from "./db.ts";
import { HANDOFF_CLIFF_WARNING_THRESHOLD } from "./ephemeral-workflow.ts";
import { hasBlockingFindings, listBlockingFindings } from "./findings.ts";
import { computeActiveDurationMs, computePremiseHash } from "./state-machine.ts";
import { deriveRunNextHint } from "./tool-io.ts";

export interface ParentOversightDeps {
  readonly bb: BbPluginApi;
  readonly store: SpecHarnessStore;
  readonly parentNoticeRetryBaseMs: number;
  readonly withRunLock: <T>(runId: string, fn: () => Promise<T>) => Promise<T>;
  readonly resolveEffectiveBudget: (
    base: BudgetConfig,
    override?: RunOptionsOverride | null,
  ) => BudgetConfig;
}

export function hasPendingParentOversight(
  run: Pick<RunRecord, "parentOversightStatus"> | null | undefined,
): boolean {
  return (
    run?.parentOversightStatus === "awaiting_milestone_review" ||
    run?.parentOversightStatus === "awaiting_delivery_signoff"
  );
}

export function buildCompactArchitecturalDigestLines(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly findings: readonly FindingRecord[];
  readonly settledDecisions: readonly SettledDecisionRecord[];
  readonly includeDeliveryDetails?: boolean;
}): string[] {
  const { run, waves, findings, settledDecisions, includeDeliveryDetails = false } = params;
  const passedWaves = waves.filter((w) => w.status === "passed");
  const lines: string[] = [
    `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\` | Stage: \`${run.stage}\``,
    `- Waves Passed: ${passedWaves.length}/${waves.length}${run.reviewRound > 0 ? ` | Review Rounds: ${run.reviewRound}` : ""}`,
  ];
  for (const w of waves.slice(0, 8)) {
    const key = w.waveKey || `w${w.seq}`;
    const oosCount = w.outOfScopeJustifications?.length ?? 0;
    const warnRules = Array.from(
      new Set(
        (w.diffGuard?.violations ?? [])
          .filter((v) => v.severity === "warn")
          .map((v) => v.ruleId),
      ),
    );
    const tags: string[] = [];
    if (oosCount > 0) tags.push(`oos=${oosCount}`);
    if (w.scopeJudgeStatus && w.scopeJudgeStatus !== "none") {
      tags.push(`judge=${w.scopeJudgeStatus}`);
    }
    if (warnRules.length > 0) tags.push(`warn=${warnRules.join(",")}`);
    const brief = w.summary ? ` — ${w.summary.replace(/\s+/g, " ").slice(0, 120)}` : "";
    lines.push(
      `  - \`${key}\` [${w.status}${tags.length ? ` | ${tags.join(" · ")}` : ""}]${brief}`,
    );
  }

  const declaredEdits = waves.flatMap((w) =>
    (w.outOfScopeJustifications ?? []).map((j) => ({
      waveKey: w.waveKey || `w${w.seq}`,
      ...j,
    })),
  );
  if (declaredEdits.length > 0) {
    lines.push(`- Declared Out-of-Scope Architectural Edits (${declaredEdits.length}):`);
    for (const item of declaredEdits.slice(0, 8)) {
      lines.push(
        `  - [${item.waveKey}/${item.category}] \`${item.file}\`: ${item.reason.slice(0, 140)}`,
      );
    }
    if (declaredEdits.length > 8) {
      lines.push(`  - ... (+${declaredEdits.length - 8} more)`);
    }
  }

  const typeEscapes = waves.flatMap((w) =>
    (w.diffGuard?.violations ?? [])
      .filter((v) => v.ruleId === "type-escape-added")
      .map((v) => `${v.file}${v.line ? `:${v.line}` : ""}`),
  );
  if (typeEscapes.length > 0) {
    lines.push(
      `- Type-Escape Signals (\`as unknown as\` / \`as any\`): ${Array.from(new Set(typeEscapes)).slice(0, 6).join(", ")}`,
    );
  }

  const otherWarns = waves.flatMap((w) =>
    (w.diffGuard?.violations ?? []).filter(
      (v) => v.severity === "warn" && v.ruleId !== "type-escape-added",
    ),
  );
  if (otherWarns.length > 0) {
    const countsByRule = new Map<string, number>();
    const locsByRule = new Map<string, string[]>();
    for (const v of otherWarns) {
      countsByRule.set(v.ruleId, (countsByRule.get(v.ruleId) ?? 0) + 1);
      const loc = `${v.file}${v.line ? `:${v.line}` : ""}`;
      const list = locsByRule.get(v.ruleId) ?? [];
      if (!list.includes(loc)) list.push(loc);
      locsByRule.set(v.ruleId, list);
    }
    const summaryParts = Array.from(countsByRule.entries())
      .slice(0, 6)
      .map(([ruleId, count]) => {
        const locs = locsByRule.get(ruleId) ?? [];
        const locPreview =
          locs.slice(0, 3).join(", ") + (locs.length > 3 ? ", ..." : "");
        return `${ruleId}×${count}${locPreview ? ` (${locPreview})` : ""}`;
      });
    lines.push(`- Automated Audit Signals (${otherWarns.length}): ${summaryParts.join(" | ")}`);
  }

  const focus = run.parentReviewFocus ?? [];
  if (focus.length > 0) {
    lines.push(
      `- Active Architectural Focus (${focus.length}): ${focus.slice(0, 4).join(" ; ").slice(0, 260)}`,
    );
  }

  if (includeDeliveryDetails) {
    const openBlocking = listBlockingFindings(findings).length;
    const waivedCount = findings.filter((f) => f.status === "waived").length;
    const fixedCount = findings.filter((f) => f.status === "fixed").length;
    lines.push(
      `- Findings: open P0/P1=${openBlocking} | fixed=${fixedCount} | waived=${waivedCount} | Settled Decisions=${settledDecisions.length}`,
    );
    if (run.milestoneGate) {
      lines.push(
        `- Milestone Gate: ${run.milestoneGate.passed && !run.milestoneGate.treeTampered ? "PASSED" : "FAILED"} (${run.milestoneGate.results.length} check(s))`,
      );
    }
  }
  return lines;
}

export function shouldPauseForMilestoneOversight(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly eff: EfficiencyConfig;
  readonly settings: GlobalSettings;
}): boolean {
  const { run, waves, eff, settings } = params;
  if (!run.originThreadId) return false;
  if (settings.parentMilestoneNotifications === "off") return false;
  if (eff.parentMilestoneReviewMode !== "checkpoint") return false;
  if (run.track === "lite") return false;
  if (run.reviewRound > 0) return false;
  if (run.stage !== "review" && run.stage !== "holdout_gate") return false;
  if ((run.parentOversightStatus ?? "none") !== "none") return false;
  return waves.length > 0 && waves.every((w) => w.status === "passed");
}

export function shouldPauseForDeliverySignOff(params: {
  readonly run: RunRecord;
  readonly findings: readonly FindingRecord[];
  readonly eff: EfficiencyConfig;
  readonly settings?: GlobalSettings;
}): boolean {
  const { run, findings, eff } = params;
  // Delivery sign-off is decoupled from parent notification channel & originThreadId:
  // disabling notifications silences alerts, and unbound runs pause for Workbench/CLI sign-off.
  if (run.stage !== "archive_commit") return false;
  if (hasBlockingFindings(findings)) return false;
  if (run.parentOversightStatus === "delivery_approved") return false;
  if (eff.parentDeliverySignOff === "off") return false;
  if (eff.parentDeliverySignOff === "non_lite" && run.track === "lite") return false;
  return true;
}

export function computePlanDraftNoticeKey(
  run: RunRecord,
  waves: readonly WaveRecord[],
): string {
  const planContentSig = JSON.stringify({
    summary: run.planSummary ?? "",
    ephemeralProfile: run.ephemeralProfile
      ? {
          difficultyTier: run.ephemeralProfile.difficultyTier,
          rationale: run.ephemeralProfile.rationale,
          profileOverrides: run.ephemeralProfile.profileOverrides,
          floorClamps: run.ephemeralProfile.floorClamps,
        }
      : null,
    waves: waves.map((w) => ({
      waveKey: w.waveKey,
      title: w.title,
      executionMode: w.executionMode,
      isolationHint: w.isolationHint ?? "auto",
      workerTier: w.workerTier ?? "standard",
      shapeReason: w.shapeReason ?? null,
      maxConcurrency: w.maxConcurrency,
      dependsOn: w.dependsOn,
      allowedScope: w.allowedScope,
      taskItems: w.taskItems,
      exemplars: w.exemplars,
      negativeCases: w.negativeCases,
      verifyCommands: w.verifyCommands,
    })),
  });
  // True SHA-256 content hash (no premise digit/hex normalization) so numeric/path revisions never collide.
  const planHash = createHash("sha256")
    .update(planContentSig)
    .digest("hex")
    .slice(0, 16);
  return `approval:plan:${planHash}`;
}

export function createParentOversight(deps: ParentOversightDeps) {
  const { bb, store, parentNoticeRetryBaseMs, withRunLock, resolveEffectiveBudget } = deps;

  const inFlightParentNotices = new Set<string>();
  const sentAdvisoryNoticeKeys = new Set<string>();
  const suppressCompletedEchoRunIds = new Set<string>();
  const pendingParentNotifications = new Set<Promise<void>>();
  const activeRetryCancels = new Set<() => void>();
  let disposed = false;

  function sleepCancellable(ms: number): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        activeRetryCancels.delete(cancel);
        resolve(!disposed);
      }, ms);
      timer.unref?.();
      const cancel = () => {
        clearTimeout(timer);
        activeRetryCancels.delete(cancel);
        resolve(false);
      };
      activeRetryCancels.add(cancel);
    });
  }

  function resolveNotificationSenderThreadId(
    run: RunRecord,
    waves: readonly WaveRecord[],
    preferredThreadId?: string | null,
  ): string | null {
    const candidates = [
      preferredThreadId,
      run.activeThreadId,
      waves.find((w) => w.status === "failed" && w.threadId)?.threadId,
      waves.find((w) => w.status === "running" && w.threadId)?.threadId,
      store.getLatestRunThread(run.id)?.threadId,
    ];
    for (const cand of candidates) {
      const clean = cand?.trim() || null;
      if (clean && clean !== run.originThreadId) {
        return clean;
      }
    }
    return null;
  }

  function buildMilestoneParentNotice(run: RunRecord): {
    readonly noticeKey: string;
    readonly kind: "completed" | "waiting_approval" | "blocked";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    const settings = store.getSettings();
    const leadAutonomy: ParentLeadAutonomyMode = settings.parentLeadAutonomy ?? "autonomous";
    const waves = store.listWaves(run.id);
    const findings = store.listFindings(run.id);
    const openBlockingCount = listBlockingFindings(findings).length;
    const pendingClarifications = store
      .listClarifications(run.id)
      .filter((c) => c.status === "pending");
    const pendingAmendments = store
      .listAmendments(run.id)
      .filter((a) => a.status === "pending");
    const pendingP0Waivers = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "pending_p0_waiver",
    );
    const pendingArbitrations = findings.filter(
      (f) => f.status === "open" && f.disputeStatus === "disputed",
    );

    if (run.status === "completed") {
      const noticeKey = `completed:${run.commitSha ?? run.completedAt ?? "done"}`;
      const visibleLines = [
        `[Spec Harness · 交付完成]`,
        `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\``,
        `- Passed Waves: ${waves.filter((w) => w.status === "passed").length}/${waves.length} | Review Rounds: ${run.reviewRound} | Open P0/P1: ${openBlockingCount}`,
        run.commitSha
          ? `- Local Commit: \`${run.commitSha.slice(0, 12)}\` (archived cleanly; never pushed remotely)`
          : "- Archive completed (local commit skipped or clean tree).",
      ];
      return {
        noticeKey,
        kind: "completed",
        visibleText: visibleLines.join("\n"),
        agentInstruction:
          "Spec Harness agent directive (Touchpoint 3 — Final User Effect Inspection Report): Delivery is complete and no further automated action is running. Present a clear, user-facing acceptance report covering: (1) plain-language summary of delivered capabilities/modules, (2) concrete hands-on ways for the user to inspect or verify the live effect (exact commands, routes, or UI interactions), (3) verification backing (passed waves, gates, heterogeneous blind-review convergence, and any remaining P2/caveats), and (4) the local commit SHA (explicitly noting it is local-only and never pushed) — then ask whether the result looks good or if they want to refine or push.",
        senderThreadId: resolveNotificationSenderThreadId(run, waves),
      };
    }

    if (run.status === "waiting_approval") {
      if (pendingP0Waivers.length > 0) {
        const ids = pendingP0Waivers
          .map((f) => f.id)
          .sort()
          .join(",");
        const sigHash = createHash("sha256")
          .update(
            pendingP0Waivers
              .map((f) => `${f.id}:${f.pendingWaiverReason ?? ""}:${f.pendingWaiverAt ?? 0}`)
              .join("|"),
          )
          .digest("hex")
          .slice(0, 12);
        const primary = pendingP0Waivers[0];
        const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
        const visibleLines = [
          `[Spec Harness · P0 豁免待人类确认 (${pendingP0Waivers.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary
            ? `- Finding \`${primary.id}\` (P0/${primary.dimension}${primary.file ? ` @ ${primary.file}${primary.line ? `:${primary.line}` : ""}` : ""}): ${primary.title}`
            : "",
          primary?.detail ? `- Reviewer Defect: ${primary.detail.slice(0, 500)}` : "",
          primary?.disputeEvidence
            ? `- Counter-Evidence: ${primary.disputeEvidence.slice(0, 400)}`
            : "",
          primary?.pendingWaiverReason
            ? `- Proposed Waiver Reason: ${primary.pendingWaiverReason}`
            : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:p0_waiver:${ids}:${sigHash}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction:
            p0Policy === "ui_or_explicit_chat"
              ? "Spec Harness agent directive: P0 waiver guardrail is active (`ui_or_explicit_chat`). Summarize the P0 defect, counter-evidence, and proposed rationale clearly for the user. Only AFTER the user explicitly approves waiving this P0 defect in chat, call `finding.approve_p0_waiver` with `humanConfirmed: true` (or have the user click Approve/Reject in Spec Harness Workbench / Thread Sidebar). If rejected, call `finding.reject_p0_waiver`."
              : "Spec Harness agent directive: P0 waiver guardrail is active (`human_ui_only`). Summarize the P0 defect, counter-evidence, and your recommendation clearly for the user, and direct them to click Approve or Reject in the Spec Harness Workbench or Thread Sidebar. Do NOT attempt to bypass or weaken p0WaiverPolicy.",
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (pendingArbitrations.length > 0) {
        const p0Policy = store.getSettings().p0WaiverPolicy ?? "human_ui_only";
        const ids = pendingArbitrations
          .map((f) => f.id)
          .sort()
          .join(",");
        const sigHash = createHash("sha256")
          .update(
            pendingArbitrations
              .map(
                (f) =>
                  `${f.id}:${f.disputeCategory ?? ""}:${f.disputedAt ?? 0}:${f.disputeEvidence ?? ""}`,
              )
              .join("|"),
          )
          .digest("hex")
          .slice(0, 12);
        const primary = pendingArbitrations[0];
        const isSplit = primary?.disputeCategory === "panel_split";
        const visibleLines = [
          isSplit
            ? `[Spec Harness · 异构双审分歧，待单轮仲裁 (${pendingArbitrations.length})]`
            : `[Spec Harness · Review 误报申诉，待单轮仲裁 (${pendingArbitrations.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary
            ? `- Finding \`${primary.id}\` (${primary.severity}/${primary.dimension}${primary.file ? ` @ ${primary.file}${primary.line ? `:${primary.line}` : ""}` : ""}): ${primary.title}`
            : "",
          primary?.detail ? `- Reviewer Claim: ${primary.detail.slice(0, 500)}` : "",
          primary?.disputeCategory ? `- Dispute Category: \`${primary.disputeCategory}\`` : "",
          primary?.disputeRebuttal ? `- Rebuttal: ${primary.disputeRebuttal.slice(0, 400)}` : "",
          primary?.disputeEvidence ? `- Evidence: ${primary.disputeEvidence.slice(0, 600)}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:arbitration:${ids}:${sigHash}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive: Act as single-round arbitrator using original user intent, Settled Decisions, and real codebase evidence. For each disputed finding: call \`finding.uphold\` (with concrete fix guidance) if the reviewer is right, OR \`finding.waive\` (with evidence-backed rationale) if it is a confirmed false positive / settled design trade-off. Note: current p0WaiverPolicy is \`${p0Policy}\`${p0Policy === "human_ui_only" ? " (waiving P0 automatically creates a human UI confirmation gate rather than taking immediate effect)" : " (waiving P0 requires explicit user confirmation before setting humanConfirmed: true)"}. Do NOT edit repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(
            run,
            waves,
            primary?.disputeByThreadId,
          ),
        };
      }

      if (pendingClarifications.length > 0) {
        const ids = pendingClarifications
          .map((c) => c.id)
          .sort()
          .join(",");
        const primary = pendingClarifications[0];
        const opts = primary
          ? primary.options
              .map(
                (o) =>
                  `  - ${o.label}${o.recommended ? " (Recommended)" : ""}${o.description ? `: ${o.description}` : ""}`,
              )
              .join("\n")
          : "";
        const visibleLines = [
          `[Spec Harness · 需确认需求歧义 (${pendingClarifications.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary ? `- Clarification \`${primary.id}\`: ${primary.question}` : "",
          primary?.context ? `- Context: ${primary.context}` : "",
          opts ? `- Options:\n${opts}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:clarify:${ids}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive (Tech Lead Clarification Triage): First check this parent conversation's Touchpoint 1 discussion history and OpenSpec. (1) If the user ALREADY explicitly decided this question earlier in this thread, answer immediately via \`bb spec-harness clarify answer ${run.id} --id ${primary?.id ?? "<clarificationId>"} --answer "<settled choice>" --json\` or \`spec_harness_call({ action: "clarify.answer", params: { runId: "${run.id}", clarificationId: "${primary?.id ?? "<clarificationId>"}", answer: "<settled choice>", lockAsSettledDecision: true } })\` citing the prior user decision — do NOT re-ask the user. (2) ONLY if this is a genuinely NEW, unaddressed product, UX, external API, or compatibility ambiguity, present the options clearly to the user and submit \`clarify.answer\` after they decide. Do NOT implement repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (pendingAmendments.length > 0) {
        const ids = pendingAmendments
          .map((a) => a.id)
          .sort()
          .join(",");
        const primary = pendingAmendments[0];
        const proposingWave = primary?.waveId
          ? waves.find((w) => w.id === primary.waveId) ?? null
          : null;
        const scopeList = primary?.scopeAdditions?.length
          ? primary.scopeAdditions.join(", ")
          : null;
        const visibleLines = [
          `[Spec Harness · 申请修订 Spec (${pendingAmendments.length})]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          primary ? `- Amendment \`${primary.id}\` on \`${primary.targetFile}\`: ${primary.reason}` : "",
          scopeList
            ? `- Requested Scope Expansion (${primary?.targetWaveKey || proposingWave?.waveKey || "active wave"}): ${scopeList}`
            : "",
          primary?.proposedChange ? `- Proposed Change: ${primary.proposedChange}` : "",
        ].filter(Boolean);
        return {
          noticeKey: `approval:amendment:${ids}`,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction:
            leadAutonomy === "autonomous"
              ? "Spec Harness agent directive (Tech Lead Amendment Triage — parentLeadAutonomy=autonomous): Classify this proposed amendment against the user's settled requirements. (1) Mechanical / Scope-Alignment Amendment (100% consistent with approved requirements, no external behavior/contract change, no requirement cuts, and zero Tier-1 protectedGlobs edits — e.g., adding a missed consumer test file to allowedScope or correcting a stale symbol/path in tasks.md): audit briefly and autonomously call `amendment.approve` (passing `applyScopeAdditions` / `targetWaveKey` and an explicit audit `note`) or `amendment.reject` if invalid, without interrupting the user. (2) Material Requirement / Contract / Scope-Creep Amendment (alters user-visible behavior, compromises settled requirements, expands product scope, or touches protected gates): summarize the trade-off clearly for the user and await their explicit decision before calling `amendment.approve` or `amendment.reject`. Do NOT edit repository code manually in this parent thread."
              : "Spec Harness agent directive (parentLeadAutonomy=conservative): Summarize this proposed spec amendment (and any requested allowedScope expansion) for the user and await their explicit decision, then call `amendment.approve` (optionally passing `applyScopeAdditions` / `targetWaveKey` to atomically expand the wave's allowedScope) or `amendment.reject`. Do NOT edit repository code manually in this parent thread.",
          senderThreadId: resolveNotificationSenderThreadId(
            run,
            waves,
            proposingWave?.threadId,
          ),
        };
      }

      if (run.parentOversightStatus === "awaiting_delivery_signoff") {
        const settledDecisions = store.listSettledDecisions(run.id);
        const digestLines = buildCompactArchitecturalDigestLines({
          run,
          waves,
          findings,
          settledDecisions,
          includeDeliveryDetails: true,
        });
        const sigHash = createHash("sha256")
          .update(
            `${run.reviewRound}:${run.parentOversightUpdatedAt ?? run.updatedAt}:${findings.length}:${(run.parentReviewFocus ?? []).length}`,
          )
          .digest("hex")
          .slice(0, 12);
        return {
          noticeKey: `approval:delivery_signoff:${sigHash}`,
          kind: "waiting_approval",
          visibleText: [
            `[Spec Harness · 主线程最终交付终验待签收]`,
            ...digestLines,
          ].join("\n"),
          agentInstruction: `Spec Harness agent directive (Chief Architect Final Delivery Sign-Off): Blind Review and verification gates have passed. Perform a lightweight final check against the original user requirements and audit checklist (inspect targeted files read-only ONLY if any summary/out-of-scope/type-escape signal looks suspicious; do NOT edit repository files directly). If every requirement was resolved cleanly via proper architecture (no bypassed layers, no mutated read-only check scripts, no unaddressed P0/P1 items), call \`oversight.approve_delivery\` with a brief sign-off \`note\` so Spec Harness archives and creates the local commit. When \`oversight.approve_delivery\` returns \`status: "completed"\` (with \`commitSha\`), Host suppresses any duplicate completion echo — immediately deliver the final **Touchpoint 3 User Effect Inspection Report** in THIS SAME reply (plain-language summary of delivered capabilities, concrete commands/UI steps for the user to inspect the live effect, gate & blind-review summary + any residual P2 caveats, and the local \`commitSha\` noting it is local-only and never pushed; ask if they want to push or refine). If you find any genuine gap or dirty workaround instead, call \`oversight.request_remediation\` with concrete P0/P1 finding(s) to route back into remediation.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (run.parentOversightStatus === "awaiting_milestone_review") {
        const settledDecisions = store.listSettledDecisions(run.id);
        const digestLines = buildCompactArchitecturalDigestLines({
          run,
          waves,
          findings,
          settledDecisions,
          includeDeliveryDetails: false,
        });
        const sigHash = createHash("sha256")
          .update(
            `${run.stage}:${run.parentOversightUpdatedAt ?? run.updatedAt}:${waves.map((w) => `${w.id}:${w.updatedAt}`).join("|")}`,
          )
          .digest("hex")
          .slice(0, 12);
        return {
          noticeKey: `approval:milestone_review:${sigHash}`,
          kind: "waiting_approval",
          visibleText: [
            `[Spec Harness · 主线程里程碑架构复核待放行]`,
            ...digestLines,
          ].join("\n"),
          agentInstruction: `Spec Harness agent directive (Chief Architect Milestone Review): All implementation waves are complete before Blind Review. Review this compact architectural digest (out-of-scope justifications, type-escape warnings, and wave summaries; inspect targeted files read-only only if something looks off — do NOT edit repository code directly). Call \`oversight.approve_milestone\` (optionally passing \`reviewFocus: string[]\` to pin mandatory checks straight into the Blind Review Panel) if architecture is sound, OR call \`oversight.request_remediation\` with concrete P0/P1 finding(s) if you spot a dirty workaround, layer bypass, or weakened read-only check script.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      if (run.stage === "plan" && run.planStatus === "draft") {
        const planNoticeKey = computePlanDraftNoticeKey(run, waves);
        const priorRejections = store.countEventKind(run.id, "plan.rejected");
        const planRevisionRound = priorRejections + 1;
        const waveLines = waves
          .map(
            (w) =>
              `  - \`${w.waveKey || `w${w.seq}`}\` [${w.executionMode}${w.isolationHint && w.isolationHint !== "auto" ? `/${w.isolationHint}` : ""}${w.workerTier === "strong" ? "/strong" : ""}${w.dependsOn.length ? ` after ${w.dependsOn.join(",")}` : ""}]: ${w.title}${w.allowedScope.length ? ` (scope: ${w.allowedScope.join(", ")})` : ""}`,
          )
          .join("\n");
        const ep = run.ephemeralProfile ?? null;
        const epSummaryLine = ep
          ? `- Ephemeral Profile: tier=\`${ep.difficultyTier}\` (${ep.source}) — ${ep.rationale.slice(0, 220)}${ep.floorClamps.length ? ` [Safety Floor clamped: ${ep.floorClamps.join("; ")}]` : ""}`
          : "";
        const visibleLines = [
          `[Spec Harness · Wave DAG 待审批]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Track: \`${run.track}\`${run.entryMode === "auto" ? " (auto)" : ""} | Waves: ${waves.length}${priorRejections > 0 ? ` | Plan Revision: #${planRevisionRound}` : ""}`,
          epSummaryLine,
          run.planSummary ? `- Summary: ${run.planSummary}` : "",
          waveLines ? `- Planned DAG:\n${waveLines}` : "",
        ].filter(Boolean);
        return {
          noticeKey: planNoticeKey,
          kind: "waiting_approval",
          visibleText: visibleLines.join("\n"),
          agentInstruction: `Spec Harness agent directive (Two-Step Tech Lead Pre-Audit -> Touchpoint 2 User Blueprint Approval | Plan Revision #${planRevisionRound}): Step 1 (Critical Pre-Audit BEFORE bothering the user): Audit this Wave DAG, ephemeral workflow profile, and per-wave standard/strong tiering against Touchpoint 1 settled requirements (check 100% requirement coverage, test files & compile-time callers in allowedScope, safe serial/parallel/isolation split, accurate workerTier, and no missing constraints). ${planRevisionRound <= 2 ? "If you spot glaring omissions or structural flaws, autonomously call `plan.reject` with surgical revision feedback BEFORE troubling the user (auto-rejection cap: 2 rounds)." : "You have already reached 2+ planner revisions — do NOT loop further with `plan.reject`; instead craft the clean revised `waves[]` yourself (optionally saving via `plan.update_draft` or applying on `plan.approve`)."} Step 2 (Touchpoint 2 Approval): Once the blueprint passes your audit, present a concise, human-readable Execution Blueprint (what each wave does, parallelism/isolation, model tiering, ephemeral rigor & safety floor, verification gates) plus your audit verdict, and ask the user to approve starting execution. Once approved, call \`plan.approve\` (passing updated \`waves[]\` / \`ephemeralProfile\` directly if tweaked). For draft tweaks without spawning a planner thread, use \`plan.update_draft\` rather than \`plan.reject\`. Do NOT implement repository code manually in this parent thread.`,
          senderThreadId: resolveNotificationSenderThreadId(run, waves),
        };
      }

      const fallbackHash = computePremiseHash(run.stage, run.blockedReason ?? "waiting_approval");
      return {
        noticeKey: `approval:${run.stage}:${fallbackHash}`,
        kind: "waiting_approval",
        visibleText: [
          `[Spec Harness · 需要审批]`,
          `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
          run.blockedReason ? `- Reason: ${run.blockedReason}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        agentInstruction:
          'Spec Harness agent directive: Inspect via `bb spec-harness status` / `spec_harness_call({ action: "status" })` and ask the user how to proceed. Do NOT implement repository code manually in this parent thread.',
        senderThreadId: resolveNotificationSenderThreadId(run, waves),
      };
    }

    if (run.status === "blocked" || run.status === "failed") {
      const failedWaves = waves.filter((w) => w.status === "failed");
      const failedKeys = failedWaves.map((w) => w.waveKey || `w${w.seq}`).join(",");
      const reasonHash = computePremiseHash(
        run.stage,
        `${run.blockedReason ?? run.status}:${failedKeys}`,
      );
      const nextHint = deriveRunNextHint({
        run,
        waves,
        openBlockingCount,
        pendingAmendmentsCount: pendingAmendments.length,
        pendingClarificationsCount: pendingClarifications.length,
        pendingArbitrationsCount: pendingArbitrations.length,
        pendingP0WaiversCount: pendingP0Waivers.length,
      });
      const handoffWarnLine =
        (run.handoffCount ?? 0) >= HANDOFF_CLIFF_WARNING_THRESHOLD
          ? `- Handoff Cliff Warning: ${run.handoffCount} thread hand-offs reached (>= ${HANDOFF_CLIFF_WARNING_THRESHOLD}); prefer diagnosing & replanning (\`wave.replan_slice\`) over blind retries.`
          : "";
      const visibleLines = [
        `[Spec Harness · 运行阻塞 (${run.status})]`,
        `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\``,
        run.blockedReason ? `- Reason: ${run.blockedReason}` : "",
        failedKeys ? `- Failed Wave(s): ${failedKeys}` : "",
        handoffWarnLine,
        run.activeThreadId ? `- Active Stage Thread: @thread:${run.activeThreadId}` : "",
        `- Suggested Next Action: ${nextHint}`,
      ].filter(Boolean);
      return {
        noticeKey: `${run.status}:${run.stage}:${reasonHash}`,
        kind: "blocked",
        visibleText: visibleLines.join("\n"),
        agentInstruction:
          leadAutonomy === "conservative"
            ? "Spec Harness agent directive (parentLeadAutonomy=conservative): Summarize WHY the run blocked and propose candidate recovery actions clearly for the user, then STOP and wait for the user's explicit decision. Do NOT autonomously execute mutating recovery actions (`wave.replan_slice`, `run.resume`, `run.update_options`, `run.switch_model`, `wave.expand_scope`) or modify child threads' `parentNotifications` (`bb thread update --parent-notifications auto`)."
            : "Spec Harness agent directive (Chief Architect First-Line Recovery vs Human Escalation): Diagnose WHY the wave or gate blocked before reacting. (1) Autonomous First-Line Technical Recovery (execute directly without waking the user when safe & non-destructive): if a slice brief was underspecified, mis-scoped, or hit 2-strike / complex-shape failure (and replanCount < 2), execute `wave.replan_slice` (concrete `diagnosis`, revised brief, `workerTier: 'strong'`, or `splitIntoWaves` into 2–3 slices); if a worker took an architectural shortcut or weakened gates, file concrete defects via `oversight.request_remediation` or pin checks via `oversight.add_focus`; if a model/provider is failing or rate-limited, call `run.switch_model`; if a wave merely missed a non-protected file, call `wave.expand_scope`; if a transient issue cleared, call `run.resume`. Prefer per-run `run.update_options` over mutating global settings (for non-budget tuning only). (2) Escalate to Human ONLY when: repeated autonomous recovery still fails, a hard budget/round cap (`maxReviewRounds` / `maxDurationMin` / `maxTokens`) is reached, destructive action is needed (`run.rollback`, `run.delete`, `wave.cleanup(force: true)`), dirty integration git state requires human choice (e.g., uncommitted tracked edits), or external credentials/host tooling are broken. Hard Redlines: (i) When a hard budget/round limit is hit, MUST escalate to the user — NEVER call `run.update_options` on your own to raise budget/round ceilings; (ii) Perform lightweight diagnosis only — NEVER write large probe scripts or repeatedly run full test suites in high-context parent thread (delegate deep investigation to managed `remediation` or lightweight one-shot child threads); (iii) NEVER run `bb thread update --parent-notifications auto` to bypass plugin milestone deduplication, and never bypass Spec Harness gates manually.",
        senderThreadId: resolveNotificationSenderThreadId(
          run,
          waves,
          failedWaves[0]?.threadId,
        ),
      };
    }

    return null;
  }

  function buildProgressHeartbeatNotice(
    run: RunRecord,
    settings: GlobalSettings,
    now: number,
  ): {
    readonly noticeKey: string;
    readonly kind: "progress";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    const intervalMin = settings.parentProgressHeartbeatMin ?? 0;
    if (intervalMin <= 0) return null;
    if (run.status !== "running" && run.status !== "waiting_agent") return null;
    const lastBeat = run.lastParentProgressAt ?? run.startedAt;
    if (now - lastBeat < intervalMin * 60_000) return null;

    const waves = store.listWaves(run.id);
    const passedCount = waves.filter((w) => w.status === "passed").length;
    const runningKeys = waves
      .filter((w) => w.status === "running")
      .map((w) => w.waveKey || `w${w.seq}`);
    const effBudget = resolveEffectiveBudget(settings.budget, run.optionsOverride);
    const activeMin = Math.floor(computeActiveDurationMs(run, now) / 60_000);
    const visibleText = [
      `[Spec Harness · 进度心跳]`,
      `- Run: \`${run.id}\` | Change: \`${run.changeId}\` | Stage: \`${run.stage}\` | Waves: ${passedCount}/${waves.length}${runningKeys.length ? ` (running: ${runningKeys.join(", ")})` : ""} | Active: ${activeMin}m/${effBudget.maxDurationMin}m`,
    ].join("\n");
    return {
      noticeKey: `progress:${run.stage}:${passedCount}:${Math.floor(now / 60_000)}`,
      kind: "progress",
      visibleText,
      agentInstruction:
        "Spec Harness agent directive (progress heartbeat only): Reply with at most ONE short progress line acknowledging the run is advancing normally, then stop and return to idle immediately. Do NOT call any tools or modify settings.",
      senderThreadId: resolveNotificationSenderThreadId(run, waves),
    };
  }

  function buildAdvisoryOversightNotice(
    run: RunRecord,
    reason: string,
    settings: GlobalSettings,
  ): {
    readonly noticeKey: string;
    readonly kind: "advisory";
    readonly visibleText: string;
    readonly agentInstruction: string;
    readonly senderThreadId: string | null;
  } | null {
    if (run.status !== "running" && run.status !== "waiting_agent") return null;
    const project = store.getProject(run.projectKey);
    const eff = resolveEffectiveEfficiency(
      settings.efficiency,
      project?.efficiencyOverride,
      run.optionsOverride?.efficiency,
    );
    if (eff.parentMilestoneReviewMode !== "advisory") return null;

    const waves = store.listWaves(run.id);
    if (waves.length === 0) return null;

    const hasWaveRiskSignal = (w: WaveRecord): boolean =>
      (w.outOfScopeJustifications?.length ?? 0) > 0 ||
      Boolean(
        w.diffGuard?.violations.some(
          (v) => v.severity === "warn" && v.ruleId !== "out-of-scope-justified",
        ),
      ) ||
      w.scopeJudgeStatus === "approved" ||
      w.scopeJudgeStatus === "rejected" ||
      (w.replanCount ?? 0) > 0;

    // Risk-Signal-Only Advisory: stay 100% silent on clean runs with zero risk signals;
    // only wake the parent thread for non-blocking architectural check-ins when a wave actually
    // exhibited declared out-of-scope edits, Diff Guard warnings, scope judge review, or replanning.
    const isPreReviewTransition =
      reason === "stage.transition" &&
      run.reviewRound === 0 &&
      (run.stage === "review" || run.stage === "holdout_gate") &&
      waves.every((w) => w.status === "passed") &&
      waves.some(hasWaveRiskSignal);

    const riskyMergedWaves =
      reason === "wave.merged"
        ? waves.filter(
            (w) => w.status === "passed" && w.mergeStatus === "merged" && hasWaveRiskSignal(w),
          )
        : [];

    if (!isPreReviewTransition && riskyMergedWaves.length === 0) return null;

    const sig = isPreReviewTransition
      ? `pre_review:${waves.map((w) => `${w.id}:${w.updatedAt}`).join(",")}`
      : `wave_risk:${riskyMergedWaves.map((w) => `${w.id}:${w.updatedAt}`).join(",")}`;
    const noticeKey = `advisory:${run.id}:${createHash("sha256").update(sig).digest("hex").slice(0, 12)}`;
    if (sentAdvisoryNoticeKeys.has(noticeKey)) return null;

    const findings = store.listFindings(run.id);
    const settledDecisions = store.listSettledDecisions(run.id);
    const digestLines = buildCompactArchitecturalDigestLines({
      run,
      waves: isPreReviewTransition ? waves : riskyMergedWaves,
      findings,
      settledDecisions,
      includeDeliveryDetails: false,
    });
    const title = isPreReviewTransition
      ? "[Spec Harness · 架构巡检简报（全波次已完工，正在进入盲审）]"
      : "[Spec Harness · 架构巡检简报（含越界申报或类型逃逸信号）]";

    return {
      noticeKey,
      kind: "advisory",
      visibleText: [title, ...digestLines].join("\n"),
      agentInstruction: `Spec Harness agent directive (Non-Blocking Architectural Check-in): The pipeline is NOT paused. Quickly sanity-check this compact architectural digest against original intent & layering standards. If everything looks clean, reply with at most ONE short line and return to idle immediately. ONLY if you spot an architectural shortcut (e.g., raw SQL bypassing DB repositories, mutated read-only check scripts, or unjustified type escapes), call \`oversight.add_focus\` to pin mandatory checks straight into the Blind Review Panel, or \`oversight.request_remediation\` to file blocking P0/P1 finding(s). Do NOT edit repository code directly in this parent thread.`,
      senderThreadId: resolveNotificationSenderThreadId(
        run,
        waves,
        riskyMergedWaves[0]?.threadId,
      ),
    };
  }

  function maybeNotifyOriginParent(runId: string, reason: string): void {
    if (
      reason === "run.deleted" ||
      reason === "parent.notified" ||
      reason === "parent.notify_failed" ||
      reason === "parent.notify_skipped"
    ) {
      return;
    }
    const run = store.getRun(runId);
    if (!run?.originThreadId) return;
    const settings = store.getSettings();
    const milestone = buildMilestoneParentNotice(run);
    // Leaving a milestone state (e.g. back to running/waiting_agent/paused after rejectPlan/resumeRun)
    // clears the dedup sentinel so a subsequent revised plan or repeat blocker notifies cleanly.
    if (!milestone && run.lastParentNoticeKey !== null) {
      store.setRunLastParentNoticeKey(run.id, null);
    }
    // Once a run persisted `originThreadId`, respect the run's binding decision even if global
    // `bindOriginParentThread` was later toggled off; only notification mode is read dynamically.
    if (settings.parentMilestoneNotifications !== "milestones") {
      return;
    }

    const isProgressTrigger =
      reason === "stage.transition" ||
      reason === "wave.merged" ||
      reason === "wave.in_place_submitted" ||
      reason === "review.vote_received" ||
      reason === "wave.liveness_progressed" ||
      reason === "heartbeat.tick";
    const advisory =
      !milestone && (reason === "wave.merged" || reason === "stage.transition")
        ? buildAdvisoryOversightNotice(run, reason, settings)
        : null;
    const built =
      milestone ??
      advisory ??
      (isProgressTrigger ? buildProgressHeartbeatNotice(run, settings, Date.now()) : null);
    if (!built) return;
    if (built.kind === "completed" && suppressCompletedEchoRunIds.has(runId)) {
      store.setRunLastParentNoticeKey(run.id, built.noticeKey);
      store.appendEvent({
        runId: run.id,
        kind: "parent.notify_skipped",
        stage: run.stage,
        message: `Suppressed self-echo completed notification for origin parent thread ${run.originThreadId} (already returned synchronously via oversight.approve_delivery).`,
        payload: {
          originThreadId: run.originThreadId,
          noticeKey: built.noticeKey,
          reason: "self_echo_suppressed",
        },
      });
      return;
    }
    if (
      built.kind !== "progress" &&
      built.kind !== "advisory" &&
      run.lastParentNoticeKey === built.noticeKey
    ) {
      return;
    }
    if (built.kind === "advisory") {
      sentAdvisoryNoticeKeys.add(built.noticeKey);
    }

    const flightKey =
      built.kind === "progress" ? `${run.id}::progress` : `${run.id}::${built.noticeKey}`;
    if (inFlightParentNotices.has(flightKey)) return;
    inFlightParentNotices.add(flightKey);

    const originThreadId = run.originThreadId;
    const maxAttempts = built.kind === "progress" || built.kind === "advisory" ? 1 : 3;
    const task = (async () => {
      try {
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          if (attempt > 0) {
            const keepGoing = await sleepCancellable(parentNoticeRetryBaseMs * attempt);
            if (!keepGoing || disposed) return;
            const freshRun = store.getRun(run.id);
            if (!freshRun?.originThreadId || freshRun.originThreadId !== originThreadId) return;
            if (freshRun.lastParentNoticeKey === built.noticeKey) return;
            const freshSettings = store.getSettings();
            if (freshSettings.parentMilestoneNotifications !== "milestones") return;
            const freshBuilt = buildMilestoneParentNotice(freshRun);
            if (!freshBuilt || freshBuilt.noticeKey !== built.noticeKey) return;
          }

          let parentMode: "auto" | "queue-if-active" = "auto";
          try {
            const parentThread = await bb.sdk.threads.get({ threadId: originThreadId });
            if (parentThread.deletedAt != null || parentThread.archivedAt != null) {
              await withRunLock(run.id, async () => {
                const latestRun = store.getRun(run.id);
                if (!latestRun || latestRun.originThreadId !== originThreadId) return;
                const latestMilestone = buildMilestoneParentNotice(latestRun);
                if (
                  built.kind !== "progress" &&
                  built.kind !== "advisory" &&
                  latestMilestone?.noticeKey === built.noticeKey
                ) {
                  store.setRunLastParentNoticeKey(run.id, built.noticeKey);
                }
                const ts = Date.now();
                if (latestRun.status === "waiting_approval") {
                  const archivedHint =
                    "Origin parent thread was archived or deleted; review and approve directly in Spec Harness Workbench or CLI.";
                  const currentReason = latestRun.blockedReason?.trim() ?? "";
                  const nextBlockedReason = currentReason.includes(
                    "Origin parent thread was archived or deleted",
                  )
                    ? currentReason
                    : hasPendingParentOversight(latestRun) || !currentReason
                      ? archivedHint
                      : `${currentReason} (${archivedHint})`;
                  store.updateRun({
                    ...latestRun,
                    blockedReason: nextBlockedReason,
                    updatedAt: ts,
                  });
                  try {
                    bb.realtime.publish(SPEC_HARNESS_RUN_CHANNEL, {
                      runId: run.id,
                      reason: "parent.notify_skipped",
                      updatedAt: ts,
                    });
                  } catch {
                    // Ignore realtime errors during teardown
                  }
                }
                store.appendEvent({
                  runId: run.id,
                  kind: "parent.notify_skipped",
                  stage: latestRun.stage,
                  message: `Skipped parent milestone notification (${built.kind}): origin thread ${originThreadId} is deleted or archived.`,
                  payload: { originThreadId, noticeKey: built.noticeKey },
                });
              });
              return;
            }
            parentMode = parentThread.status === "active" ? "queue-if-active" : "auto";
          } catch {
            if (attempt + 1 < maxAttempts) {
              continue;
            }
            // Exhausted retries on transient lookup error: leave lastParentNoticeKey unset so later events can retry.
            store.appendEvent({
              runId: run.id,
              kind: "parent.notify_skipped",
              stage: run.stage,
              message: `Skipped parent milestone notification (${built.kind}): origin thread ${originThreadId} is temporarily unreachable after ${maxAttempts} attempt(s).`,
              payload: { originThreadId, noticeKey: built.noticeKey, attempts: maxAttempts },
            });
            return;
          }

          const inputParts: Array<{
            readonly type: "text";
            readonly text: string;
            readonly mentions: never[];
            readonly visibility?: "agent-only";
          }> = [{ type: "text", text: built.visibleText, mentions: [] }];
          if (built.agentInstruction) {
            inputParts.push({
              type: "text",
              text: built.agentInstruction,
              mentions: [],
              visibility: "agent-only",
            });
          }

          try {
            let actualSenderThreadId: string | null = built.senderThreadId;
            try {
              await bb.sdk.threads.send({
                threadId: originThreadId,
                mode: parentMode,
                originPluginId: "spec-harness",
                ...(actualSenderThreadId ? { senderThreadId: actualSenderThreadId } : {}),
                input: inputParts,
              });
            } catch (sendErr) {
              // P2-9: Whenever sending with senderThreadId fails (deleted/archived/invalid/unsupported
              // regardless of server error wording), fall back once without senderThreadId while
              // preserving originPluginId + visibility:"agent-only" split.
              if (actualSenderThreadId) {
                actualSenderThreadId = null;
                await bb.sdk.threads.send({
                  threadId: originThreadId,
                  mode: parentMode,
                  originPluginId: "spec-harness",
                  input: inputParts,
                });
              } else {
                throw sendErr;
              }
            }
            const sentAt = Date.now();
            if (built.kind !== "progress" && built.kind !== "advisory") {
              store.setRunLastParentNoticeKey(run.id, built.noticeKey);
            }
            store.setRunLastParentProgressAt(run.id, sentAt);
            store.appendEvent({
              runId: run.id,
              kind: "parent.notified",
              stage: run.stage,
              message: `Notified origin parent thread ${originThreadId} (${built.kind}${actualSenderThreadId ? ` via ${actualSenderThreadId}` : ""}).`,
              payload: {
                originThreadId,
                senderThreadId: actualSenderThreadId,
                kind: built.kind,
                noticeKey: built.noticeKey,
                ...(attempt > 0 ? { attempt: attempt + 1 } : {}),
              },
            });
            return;
          } catch (err) {
            if (attempt + 1 < maxAttempts) {
              continue;
            }
            // Exhausted retries on send error: leave lastParentNoticeKey unset so later events can retry.
            store.appendEvent({
              runId: run.id,
              kind: "parent.notify_failed",
              stage: run.stage,
              message: `Failed to notify origin parent thread ${originThreadId} after ${maxAttempts} attempt(s): ${err instanceof Error ? err.message : String(err)}`,
              payload: {
                originThreadId,
                kind: built.kind,
                noticeKey: built.noticeKey,
                attempts: maxAttempts,
              },
            });
            return;
          }
        }
      } finally {
        inFlightParentNotices.delete(flightKey);
      }
    })();

    pendingParentNotifications.add(task);
    void task.finally(() => {
      pendingParentNotifications.delete(task);
    });
  }

  function clearAdvisoryNoticesForRun(runId: string): void {
    for (const key of Array.from(sentAdvisoryNoticeKeys)) {
      if (key.startsWith(`advisory:${runId}:`)) {
        sentAdvisoryNoticeKeys.delete(key);
      }
    }
  }

  async function withSuppressedCompletedEcho<T>(
    runId: string,
    suppress: boolean,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      if (suppress) {
        suppressCompletedEchoRunIds.add(runId);
      }
      return await fn();
    } finally {
      suppressCompletedEchoRunIds.delete(runId);
    }
  }

  async function flushParentNotifications(): Promise<void> {
    while (pendingParentNotifications.size > 0) {
      await Promise.allSettled(Array.from(pendingParentNotifications));
    }
  }

  function dispose(): void {
    disposed = true;
    for (const cancel of Array.from(activeRetryCancels)) {
      cancel();
    }
    activeRetryCancels.clear();
    inFlightParentNotices.clear();
    sentAdvisoryNoticeKeys.clear();
    suppressCompletedEchoRunIds.clear();
    pendingParentNotifications.clear();
  }

  return {
    maybeNotifyOriginParent,
    clearAdvisoryNoticesForRun,
    withSuppressedCompletedEcho,
    flushParentNotifications,
    dispose,
  };
}
