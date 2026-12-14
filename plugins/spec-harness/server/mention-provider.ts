import type { BbPluginApi, PluginMentionItem } from "@get-bb/plugin-sdk";
import { type OpenSpecChangeInfo, type Track, trackSchema } from "../lib/schemas.ts";
import type { SpecHarnessRuntime } from "./runtime.ts";

export const SPEC_HARNESS_MENTION_PROVIDER_ID = "spec-harness";
export const SPEC_HARNESS_ICON_NAME = "spec-harness-mark";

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
      return runId ? { kind: "run", runId } : null;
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
      if (!bbProjectId || !changeId) return null;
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

  async function getProjectChangesCached(
    bbProjectId: string,
    signal: AbortSignal,
  ): Promise<readonly OpenSpecChangeInfo[]> {
    const now = Date.now();
    const cached = changesCache.get(bbProjectId);
    if (cached && now - cached.fetchedAt < CHANGES_CACHE_TTL_MS) {
      return cached.changes;
    }
    if (signal.aborted) {
      return cached?.changes ?? [];
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const fetchPromise = runtime
        .listProjectChanges({ bbProjectId })
        .then((res) => {
          if (changesCache.has(bbProjectId)) changesCache.delete(bbProjectId);
          changesCache.set(bbProjectId, {
            fetchedAt: Date.now(),
            changes: res.changes,
          });
          while (changesCache.size > CHANGES_CACHE_MAX_ENTRIES) {
            const oldest = changesCache.keys().next().value;
            if (oldest !== undefined) changesCache.delete(oldest);
            else break;
          }
          return res.changes;
        });

      const timeoutPromise = new Promise<readonly OpenSpecChangeInfo[]>((resolve) => {
        const onAbort = () => resolve(cached?.changes ?? []);
        signal.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve(cached?.changes ?? []);
        }, CHANGES_SEARCH_TIMEOUT_MS);
      });

      return await Promise.race([fetchPromise, timeoutPromise]);
    } catch {
      return cached?.changes ?? [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  bb.ui.registerMentionProvider({
    id: SPEC_HARNESS_MENTION_PROVIDER_ID,
    label: "Spec Harness 交付流程",
    triggers: ["@", "#"],
    async search(ctx) {
      const q = ctx.query.trim();
      const items: PluginMentionItem[] = [];

      // 1. Active or attention-needing runs in the current project (or globally if no project yet)
      const allRuns = runtime.store.listRuns(25);
      const scopedRuns = ctx.projectId
        ? allRuns.filter((r) => r.bbProjectId === ctx.projectId)
        : allRuns;
      const activeRuns = scopedRuns.filter((r) => r.status !== "completed").slice(0, 4);

      for (const run of activeRuns) {
        if (
          matchesQuery(q, [
            "spec harness run active 进度 审批 交付",
            run.id,
            run.changeId,
            run.title,
            run.projectName,
            run.stage,
            run.status,
          ])
        ) {
          items.push({
            id: encodeHarnessMentionId({ kind: "run", runId: run.id }),
            title: `Spec Harness · ${run.changeId} (${run.stage})`,
            subtitle: `${run.projectName} · ${run.track} · ${run.status}${run.blockedReason ? " · 需要人工处理" : ""}`,
            icon: SPEC_HARNESS_ICON_NAME,
          });
        }
      }

      // 2. Discovered OpenSpec changes in the current project (fast TTL-cached lookup)
      if (ctx.projectId && !ctx.experimental_signal.aborted) {
        const changes = await getProjectChangesCached(
          ctx.projectId,
          ctx.experimental_signal,
        );
        if (ctx.experimental_signal.aborted) return [];
        const settings = runtime.store.getSettings();
        for (const ch of changes.slice(0, 6)) {
          if (
            matchesQuery(q, [
              "spec harness change openspec 启动 交付",
              ch.id,
              ch.title,
            ])
          ) {
            items.push({
              id: encodeHarnessMentionId({
                kind: "change",
                bbProjectId: ctx.projectId,
                changeId: ch.id,
              }),
              title: `Spec Harness · 交付 ${ch.id}`,
              subtitle: `OpenSpec Change${ch.tasksTotal > 0 ? ` (${ch.tasksCompleted}/${ch.tasksTotal} 任务)` : ""} · 默认 ${settings.defaultTrack} 轨`,
              icon: SPEC_HARNESS_ICON_NAME,
            });
          }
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
          `Invalid Spec Harness mention "${itemId}". Re-select it from the @ or # menu.`,
        );
      }

      const settings = runtime.store.getSettings();
      const configuredWorkerCount = settings.cascades.worker.filter((c) => c.enabled).length;

      if (decoded.kind === "overview") {
        const recent = runtime.store
          .listRuns(10)
          .filter((r) => r.status !== "completed")
          .map((r) => `- ${r.id} [${r.projectName}/${r.changeId}] track=${r.track} stage=${r.stage} status=${r.status}`);
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Overview)]",
            "The user explicitly invoked Spec Harness from chat to inspect status and pending approvals.",
            `Active/Non-completed runs (${recent.length}):`,
            ...(recent.length > 0 ? recent : ["- (none currently active)"]),
            "",
            "Execution instructions:",
            "1. Call `spec_harness_status` (omitting `runId` inspects the current project's active runs, pending approvals/clarifications/amendments, and OpenSpec changes).",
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
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Active Run)]",
            `- Run ID: ${detail.run.id}`,
            `- Project: ${detail.run.projectName} (${detail.run.bbProjectId}) | Change: ${detail.run.changeId}`,
            `- Track: ${detail.run.track} | Stage: ${detail.run.stage} | Status: ${detail.run.status}`,
            `- Plan Status: ${detail.run.planStatus} | Review Round: ${detail.run.reviewRound}`,
            ...(detail.run.blockedReason ? [`- Blocked Reason: ${detail.run.blockedReason}`] : []),
            `- Pending Clarifications: ${pendingClr.length} | Pending Amendments: ${pendingAmd.length} | Failed Waves: ${failedWaves.length}`,
            "",
            "Execution instructions:",
            `1. Call \`spec_harness_status\` with \`{ "runId": "${detail.run.id}" }\` if you need full details of waves, findings, clarifications, or amendments.`,
            "2. Fulfill the user's request directly using `spec_harness_control` (approve_plan, reject_plan, answer_clarification, approve_amendment, reject_amendment, pause, resume, advance, switch_next_model, retry_wave, run_gates, probe_liveness, rollback) or `spec_harness_configure`.",
            "3. Never bypass Spec Harness gates manually; let the harness state machine orchestrate execution.",
          ].join("\n"),
        };
      }

      if (decoded.kind === "change") {
        return {
          context: [
            "[Spec Harness — Chat Delivery Invocation (Start OpenSpec Change)]",
            `- Target Project ID: ${decoded.bbProjectId}`,
            `- Target OpenSpec Change ID: ${decoded.changeId}`,
            `- Default Track: ${settings.defaultTrack} | Auto-Approve Plan: ${settings.autoApprovePlan}`,
            `- Enabled Worker Candidates: ${configuredWorkerCount}`,
            "",
            "Execution instructions:",
            "1. If the user confirmed starting the flow (or said to start/run this change), immediately call `spec_harness_start_run` with `{ changeId: \"" +
              decoded.changeId +
              "\", bbProjectId: \"" +
              decoded.bbProjectId +
              "\" }` (honoring any track like `lite`/`standard`/`strict` or `autoApprovePlan` flag mentioned in the user's message).",
            configuredWorkerCount === 0
              ? "2. NOTE: Worker model cascade is currently empty — call `spec_harness_configure` with `{ action: \"seed_cascades\" }` first (or ask the user) so dispatch succeeds."
              : "2. Report the created `runId`, current stage, spawned child `@thread:<activeThreadId>` link, and next expected gate.",
            "3. Do NOT implement the change manually inside this chat thread — delegate deterministic execution to Spec Harness.",
          ].join("\n"),
        };
      }

      // decoded.kind === "flow"
      return {
        context: [
          `[Spec Harness — Chat Delivery Invocation (Start ${decoded.track} Delivery Flow)]`,
          `- Requested Track: ${decoded.track}`,
          `- Default Auto-Approve Plan: ${settings.autoApprovePlan}`,
          `- Enabled Worker Candidates: ${configuredWorkerCount}`,
          "",
          "Execution instructions:",
          "1. The user explicitly wants to run their delivery through **Spec Harness** on the `" +
            decoded.track +
            "` track.",
          "2. Call `spec_harness_status` (without `runId`) first to inspect the current project's active runs, discovered OpenSpec changes, and model cascade readiness.",
          "3. If a matching OpenSpec change already exists (and is unambiguous, or named in the user's message), call `spec_harness_start_run` with `{ changeId, track: \"" +
            decoded.track +
            "\" }` right away (if worker cascade is empty, offer or call `spec_harness_configure({ action: \"seed_cascades\" })`).",
          "4. If NO OpenSpec change exists yet for the user's request, help draft the OpenSpec change under `openspec/changes/<changeId>/` (or confirm which existing change to run) and then launch it with `spec_harness_start_run`.",
          "5. Throughout delivery, handle approvals, clarifications, model switches, and retries right inside this chat using `spec_harness_control` and `spec_harness_configure`.",
        ].join("\n"),
      };
    },
  });
}
