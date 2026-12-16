import type { BbPluginApi, PluginMentionItem } from "@get-bb/plugin-sdk";
import { type OpenSpecChangeInfo, type Track, trackSchema } from "../lib/schemas.ts";
import { resolveEffectiveCascades } from "./model-router.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";

export const SPEC_HARNESS_MENTION_PROVIDER_ID = "spec-harness";
export const SPEC_HARNESS_ICON_NAME = "spec-harness-mark";

// Strict safe identifier allowlist prevents prompt injection, control chars, quotes, and path traversal.
const SAFE_MENTION_IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isSafeIdentifier(value: string): boolean {
  return (
    SAFE_MENTION_IDENTIFIER_RE.test(value) &&
    !value.includes("..")
  );
}

function sanitizeSingleLine(value: string, maxLen = 200): string {
  const cleaned = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export type DecodedHarnessMention =
  | { readonly kind: "overview" }
  | { readonly kind: "flow"; readonly track: Track | "auto" }
  | { readonly kind: "run"; readonly runId: string }
  | {
      readonly kind: "change";
      readonly bbProjectId: string;
      readonly changeId: string;
    };

export function encodeHarnessMentionId(target: DecodedHarnessMention): string {
  switch (target.kind) {
    case "overview":
      return "overview";
    case "flow":
      return `flow:${target.track}`;
    case "run":
      return `run:${encodeURIComponent(target.runId)}`;
    case "change":
      return `change:${encodeURIComponent(target.bbProjectId)}:${encodeURIComponent(target.changeId)}`;
  }
}

export function decodeHarnessMentionId(raw: string): DecodedHarnessMention | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === "overview") return { kind: "overview" };
  if (trimmed.startsWith("flow:")) {
    const mode = trimmed.slice("flow:".length);
    if (mode === "auto") return { kind: "flow", track: "auto" };
    const parsed = trackSchema.safeParse(mode);
    return parsed.success ? { kind: "flow", track: parsed.data } : null;
  }
  if (trimmed.startsWith("run:")) {
    const encoded = trimmed.slice("run:".length);
    if (!encoded) return null;
    try {
      const runId = decodeURIComponent(encoded);
      return isSafeIdentifier(runId) ? { kind: "run", runId } : null;
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith("change:")) {
    const rest = trimmed.slice("change:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    try {
      const bbProjectId = decodeURIComponent(rest.slice(0, sep));
      const changeId = decodeURIComponent(rest.slice(sep + 1));
      if (!isSafeIdentifier(bbProjectId) || !isSafeIdentifier(changeId)) {
        return null;
      }
      return { kind: "change", bbProjectId, changeId };
    } catch {
      return null;
    }
  }
  return null;
}

const FLOW_STARTERS: ReadonlyArray<{
  readonly track: Track | "auto";
  readonly title: string;
  readonly subtitle: string;
  readonly keywords: string;
}> = [
  {
    track: "auto",
    title: "Spec Harness · 智能动态交付 (auto，推荐)",
    subtitle: "单一入口：由强模型按真实代码难度动态生成临时工作流预设 + 按波分档，随 Plan 一次确认并受 Host 安全底线与 E3 棘轮兜底",
    keywords: "spec harness auto 智能 动态 临时 预设 自适应 交付 流程 openspec plan dag",
  },
  {
    track: "standard",
    title: "Spec Harness · 启动标准交付 (standard)",
    subtitle: "显式指定中大型并行(5–15文件)：单轮 Plan 拆波 → 并行波次 → 并行异构盲审 → 里程碑提交",
    keywords: "spec harness standard 标准 交付 流程 openspec plan dag worktree",
  },
  {
    track: "lite",
    title: "Spec Harness · 启动轻量交付 (lite)",
    subtitle: "显式指定中小改快跑(2–5文件/2步零审批)：单波实现 → Fast Gate / Diff 守卫 → 异构单盲审 → 本地提交",
    keywords: "spec harness lite 轻量 小改 快速 交付 流程",
  },
  {
    track: "strict",
    title: "Spec Harness · 启动严苛交付 (strict)",
    subtitle: "显式指定高危/过夜大工程(15+文件)：Spec Review → Plan → Holdout → 多盲审 → Simplify（强底线不可降级）",
    keywords: "spec harness strict 严苛 严格 完整 交付 流程 holdout",
  },
];

function matchesQuery(query: string, haystacks: readonly string[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const combined = haystacks.join(" ").toLowerCase();
  return tokens.every((token) => combined.includes(token));
}

const CHANGES_CACHE_TTL_MS = 15_000;
const CHANGES_CACHE_MAX_ENTRIES = 30;
const CHANGES_SEARCH_TIMEOUT_MS = 1_500;

export function registerSpecHarnessMentionProvider(
  bb: BbPluginApi,
  runtime: SpecHarnessRuntime,
): void {
  const changesCache = new Map<
    string,
    { readonly fetchedAt: number; readonly changes: readonly OpenSpecChangeInfo[] }
  >();
  const inFlightChanges = new Map<string, Promise<readonly OpenSpecChangeInfo[]>>();

  async function getProjectChangesCached(
    bbProjectId: string,
    environmentId: string | null,
    signal: AbortSignal,
  ): Promise<readonly OpenSpecChangeInfo[]> {
    const cacheKey = `${bbProjectId}:${environmentId ?? ""}`;
    const now = Date.now();
    const cached = changesCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < CHANGES_CACHE_TTL_MS) {
      return cached.changes;
    }
    if (signal.aborted) {
      return cached?.changes ?? [];
    }

    let fetchPromise = inFlightChanges.get(cacheKey);
    if (!fetchPromise) {
      fetchPromise = runtime
        .listProjectChanges({ bbProjectId, environmentId })
        .then((res) => {
          if (changesCache.has(cacheKey)) changesCache.delete(cacheKey);
          changesCache.set(cacheKey, {
            fetchedAt: Date.now(),
            changes: res.changes,
          });
          while (changesCache.size > CHANGES_CACHE_MAX_ENTRIES) {
            const oldest = changesCache.keys().next().value;
            if (oldest !== undefined) changesCache.delete(oldest);
            else break;
          }
          return res.changes;
        })
        .catch(() => cached?.changes ?? [])
        .finally(() => {
          inFlightChanges.delete(cacheKey);
        });
      inFlightChanges.set(cacheKey, fetchPromise);
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let onAbort: (() => void) | null = null;
    try {
      const raceFallback = new Promise<readonly OpenSpecChangeInfo[]>((resolve) => {
        onAbort = () => resolve(cached?.changes ?? []);
        signal.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => {
          resolve(cached?.changes ?? []);
        }, CHANGES_SEARCH_TIMEOUT_MS);
      });

      return await Promise.race([fetchPromise, raceFallback]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  async function resolveSearchThreadMeta(
    threadId: string | null,
    projectId: string | null,
  ): Promise<{ readonly environmentId: string | null; readonly isFork: boolean }> {
    if (!threadId) return { environmentId: null, isFork: false };
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const isFork = thread.originKind === "fork";
      if (isFork) return { environmentId: null, isFork: true };
      if (projectId && thread.projectId && thread.projectId !== projectId) {
        return { environmentId: null, isFork: false };
      }
      return { environmentId: thread.environmentId ?? null, isFork: false };
    } catch {
      return { environmentId: null, isFork: false };
    }
  }

  bb.ui.registerMentionProvider({
    id: SPEC_HARNESS_MENTION_PROVIDER_ID,
    label: "Spec Harness 交付流程",
    triggers: ["@", "#"],
    async search(ctx) {
      // Never offer operator mention items inside Spec Harness managed execution threads or side-chat forks.
      if (
        ctx.threadId &&
        (runtime.store.isManagedThread(ctx.threadId) ||
          Boolean(runtime.store.findRunByCurrentActiveThread(ctx.threadId)) ||
          Boolean(runtime.store.findRunningWaveByThread(ctx.threadId)))
      ) {
        return [];
      }
      const threadMeta = await resolveSearchThreadMeta(
        ctx.threadId ?? null,
        ctx.projectId ?? null,
      );
      if (threadMeta.isFork || ctx.experimental_signal.aborted) {
        return [];
      }

      const q = ctx.query.trim();
      const items: PluginMentionItem[] = [];

      // 1. Active or attention-needing runs (filter FIRST across full active set, then cap)
      const activeRuns = ctx.projectId
        ? runtime.store.listRunsByBbProject(ctx.projectId, {
            activeOnly: true,
            limit: 100,
          })
        : runtime.store.listActiveRuns(100);

      const matchedRuns = activeRuns.filter((run) =>
        matchesQuery(q, [
          "spec harness run active 进度 审批 交付",
          run.id,
          run.changeId,
          run.title,
          run.projectName,
          run.stage,
          run.status,
        ]),
      );

      for (const run of matchedRuns.slice(0, 4)) {
        if (!isSafeIdentifier(run.id)) continue;
        items.push({
          id: encodeHarnessMentionId({ kind: "run", runId: run.id }),
          title: `Spec Harness · ${sanitizeSingleLine(run.changeId, 80)} (${run.stage})`,
          subtitle: `${sanitizeSingleLine(run.projectName, 60)} · ${run.track} · ${run.status}${run.blockedReason ? " · 需要人工处理" : ""}`,
          icon: SPEC_HARNESS_ICON_NAME,
        });
      }

      // 2. Discovered OpenSpec changes in the current project (respect caller thread worktree)
      if (ctx.projectId && isSafeIdentifier(ctx.projectId) && !ctx.experimental_signal.aborted) {
        const changes = await getProjectChangesCached(
          ctx.projectId,
          threadMeta.environmentId,
          ctx.experimental_signal,
        );
        if (ctx.experimental_signal.aborted) return [];
        const settings = runtime.store.getSettings();
        const project = runtime.store.findProjectByBbProjectId(ctx.projectId);
        const effectiveEntryMode =
          project?.defaultEntryMode ?? settings.defaultEntryMode ?? "auto";
        const effectiveTrack = project?.defaultTrack ?? settings.defaultTrack;

        const matchedChanges = changes.filter(
          (ch) =>
            isSafeIdentifier(ch.id) &&
            matchesQuery(q, [
              "spec harness change openspec 启动 交付",
              ch.id,
              ch.title,
            ]),
        );
        for (const ch of matchedChanges.slice(0, 6)) {
          items.push({
            id: encodeHarnessMentionId({
              kind: "change",
              bbProjectId: ctx.projectId,
              changeId: ch.id,
            }),
            title: `Spec Harness · 交付 ${sanitizeSingleLine(ch.id, 80)}`,
            subtitle: `OpenSpec Change${ch.tasksTotal > 0 ? ` (${ch.tasksCompleted}/${ch.tasksTotal} 任务)` : ""} · ${effectiveEntryMode === "auto" ? "默认智能动态 (auto)" : `默认 ${effectiveTrack} 轨`}`,
            icon: SPEC_HARNESS_ICON_NAME,
          });
        }
      }

      // 3. Always-available quick flow starters & status overview
      for (const starter of FLOW_STARTERS) {
        if (matchesQuery(q, [starter.title, starter.subtitle, starter.keywords])) {
          items.push({
            id: encodeHarnessMentionId({ kind: "flow", track: starter.track }),
            title: starter.title,
            subtitle: starter.subtitle,
            icon: SPEC_HARNESS_ICON_NAME,
          });
        }
      }

      if (
        matchesQuery(q, [
          "spec harness status overview 状态 进度 待审 模型池 门禁",
        ])
      ) {
        items.push({
          id: encodeHarnessMentionId({ kind: "overview" }),
          title: "Spec Harness · 查看状态与待审队列",
          subtitle: "检查当前项目活跃 Run、待审批项、可用 OpenSpec Changes 与模型池健康度",
          icon: SPEC_HARNESS_ICON_NAME,
        });
      }

      return items.slice(0, 12);
    },

    async resolve(itemId) {
      const decoded = decodeHarnessMentionId(itemId);
      if (!decoded) {
        throw new Error(
          `Invalid Spec Harness mention "${sanitizeSingleLine(itemId, 60)}". Re-select it from the @ or # menu.`,
        );
      }

      const settings = runtime.store.getSettings();
      const leadAutonomy = settings.parentLeadAutonomy ?? "autonomous";
      const autonomyExecutionDirective =
        leadAutonomy === "conservative"
          ? "act as Tech Lead under `parentLeadAutonomy: conservative` (resolve already-settled clarifications, P1 arbitrations, and first-line `wave.replan_slice`/`run.switch_model` recoveries autonomously; ALWAYS escalate ALL Spec Amendments, P0 waivers, genuine new business ambiguities, and unrecoverable blockers to the user)"
          : "act as autonomous Tech Lead under `parentLeadAutonomy: autonomous` (resolve already-settled clarifications, mechanical/scope-alignment amendments consistent with settled requirements, P1 arbitrations, and first-line `wave.replan_slice`/`run.switch_model` recoveries autonomously; escalate ONLY P0 waivers, material requirement/contract amendments, genuine new business ambiguities, or unrecoverable blockers)";

      if (decoded.kind === "overview") {
        // Never leak cross-project runs into user-hidden mention context; inspect strictly within current project scope.
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Overview)]",
            "The user explicitly invoked Spec Harness from chat to inspect status and pending approvals for the current project.",
            "",
            "Execution instructions (prefer `bb spec-harness ... --json` CLI when shell works, or universal `spec_harness_call` tool otherwise):",
            '1. Inspect current project status via `bb spec-harness status --json` or `spec_harness_call({ action: "status" })` (returns active runs, pending approvals/clarifications/amendments, resolved external/in-repo OpenSpec root & changes, effective model cascades, and active cooldowns).',
            '2. Present a concise summary and fulfill any follow-up action directly via `bb spec-harness <subcommand>` or `spec_harness_call({ action, params })` (call `action: "help"` to discover all 61 actions).',
          ].join("\n"),
        };
      }

      if (decoded.kind === "run") {
        const detail = await runtime.getRunDetail(decoded.runId);
        const pendingClr = detail.clarifications.filter((c) => c.status === "pending");
        const pendingAmd = detail.amendments.filter((a) => a.status === "pending");
        const failedWaves = detail.waves.filter(
          (w) => w.status === "failed" || w.status === "rolled_back",
        );
        const statusCall = JSON.stringify({ action: "status", params: { runId: detail.run.id } });
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Active Run)]",
            `- Run ID: ${detail.run.id}`,
            `- Project: ${sanitizeSingleLine(detail.run.projectName, 80)} (${detail.run.bbProjectId}) | Change: ${sanitizeSingleLine(detail.run.changeId, 80)}`,
            ...(detail.run.openspecRoot
              ? [
                  `- OpenSpec Root (${detail.run.specLocation ?? "auto"}): ${sanitizeSingleLine(detail.run.openspecRoot, 180)}`,
                ]
              : []),
            `- Track: ${detail.run.track} | Stage: ${detail.run.stage} | Status: ${detail.run.status}`,
            `- Plan Status: ${detail.run.planStatus} | Review Round: ${detail.run.reviewRound}`,
            ...(detail.run.blockedReason
              ? [`- Blocked Reason: ${sanitizeSingleLine(detail.run.blockedReason, 240)}`]
              : []),
            `- Pending Clarifications: ${pendingClr.length} | Pending Amendments: ${pendingAmd.length} | Failed Waves: ${failedWaves.length}`,
            "",
            "Execution instructions (prefer `bb spec-harness` CLI or universal `spec_harness_call` tool):",
            `1. Inspect full run details if needed via \`bb spec-harness status ${detail.run.id} --json\` or \`spec_harness_call(${statusCall})\`.`,
            "2. Fulfill the user's request directly via `bb spec-harness` or `spec_harness_call` (`plan.approve`, `plan.update_draft`, `plan.reject`, `clarify.answer`, `amendment.approve`, `amendment.reject`, `finding.uphold`, `finding.waive`, `finding.approve_p0_waiver`, `finding.reject_p0_waiver`, `run.pause`, `run.resume`, `run.advance`, `run.switch_model`, `wave.replan_slice`, `wave.retry`, `run.run_gates`, `run.probe_liveness`, `run.rollback`, `cascade.*`, `project.*`, `settings.*`).",
            "3. Never bypass Spec Harness gates manually; let the harness state machine orchestrate execution.",
          ].join("\n"),
        };
      }

      if (decoded.kind === "change") {
        const project = runtime.store.findProjectByBbProjectId(decoded.bbProjectId);
        const effectiveEntryMode =
          project?.defaultEntryMode ?? settings.defaultEntryMode ?? "auto";
        const effectiveTrack = project?.defaultTrack ?? settings.defaultTrack;
        const effectiveCascades = resolveEffectiveCascades(settings.cascades, project);
        const configuredWorkerCount = effectiveCascades.worker.filter((c) => c.enabled).length;
        const startCall = JSON.stringify({
          action: "run.start",
          params: {
            changeId: decoded.changeId,
            bbProjectId: decoded.bbProjectId,
            ...(effectiveEntryMode === "auto"
              ? { entryMode: "auto" }
              : { entryMode: "explicit", track: effectiveTrack }),
          },
        });
        const cliStartCmd =
          effectiveEntryMode === "auto"
            ? `bb spec-harness start ${decoded.changeId} --project ${decoded.bbProjectId} --entry-mode auto --json`
            : `bb spec-harness start ${decoded.changeId} --project ${decoded.bbProjectId} --track ${effectiveTrack} --json`;
        const supportsParentDirectPlan =
          effectiveEntryMode === "auto" || effectiveTrack === "standard";
        const planningPathDirective = supportsParentDirectPlan
          ? `2. Once requirements are settled, choose the cleanest planning path and pin key Touchpoint 1 trade-offs in \`settledDecisions[]\`: (a) Path A (this chat already grounded the repo): pass \`waves[]\` + \`ephemeralProfile\` + \`preflight\` + \`settledDecisions\` with \`initialPlanDraft: true\` to validate into a clean Touchpoint 2 blueprint without spawning a redundant planner thread, OR pass \`skipPlan: true\` ONLY if you already presented the concrete Wave DAG blueprint in chat and the user just approved starting execution (supported across all \`auto\` tiers including \`high_risk_arch\` with 7-key Safety Floor pinned, and \`standard\`). (b) Path B (broad/unfamiliar codebase): start via \`${cliStartCmd}\` or \`spec_harness_call(${startCall})\` so a planner child scans and splits the DAG; critically pre-audit its draft against Touchpoint 1 context first before presenting Touchpoint 2 approval.`
          : effectiveTrack === "strict"
            ? `2. Once requirements are settled, capture Touchpoint 1 trade-offs in \`settledDecisions[]\` and start via \`${cliStartCmd}\` or \`spec_harness_call(${startCall})\`. Note: explicit \`strict\` enforces independent \`spec_review -> plan\` and forbids \`skipPlan\` / \`initialPlanDraft\` (switch to \`entryMode: "auto"\` if you want parent-authored direct planning with the 7-key Safety Floor pinned). Critically pre-audit the planner's draft before presenting Touchpoint 2 approval.`
            : `2. Once requirements are settled, capture Touchpoint 1 trade-offs in \`settledDecisions[]\` and start via \`${cliStartCmd}\` or \`spec_harness_call(${startCall})\`. Note: explicit \`lite\` skips planning and starts directly at \`waves\` with zero approval pauses (omit \`skipPlan\` and \`initialPlanDraft\`; switch to \`entryMode: "auto"\` if you want Touchpoint 2 blueprint approval first).`;
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Start OpenSpec Change)]",
            `- Target Project ID: ${decoded.bbProjectId}`,
            `- Target OpenSpec Change ID: ${decoded.changeId}`,
            `- Effective Default Entry Mode: ${effectiveEntryMode}${effectiveEntryMode === "explicit" ? ` (track=${effectiveTrack})` : ` (dynamic EphemeralRunProfile + Host Safety Floor + E3 ratchets; baseline track=${effectiveTrack})`} | Auto-Approve Plan: ${settings.autoApprovePlan} | Lead Autonomy: ${leadAutonomy} | Spec Storage: ${settings.specStorageMode}`,
            `- Enabled Worker Candidates (effective): ${configuredWorkerCount}`,
            "",
            "Execution instructions (3-Touchpoint Protocol: ① Requirement Discussion -> ② Plan Blueprint Approval -> ③ Final Effect Inspection):",
            `1. If requirements for "${decoded.changeId}" are still being discussed/clarified, align on requirements read-only FIRST — do NOT prematurely launch workers before Touchpoint 1 settles.`,
            planningPathDirective,
            configuredWorkerCount === 0
              ? '3. NOTE: Effective worker model cascade is currently empty — run `bb spec-harness cascade seed --json` or `spec_harness_call({"action":"cascade.seed"})` first (or ask the user) so dispatch succeeds.'
              : "3. Report the created `runId`, current stage, external/in-repo OpenSpec path, spawned child `@thread:<activeThreadId>` link (if any), and next expected gate.",
            `4. Once the user approves starting Harness execution (Touchpoint 2), do NOT edit repository code manually in this parent thread — ${autonomyExecutionDirective}.`,
          ].join("\n"),
        };
      }

      // decoded.kind === "flow"
      const isAutoFlow = decoded.track === "auto";
      const explicitTrackPlanningDirective =
        decoded.track === "standard"
          ? `4. **Planning & Touchpoint 2 (Explicit Track \`standard\`)**: Once requirements are settled, match or create a zero-intrusion external OpenSpec change via \`spec.create\` (NEVER pollute a clean target repo with \`openspec/\`), capture Touchpoint 1 trade-offs in \`settledDecisions[]\`, and start via \`bb spec-harness start <changeId> --track standard --json\` or \`spec_harness_call(${JSON.stringify({ action: "run.start", params: { changeId: "<changeId>", track: "standard" } })})\` (seeding cascades via \`cascade.seed\` if empty). If this chat already read the repo, pass \`waves[]\` + \`initialPlanDraft: true\` (for Touchpoint 2 approval without a redundant planner thread) or \`skipPlan: true\` (ONLY if the user already approved the exact blueprint in chat).`
          : decoded.track === "strict"
            ? `4. **Planning & Touchpoint 2 (Explicit Track \`strict\`)**: Once requirements are settled, create/match a zero-intrusion external OpenSpec change via \`spec.create\`, capture Touchpoint 1 trade-offs in \`settledDecisions[]\`, and start via \`bb spec-harness start <changeId> --track strict --json\` or \`spec_harness_call(${JSON.stringify({ action: "run.start", params: { changeId: "<changeId>", track: "strict" } })})\`. Explicit \`strict\` enforces independent \`spec_review -> plan\` and forbids \`skipPlan\` / \`initialPlanDraft\` (use \`entryMode: "auto"\` for parent-authored direct planning with the 7-key Safety Floor pinned). Critically pre-audit the planner's draft before presenting Touchpoint 2 approval.`
            : `4. **Planning & Launch (Explicit Track \`lite\`)**: Once requirements are settled, create/match a zero-intrusion external OpenSpec change via \`spec.create\`, capture Touchpoint 1 trade-offs in \`settledDecisions[]\`, and start via \`bb spec-harness start <changeId> --track lite --json\` or \`spec_harness_call(${JSON.stringify({ action: "run.start", params: { changeId: "<changeId>", track: "lite" } })})\`. Explicit \`lite\` skips planning and starts directly at \`waves\` (omit \`skipPlan\` and \`initialPlanDraft\`; optionally pass pre-planned \`waves[]\`).`;
      return {
        context: [
          isAutoFlow
            ? `[Spec Harness — Chat Delivery Router (Entry Mode: auto — Dynamic Ephemeral Workflow)]`
            : `[Spec Harness — Chat Delivery Router (Default Track: ${decoded.track})]`,
          `- Mode: ${isAutoFlow ? "auto (single entrypoint; lead synthesizes bounded ephemeralProfile + Wave DAG clamped by Host Safety Floor & E3 ratchets)" : `explicit track=${decoded.track}`} | Default Auto-Approve Plan: ${settings.autoApprovePlan} | Lead Autonomy: ${leadAutonomy} | Spec Storage Mode: ${settings.specStorageMode}`,
          "",
          "Execution instructions (3-Touchpoint Protocol — auto-route based on conversation phase; prefer `bb spec-harness ... --json` CLI or universal `spec_harness_call` tool):",
          '1. First inspect the current project via `bb spec-harness status --json` or `spec_harness_call({ action: "status" })` to see active runs, pending approvals/clarifications/amendments, resolved external/in-repo OpenSpec root & changes, and effective cascades.',
          "2. If the user's message controls or responds to an existing run (approving/updating/rejecting a Plan DAG, answering a clarification, deciding an amendment, pausing/resuming, switching models, diagnosing & replanning a failed slice via `wave.replan_slice`, retrying a wave, or changing settings/gates/holdouts/cascades), execute the matching `bb spec-harness` subcommand or `spec_harness_call` action directly.",
          "3. **Touchpoint 1 (Requirement Discussion & Clarification First)**: If the user is still exploring, brainstorming, or clarifying requirements, discuss freely and inspect the repository read-only until requirements are settled — do NOT prematurely call `run.start` before requirements are agreed! For tiny 1–2 file trivial fixes (`trivial_direct`), recommend editing directly in chat unless the user explicitly insists on Harness.",
          isAutoFlow
            ? `4. **Planning & Touchpoint 2 (Path A vs Path B -> Single Blueprint Approval)**: Once requirements are settled, create/update a zero-intrusion external OpenSpec change via \`spec.create\` / \`spec.update\` (never pollute a clean target repo with \`openspec/\`) and capture settled Touchpoint 1 trade-offs in \`settledDecisions[]\`. **Path A (this chat already read the repo — preferred)**: pass \`waves[]\` + bounded \`ephemeralProfile\` + \`preflight\` + \`settledDecisions\` into \`run.start({ entryMode: "auto", ... })\` with \`initialPlanDraft: true\` (Host validates DAG + Safety Floor into \`plan:draft\` with zero redundant planner thread and No Self-Echo -> present clean Execution Blueprint for Touchpoint 2 approval -> refine via \`plan.update_draft\` if tweaked -> \`plan.approve\` to launch), OR pass \`skipPlan: true\` ONLY if you already presented the concrete Wave DAG in chat and the user just approved starting (supported across all \`auto\` tiers including \`high_risk_arch\`, with 7-key Safety Floor pinned). **Path B (broad/unfamiliar modules)**: start via \`bb spec-harness start <changeId> --entry-mode auto --json\` or \`spec_harness_call(${JSON.stringify({ action: "run.start", params: { changeId: "<changeId>", entryMode: "auto" } })})\` so a planner child scans & splits the DAG; critically pre-audit its draft first before presenting Touchpoint 2 approval.`
            : explicitTrackPlanningDirective,
          `5. **Autonomous Execution & Touchpoint 3**: Once Touchpoint 2 is approved and Spec Harness is running, NEVER edit repository code manually in this parent thread — ${autonomyExecutionDirective}. Upon completion, present a structured Touchpoint 3 Effect Inspection Report.`,
        ].join("\n"),
      };
    },
  });
}
