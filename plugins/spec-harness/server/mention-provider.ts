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
    subtitle: "单一入口：强模型按真实难度动态生成临时工作流预设 + 按波分档，随 Plan 一次确认；Host 守数值边界与 5 条物理红线，E3 仅作风险提示",
    keywords: "spec harness auto 智能 动态 临时 预设 自适应 交付 流程 openspec plan dag",
  },
  {
    track: "standard",
    title: "Spec Harness · 启动标准交付 (standard)",
    subtitle: "显式指定中大型并行(5–15文件)：单轮 Plan 拆波 → 并行波次 → 默认单席强模型只读盲审 → 里程碑提交",
    keywords: "spec harness standard 标准 交付 流程 openspec plan dag worktree",
  },
  {
    track: "lite",
    title: "Spec Harness · 启动轻量交付 (lite)",
    subtitle: "显式指定中小改快跑(2–5文件/2步零审批)：单波实现 → Fast Gate / Diff 守卫 → 默认单席强模型只读盲审 → 本地提交",
    keywords: "spec harness lite 轻量 小改 快速 交付 流程",
  },
  {
    track: "strict",
    title: "Spec Harness · 启动严苛交付 (strict)",
    subtitle: "显式指定高危/过夜大工程(15+文件)：Spec Review → Plan → Holdout → 默认双席盲审 → Simplify（显式 strict 防非操作者降级）",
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
          ? "`parentLeadAutonomy: conservative`: resolve settled clarifications/P1 arbitration; on blockers wait for user decision (no mutating recovery); ALWAYS escalate ALL Spec Amendments."
          : "`parentLeadAutonomy: autonomous`: handle settled clarifications, mechanical amendments, P1 arbitration, safe first-line recovery; escalate P0 waivers, material amendments, repeated/budget/destructive blockers.";

      if (decoded.kind === "overview") {
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Overview)]",
            'Inspect current project status: `bb spec-harness status --json` (or `spec_harness_call({ action: "status" })`).',
            'Present a concise summary and fulfill follow-ups via `bb spec-harness <cmd>` or `spec_harness_call` (`action: "help"` lists all 61 actions).',
            "Never edit repository code manually after a run starts.",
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
            `- Run: ${detail.run.id} | Project: ${sanitizeSingleLine(detail.run.projectName, 80)} (${detail.run.bbProjectId}) | Change: ${sanitizeSingleLine(detail.run.changeId, 80)}`,
            ...(detail.run.openspecRoot
              ? [`- OpenSpec Root (${detail.run.specLocation ?? "auto"}): ${sanitizeSingleLine(detail.run.openspecRoot, 180)}`]
              : []),
            `- Track: ${detail.run.track} | Stage: ${detail.run.stage} | Status: ${detail.run.status} | Plan: ${detail.run.planStatus} | Review Round: ${detail.run.reviewRound}`,
            ...(detail.run.blockedReason
              ? [`- Blocked Reason: ${sanitizeSingleLine(detail.run.blockedReason, 240)}`]
              : []),
            `- Pending Clarifications: ${pendingClr.length} | Pending Amendments: ${pendingAmd.length} | Failed Waves: ${failedWaves.length}`,
            `- Inspect: \`bb spec-harness status ${detail.run.id} --json\` or \`spec_harness_call(${statusCall})\`.`,
            "- Act via `bb spec-harness <cmd>` or `spec_harness_call` (`plan.approve`, `plan.update_draft`, `clarify.answer`, `amendment.approve`, `finding.uphold`, `run.pause|resume|switch_model`, `wave.replan_slice`, `cascade.*`, `settings.*`; `help` lists all 61 actions).",
            `- Never bypass gates manually; honor \`parentLeadAutonomy: ${leadAutonomy}\`.`,
          ].join("\n"),
        };
      }

      if (decoded.kind === "change") {
        const project = runtime.store.findProjectByBbProjectId(decoded.bbProjectId);
        const effectiveEntryMode = project?.defaultEntryMode ?? settings.defaultEntryMode ?? "auto";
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
        const planningPathDirective =
          effectiveEntryMode === "auto" || effectiveTrack === "standard"
            ? `2. Path A: \`run.start({ entryMode: "auto", waves, ephemeralProfile, preflight, initialPlanDraft: true })\` → business blueprint (交付物/不做项/验证条件) → \`plan.update_draft\` → \`plan.approve\` (or \`skipPlan: true\` after exact approval). Path B: \`${cliStartCmd}\` planner draft → pre-audit.`
            : effectiveTrack === "strict"
              ? `2. Explicit \`strict\` enforces independent \`spec_review -> plan\` and forbids \`skipPlan\` / \`initialPlanDraft\`; start via \`${cliStartCmd}\` or \`spec_harness_call(${startCall})\`, pre-audit the planner draft, then present Touchpoint 2 blueprint.`
              : `2. Explicit \`lite\` starts directly at \`waves\` with zero approval pauses; start via \`${cliStartCmd}\` or \`spec_harness_call(${startCall})\`.`;
        return {
          context: [
            "[Spec Harness — Chat Delivery (Start OpenSpec Change)]",
            `- Project: ${decoded.bbProjectId} | Change: ${decoded.changeId} | Entry: ${effectiveEntryMode === "explicit" ? `explicit (${effectiveTrack})` : "auto"} | AutoApprove: ${settings.autoApprovePlan} | Autonomy: ${leadAutonomy} | Storage: ${settings.specStorageMode}`,
            "1. Touchpoint 1: settle requirements read-only; use `spec.create`/`spec.update` (never `openspec/` in clean repos), pin `settledDecisions[]`.",
            planningPathDirective,
            `3. After approval never edit code. ${autonomyExecutionDirective}`,
            ...(configuredWorkerCount === 0
              ? ["4. Worker cascade empty: run `bb spec-harness cascade seed --json` first."]
              : ["4. Report `runId`, stage, spec path, `@thread`, next gate."]),
          ].join("\n"),
        };
      }

      const isAutoFlow = decoded.track === "auto";
      const explicitTrackPlanningDirective =
        decoded.track === "standard"
          ? `4. Explicit \`standard\`: create external spec via \`spec.create\`, pin \`settledDecisions[]\`, then start via \`bb spec-harness start <changeId> --track standard --json\`. Path A: pass \`waves[]\` + \`initialPlanDraft: true\` (or \`skipPlan: true\` after exact blueprint approval).`
          : decoded.track === "strict"
            ? `4. Explicit \`strict\` enforces independent \`spec_review -> plan\` and forbids \`skipPlan\` / \`initialPlanDraft\`; create external spec via \`spec.create\`, pin \`settledDecisions[]\`, start via \`bb spec-harness start <changeId> --track strict --json\`, then pre-audit the planner draft before Touchpoint 2.`
            : `4. Explicit \`lite\` skips planning and starts directly at \`waves\` (omit \`skipPlan\`/\`initialPlanDraft\`); create external spec via \`spec.create\`, pin \`settledDecisions[]\`, start via \`bb spec-harness start <changeId> --track lite --json\`.`;
      return {
        context: [
          isAutoFlow
            ? "[Spec Harness — Chat Delivery Router (auto)]"
            : `[Spec Harness — Chat Delivery Router (Default Track: ${decoded.track})]`,
          `- Auto-Approve: ${settings.autoApprovePlan} | Autonomy: ${leadAutonomy} | Storage: ${settings.specStorageMode}`,
          '1. Inspect via `bb spec-harness status --json`; control runs via matching actions.',
          "2. Touchpoint 1: settle requirements read-only first; tiny 1–2 file fixes can edit directly.",
          isAutoFlow
            ? `3. Touchpoint 2: write external spec via \`spec.create\` (never \`openspec/\` in clean repos), pin \`settledDecisions[]\`. Path A: \`run.start({ entryMode: "auto", waves, ephemeralProfile, preflight, initialPlanDraft: true })\` → business blueprint (交付物/不做项/验证条件) → \`plan.update_draft\` → \`plan.approve\` (or \`skipPlan: true\` after exact approval). Path B: start without waves, pre-audit planner draft, then present blueprint.`
            : explicitTrackPlanningDirective,
          `4. After approval never edit code here. ${autonomyExecutionDirective} Finish with a Touchpoint 3 effect report.`,
        ].join("\n"),
      };
    },
  });
}
