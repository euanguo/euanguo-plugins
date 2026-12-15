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
  | { readonly kind: "flow"; readonly track: Track }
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
    const parsed = trackSchema.safeParse(trimmed.slice("flow:".length));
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
  readonly track: Track;
  readonly title: string;
  readonly subtitle: string;
  readonly keywords: string;
}> = [
  {
    track: "standard",
    title: "Spec Harness · 启动标准交付 (standard)",
    subtitle: "Preflight → Plan 拆波审批 → 并行 Worktree 波次 → 异构盲审 → 本地提交",
    keywords: "spec harness standard 标准 交付 流程 openspec plan dag worktree",
  },
  {
    track: "lite",
    title: "Spec Harness · 启动轻量交付 (lite)",
    subtitle: "小改快跑：单波次实现 → Fast Gate / Diff Guard → 单盲审 → 本地提交",
    keywords: "spec harness lite 轻量 小改 快速 交付 流程",
  },
  {
    track: "strict",
    title: "Spec Harness · 启动严苛交付 (strict)",
    subtitle: "高危跨模块：Spec Review → Plan → Holdout → 并行盲审 → Simplify → 里程碑验收",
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

  async function resolveSearchThreadEnvId(
    threadId: string | null,
    projectId: string,
  ): Promise<string | null> {
    if (!threadId) return null;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.projectId && thread.projectId !== projectId) return null;
      return thread.environmentId ?? null;
    } catch {
      return null;
    }
  }

  bb.ui.registerMentionProvider({
    id: SPEC_HARNESS_MENTION_PROVIDER_ID,
    label: "Spec Harness 交付流程",
    triggers: ["@", "#"],
    async search(ctx) {
      // Never offer operator mention items inside Spec Harness managed execution threads.
      if (
        ctx.threadId &&
        (runtime.store.isManagedThread(ctx.threadId) ||
          Boolean(runtime.store.findRunByCurrentActiveThread(ctx.threadId)) ||
          Boolean(runtime.store.findRunningWaveByThread(ctx.threadId)))
      ) {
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
        const envId = await resolveSearchThreadEnvId(ctx.threadId, ctx.projectId);
        if (ctx.experimental_signal.aborted) return [];
        const changes = await getProjectChangesCached(
          ctx.projectId,
          envId,
          ctx.experimental_signal,
        );
        if (ctx.experimental_signal.aborted) return [];
        const settings = runtime.store.getSettings();
        const project = runtime.store.findProjectByBbProjectId(ctx.projectId);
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
            subtitle: `OpenSpec Change${ch.tasksTotal > 0 ? ` (${ch.tasksCompleted}/${ch.tasksTotal} 任务)` : ""} · 默认 ${effectiveTrack} 轨`,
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

      if (decoded.kind === "overview") {
        // Never leak cross-project runs into user-hidden mention context; let spec_harness_status
        // inspect strictly within the current thread's project scope.
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Overview)]",
            "The user explicitly invoked Spec Harness from chat to inspect status and pending approvals for the current project.",
            "",
            "Execution instructions:",
            "1. Call `spec_harness_status` (omitting `runId` inspects the current project's active runs, pending approvals/clarifications/amendments, effective model cascades, active cooldown keys, and OpenSpec changes).",
            "2. Present a clear summary and let the user act directly in chat via `spec_harness_control`, `spec_harness_start_run`, or `spec_harness_configure`.",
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
        const statusArgs = JSON.stringify({ runId: detail.run.id });
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Active Run)]",
            `- Run ID: ${detail.run.id}`,
            `- Project: ${sanitizeSingleLine(detail.run.projectName, 80)} (${detail.run.bbProjectId}) | Change: ${sanitizeSingleLine(detail.run.changeId, 80)}`,
            `- Track: ${detail.run.track} | Stage: ${detail.run.stage} | Status: ${detail.run.status}`,
            `- Plan Status: ${detail.run.planStatus} | Review Round: ${detail.run.reviewRound}`,
            ...(detail.run.blockedReason
              ? [`- Blocked Reason: ${sanitizeSingleLine(detail.run.blockedReason, 240)}`]
              : []),
            `- Pending Clarifications: ${pendingClr.length} | Pending Amendments: ${pendingAmd.length} | Failed Waves: ${failedWaves.length}`,
            "",
            "Execution instructions:",
            `1. Call \`spec_harness_status\` with \`${statusArgs}\` if you need full details of waves, findings, clarifications, or amendments.`,
            "2. Fulfill the user's request directly using `spec_harness_control` (approve_plan, reject_plan, answer_clarification, approve_amendment, reject_amendment, pause, resume, advance, switch_next_model, retry_wave, run_gates, probe_liveness, rollback) or `spec_harness_configure`.",
            "3. Never bypass Spec Harness gates manually; let the harness state machine orchestrate execution.",
          ].join("\n"),
        };
      }

      if (decoded.kind === "change") {
        const project = runtime.store.findProjectByBbProjectId(decoded.bbProjectId);
        const effectiveTrack = project?.defaultTrack ?? settings.defaultTrack;
        const effectiveCascades = resolveEffectiveCascades(settings.cascades, project);
        const configuredWorkerCount = effectiveCascades.worker.filter((c) => c.enabled).length;
        const startArgs = JSON.stringify({
          changeId: decoded.changeId,
          bbProjectId: decoded.bbProjectId,
        });
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Start OpenSpec Change)]",
            `- Target Project ID: ${decoded.bbProjectId}`,
            `- Target OpenSpec Change ID: ${decoded.changeId}`,
            `- Effective Default Track: ${effectiveTrack} | Auto-Approve Plan: ${settings.autoApprovePlan}`,
            `- Enabled Worker Candidates (effective): ${configuredWorkerCount}`,
            "",
            "Execution instructions:",
            `1. If the user confirmed starting the flow (or said to start/run this change), immediately call \`spec_harness_start_run\` with \`${startArgs}\` (honoring any track like \`lite\`/\`standard\`/\`strict\` or \`autoApprovePlan\` flag mentioned in the user's message).`,
            configuredWorkerCount === 0
              ? '2. NOTE: Effective worker model cascade is currently empty — call `spec_harness_configure` with `{"action":"seed_cascades"}` first (or ask the user) so dispatch succeeds.'
              : "2. Report the created `runId`, current stage, spawned child `@thread:<activeThreadId>` link, and next expected gate.",
            "3. Do NOT implement the change manually inside this chat thread — delegate deterministic execution to Spec Harness.",
          ].join("\n"),
        };
      }

      // decoded.kind === "flow"
      return {
        context: [
          `[Spec Harness — Chat Delivery Router (Default Track: ${decoded.track})]`,
          `- Default Track: ${decoded.track} | Default Auto-Approve Plan: ${settings.autoApprovePlan}`,
          "",
          "Execution instructions (auto-route based on the user's message):",
          "1. Call `spec_harness_status` (without `runId`) first to inspect the current project's active runs, pending approvals/clarifications/amendments, discovered OpenSpec changes, and effective project model cascades.",
          "2. If the user's message is controlling or responding to an existing active run (approving/rejecting a Plan DAG, answering a clarification, deciding an amendment, pausing/resuming, switching models, retrying a failed wave, or checking progress), route directly to `spec_harness_control` or `spec_harness_configure`.",
          `3. If the user's message describes a feature/fix to deliver (or names an OpenSpec change): match the existing OpenSpec change (or help draft one under \`openspec/changes/<changeId>/\` first if none exists) and start delivery via \`spec_harness_start_run\` with ${JSON.stringify({ changeId: "<changeId>", track: decoded.track })} (honoring any track/options stated by the user; if effective worker cascade is empty, offer or call \`spec_harness_configure\` with \`{"action":"seed_cascades"}\`).`,
          "4. Do NOT implement the feature manually in this chat thread once the user invokes Spec Harness — let the deterministic Spec Harness state machine orchestrate planning, worktrees, gates, and blind review.",
        ].join("\n"),
      };
    },
  });
}
