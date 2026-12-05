import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const planStepStatusSchema = z.enum([
  "in_progress",
  "pending",
  "done",
  "skipped",
  "failed",
]);

export type PlanStepStatus = z.infer<typeof planStepStatusSchema>;

export const planStepSchema = z
  .object({
    title: z.string(),
    status: planStepStatusSchema,
  })
  .strict();

export type PlanStep = z.infer<typeof planStepSchema>;

export const threadPlanSnapshotSchema = z
  .object({
    revisionKey: z.string().nullable(),
    steps: z.array(planStepSchema),
    total: z.number().int().nonnegative(),
    doneCount: z.number().int().nonnegative(),
    inProgressCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    pendingCount: z.number().int().nonnegative(),
    activeStepTitle: z.string().nullable(),
    modeReason: z.string().nullable(),
    modeEnteredAt: z.number().nullable(),
    planMarkdown: z.string().nullable(),
    planSummary: z.string().nullable(),
    planUpdatedAt: z.number().nullable(),
    planSeq: z.number().int().nullable(),
    stepsSeq: z.number().int().nullable(),
    source: z.enum(["events", "transcript", "none"]),
  })
  .strict();

export type ThreadPlanSnapshot = z.infer<typeof threadPlanSnapshotSchema>;

export const compactionCheckpointSchema = z
  .object({
    stepIndex: z.number().int().nonnegative(),
    beforeTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    createdAt: z.string().nullable(),
  })
  .strict();

export type CompactionCheckpointRecord = z.infer<typeof compactionCheckpointSchema>;

export const cacheDropSchema = z
  .object({
    stepIndex: z.number().int().nonnegative(),
    prevCacheRead: z.number().int().nonnegative(),
    nextCacheRead: z.number().int().nonnegative(),
    nextInput: z.number().int().nonnegative(),
    createdAt: z.string().nullable(),
  })
  .strict();

export type CacheDropRecord = z.infer<typeof cacheDropSchema>;

export const activeRetrySchema = z
  .object({
    attempt: z.number().int().positive(),
    error: z.string(),
    createdAt: z.string().nullable(),
    stepIndex: z.number().int().nonnegative(),
  })
  .strict();

export type ActiveRetryRecord = z.infer<typeof activeRetrySchema>;

export const threadUsageTelemetrySchema = z
  .object({
    model: z.string().nullable(),
    stepsCount: z.number().int().nonnegative(),
    lastInputTokens: z.number().int().nonnegative(),
    lastCacheReadTokens: z.number().int().nonnegative(),
    lastOutputTokens: z.number().int().nonnegative(),
    totalInputTokens: z.number().int().nonnegative(),
    totalCacheReadTokens: z.number().int().nonnegative(),
    totalOutputTokens: z.number().int().nonnegative(),
    lastCacheHitRate: z.number().min(0).max(1).nullable(),
    overallCacheHitRate: z.number().min(0).max(1).nullable(),
    contextUsedTokens: z.number().int().nonnegative().nullable(),
    contextWindowTokens: z.number().int().nonnegative().nullable(),
    compactionCount: z.number().int().nonnegative(),
    checkpoints: z.array(compactionCheckpointSchema),
    cacheDrops: z.array(cacheDropSchema),
    activeRetry: activeRetrySchema.nullable(),
    retryCount: z.number().int().nonnegative(),
    recentCrashPath: z.string().nullable(),
    recentCrashAt: z.string().nullable(),
  })
  .strict();

export type ThreadUsageTelemetry = z.infer<typeof threadUsageTelemetrySchema>;

export const artifactEntrySchema = z
  .object({
    id: z.string(),
    kind: z.enum(["plan", "markdown", "image", "step-output", "file"]),
    name: z.string(),
    relativePath: z.string().nullable(),
    hostPath: z.string().nullable(),
    summary: z.string().nullable(),
    userFacing: z.boolean(),
    requestFeedback: z.boolean(),
    updatedAt: z.string().nullable(),
    sizeBytes: z.number().int().nonnegative().nullable(),
    inlineText: z.string().nullable(),
    seq: z.number().int().nullable(),
  })
  .strict();

export type ArtifactEntry = z.infer<typeof artifactEntrySchema>;

export const pendingFeedbackSchema = z
  .object({
    name: z.string(),
    summary: z.string().nullable(),
    hostPath: z.string().nullable(),
    relativePath: z.string().nullable(),
    updatedAt: z.string().nullable(),
  })
  .strict();

export type PendingFeedback = z.infer<typeof pendingFeedbackSchema>;

export const skillLoadEntrySchema = z
  .object({
    name: z.string(),
    path: z.string(),
    count: z.number().int().positive(),
    firstSeq: z.number().int().nullable(),
  })
  .strict();

export type SkillLoadEntry = z.infer<typeof skillLoadEntrySchema>;

export const nativeSubagentEntrySchema = z
  .object({
    conversationId: z.string(),
    typeName: z.string().nullable(),
    role: z.string().nullable(),
    state: z.string(),
    spawnStepIndex: z.number().int().nullable(),
    title: z.string().nullable(),
    stepCount: z.number().int().nonnegative().nullable(),
    workspaceUris: z.array(z.string()),
    notFullyIdle: z.boolean(),
    killed: z.boolean(),
  })
  .strict();

export type NativeSubagentEntry = z.infer<typeof nativeSubagentEntrySchema>;

export const bbChildThreadEntrySchema = z
  .object({
    threadId: z.string(),
    title: z.string().nullable(),
    status: z.string().nullable(),
    spawnCount: z.number().int().nonnegative(),
    waitCount: z.number().int().nonnegative(),
    waitTimeoutCount: z.number().int().nonnegative(),
    lastSummary: z.string().nullable(),
    lastSeq: z.number().int().nullable(),
  })
  .strict();

export type BbChildThreadEntry = z.infer<typeof bbChildThreadEntrySchema>;

export const scheduleTimerEntrySchema = z
  .object({
    id: z.string(),
    kind: z.enum(["cron", "oneshot", "task"]),
    label: z.string(),
    prompt: z.string().nullable(),
    status: z.enum(["active", "completed", "failed", "unknown"]),
    detail: z.string().nullable(),
    seq: z.number().int().nullable(),
  })
  .strict();

export type ScheduleTimerEntry = z.infer<typeof scheduleTimerEntrySchema>;

export const agentMessageEntrySchema = z
  .object({
    id: z.string(),
    sender: z.string(),
    title: z.string().nullable(),
    preview: z.string(),
    timestamp: z.string().nullable(),
    priority: z.string().nullable(),
  })
  .strict();

export type AgentMessageEntry = z.infer<typeof agentMessageEntrySchema>;

export const milestoneEntrySchema = z
  .object({
    id: z.string(),
    kind: z.enum(["plan", "compaction", "artifact", "retry", "subagent"]),
    title: z.string(),
    detail: z.string().nullable(),
    seq: z.number().int(),
    createdAt: z.number().nullable(),
    turnId: z.string().nullable(),
  })
  .strict();

export type MilestoneEntry = z.infer<typeof milestoneEntrySchema>;

export const localThreadTelemetrySchema = z
  .object({
    exists: z.boolean(),
    providerThreadId: z.string().nullable(),
    planFallback: z
      .object({
        steps: z.array(planStepSchema),
        stepsUpdatedAt: z.number().nullable(),
        modeReason: z.string().nullable(),
        planMarkdown: z.string().nullable(),
        planUpdatedAt: z.number().nullable(),
      })
      .strict(),
    usage: threadUsageTelemetrySchema,
    artifacts: z.array(artifactEntrySchema),
    subagents: z.array(nativeSubagentEntrySchema),
    messages: z.array(agentMessageEntrySchema),
    transcriptMtimeMs: z.number().nullable(),
  })
  .strict();

export type LocalThreadTelemetry = z.infer<typeof localThreadTelemetrySchema>;

export const threadTelemetrySnapshotSchema = z
  .object({
    threadId: z.string(),
    providerId: z.string().nullable(),
    providerThreadId: z.string().nullable(),
    hostId: z.string().nullable(),
    hostReachable: z.boolean(),
    plan: threadPlanSnapshotSchema,
    usage: threadUsageTelemetrySchema,
    artifacts: z.array(artifactEntrySchema),
    pendingFeedback: pendingFeedbackSchema.nullable(),
    skills: z.array(skillLoadEntrySchema),
    subagents: z.array(nativeSubagentEntrySchema),
    childThreads: z.array(bbChildThreadEntrySchema),
    timers: z.array(scheduleTimerEntrySchema),
    messages: z.array(agentMessageEntrySchema),
    milestones: z.array(milestoneEntrySchema),
    turnModels: z.record(z.string(), z.string()),
    updatedAt: z.number(),
  })
  .strict();

export type ThreadTelemetrySnapshot = z.infer<typeof threadTelemetrySnapshotSchema>;

export const threadBadgeSummarySchema = z
  .object({
    threadId: z.string(),
    planDone: z.number().int().nonnegative(),
    planTotal: z.number().int().nonnegative(),
    planActive: z.boolean(),
    planFailed: z.number().int().nonnegative(),
    activeBgCount: z.number().int().nonnegative(),
    activeRetryAttempt: z.number().int().nonnegative(),
    cacheHitRate: z.number().min(0).max(1).nullable(),
    pendingFeedback: z.boolean(),
  })
  .strict();

export type ThreadBadgeSummary = z.infer<typeof threadBadgeSummarySchema>;

export const artifactPreviewResultSchema = z
  .object({
    ok: z.boolean(),
    mode: z.enum(["text", "image"]),
    relativePath: z.string(),
    hostPath: z.string().nullable(),
    content: z.string().nullable(),
    mimeType: z.string().nullable(),
    truncated: z.boolean(),
    error: z.string().nullable(),
  })
  .strict();

export type ArtifactPreviewResult = z.infer<typeof artifactPreviewResultSchema>;

export const telemetryHostContract = {
  readThreadLocalTelemetry: {
    experimental_retryable: true,
    input: z
      .object({
        providerThreadId: z.string().min(1),
      })
      .strict(),
    output: localThreadTelemetrySchema,
  },
  readThreadArtifactPreview: {
    experimental_retryable: true,
    input: z
      .object({
        providerThreadId: z.string().min(1),
        relativePath: z.string().min(1),
        mode: z.enum(["text", "image"]),
      })
      .strict(),
    output: artifactPreviewResultSchema,
  },
} as const satisfies PluginRpcContract;

export const telemetryRpcContract = {
  getThreadTelemetry: {
    input: z
      .object({
        threadId: z.string().min(1),
      })
      .strict(),
    output: threadTelemetrySnapshotSchema,
    tags: ({ threadId }: { threadId: string }) => [`telemetry:${threadId}`],
  },
  listThreadsBadgeTelemetry: {
    input: z
      .object({
        keys: z.array(z.string().min(1)).max(200),
      })
      .strict(),
    output: z.record(z.string(), threadBadgeSummarySchema),
    keyTags: (threadId: string) => [`telemetry:${threadId}`],
  },
  getArtifactPreview: {
    input: z
      .object({
        threadId: z.string().min(1),
        relativePath: z.string().min(1),
        mode: z.enum(["text", "image"]),
      })
      .strict(),
    output: artifactPreviewResultSchema,
  },
} as const satisfies PluginRpcContract;

export function emptyUsageTelemetry(): ThreadUsageTelemetry {
  return {
    model: null,
    stepsCount: 0,
    lastInputTokens: 0,
    lastCacheReadTokens: 0,
    lastOutputTokens: 0,
    totalInputTokens: 0,
    totalCacheReadTokens: 0,
    totalOutputTokens: 0,
    lastCacheHitRate: null,
    overallCacheHitRate: null,
    contextUsedTokens: null,
    contextWindowTokens: null,
    compactionCount: 0,
    checkpoints: [],
    cacheDrops: [],
    activeRetry: null,
    retryCount: 0,
    recentCrashPath: null,
    recentCrashAt: null,
  };
}

export function emptyPlanSnapshot(): ThreadPlanSnapshot {
  return {
    revisionKey: null,
    steps: [],
    total: 0,
    doneCount: 0,
    inProgressCount: 0,
    skippedCount: 0,
    failedCount: 0,
    pendingCount: 0,
    activeStepTitle: null,
    modeReason: null,
    modeEnteredAt: null,
    planMarkdown: null,
    planSummary: null,
    planUpdatedAt: null,
    planSeq: null,
    stepsSeq: null,
    source: "none",
  };
}

export function emptyLocalThreadTelemetry(
  providerThreadId: string | null = null,
): LocalThreadTelemetry {
  return {
    exists: false,
    providerThreadId,
    planFallback: {
      steps: [],
      stepsUpdatedAt: null,
      modeReason: null,
      planMarkdown: null,
      planUpdatedAt: null,
    },
    usage: emptyUsageTelemetry(),
    artifacts: [],
    subagents: [],
    messages: [],
    transcriptMtimeMs: null,
  };
}

export function emptyThreadTelemetrySnapshot(
  threadId: string,
  providerId: string | null = null,
): ThreadTelemetrySnapshot {
  return {
    threadId,
    providerId,
    providerThreadId: null,
    hostId: null,
    hostReachable: false,
    plan: emptyPlanSnapshot(),
    usage: emptyUsageTelemetry(),
    artifacts: [],
    pendingFeedback: null,
    skills: [],
    subagents: [],
    childThreads: [],
    timers: [],
    messages: [],
    milestones: [],
    turnModels: {},
    updatedAt: Date.now(),
  };
}

export function normalizePlanStepStatus(rawStatus: unknown): PlanStepStatus {
  if (typeof rawStatus !== "string") return "pending";
  const normalized = rawStatus.trim().toLowerCase();
  switch (normalized) {
    case "in_progress":
    case "active":
      return "in_progress";
    case "done":
    case "completed":
      return "done";
    case "skipped":
      return "skipped";
    case "failed":
      return "failed";
    case "pending":
    default:
      return "pending";
  }
}

/**
 * Parses `update_steps` step inputs from either an array or a JSON-encoded string.
 */
export function parsePlanStepsInput(rawSteps: unknown): PlanStep[] {
  let candidate: unknown = rawSteps;
  if (typeof rawSteps === "string") {
    const trimmed = rawSteps.trim();
    if (!trimmed) return [];
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(candidate)) return [];
  const steps: PlanStep[] = [];
  for (const item of candidate) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawTitle =
      typeof obj.title === "string"
        ? obj.title
        : typeof obj.step === "string"
          ? obj.step
          : "";
    const title = rawTitle.trim();
    if (!title) continue;
    steps.push({
      title,
      status: normalizePlanStepStatus(obj.status),
    });
  }
  return steps;
}

export function summarizePlanSteps(
  steps: readonly PlanStep[],
): Pick<
  ThreadPlanSnapshot,
  | "revisionKey"
  | "steps"
  | "total"
  | "doneCount"
  | "inProgressCount"
  | "skippedCount"
  | "failedCount"
  | "pendingCount"
  | "activeStepTitle"
> {
  let doneCount = 0;
  let inProgressCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  let activeStepTitle: string | null = null;
  let firstPendingTitle: string | null = null;
  let firstFailedTitle: string | null = null;

  for (const step of steps) {
    switch (step.status) {
      case "done":
        doneCount += 1;
        break;
      case "in_progress":
        inProgressCount += 1;
        if (activeStepTitle === null) activeStepTitle = step.title;
        break;
      case "skipped":
        skippedCount += 1;
        break;
      case "failed":
        failedCount += 1;
        if (firstFailedTitle === null) firstFailedTitle = step.title;
        break;
      case "pending":
        pendingCount += 1;
        if (firstPendingTitle === null) firstPendingTitle = step.title;
        break;
      default: {
        const _exhaustive: never = step.status;
        return _exhaustive;
      }
    }
  }

  const normalizedSteps = steps.map((s) => ({ title: s.title, status: s.status }));
  const revisionKey =
    normalizedSteps.length > 0
      ? normalizedSteps.map((s) => `${s.status}:${s.title}`).join("|")
      : null;

  return {
    revisionKey,
    steps: normalizedSteps,
    total: normalizedSteps.length,
    doneCount,
    inProgressCount,
    skippedCount,
    failedCount,
    pendingCount,
    activeStepTitle: activeStepTitle ?? firstFailedTitle ?? firstPendingTitle,
  };
}

export function extractPlanSummaryLine(planMarkdown: string | null): string | null {
  if (!planMarkdown) return null;
  for (const line of planMarkdown.split(/\r?\n/)) {
    const cleaned = line
      .replace(/^#+\s*/, "")
      .replace(/^\*\*|\*\*$/g, "")
      .trim();
    if (!cleaned || /^[-=]{3,}$/.test(cleaned)) continue;
    return cleaned.length > 140 ? `${cleaned.slice(0, 137)}...` : cleaned;
  }
  return null;
}

export function isNativeSubagentKilled(sub: NativeSubagentEntry): boolean {
  return sub.killed || sub.state === "SUBAGENT_STATE_KILLED" || sub.state === "KILLED";
}

export function isNativeSubagentActive(sub: NativeSubagentEntry): boolean {
  if (isNativeSubagentKilled(sub)) return false;
  if (sub.notFullyIdle) return true;
  if (sub.stepCount !== null) return false;
  return sub.state === "SUBAGENT_STATE_ALIVE";
}

export function toThreadBadgeSummary(
  snapshot: ThreadTelemetrySnapshot,
): ThreadBadgeSummary {
  const { plan, timers, subagents, childThreads, usage, pendingFeedback } = snapshot;
  const planActive =
    plan.inProgressCount > 0 || (plan.total > 0 && plan.pendingCount > 0);
  const activeSubagents = subagents.filter(isNativeSubagentActive).length;
  const activeTimers = timers.filter((t) => t.status === "active").length;
  const activeChildren = childThreads.filter(
    (c) => c.status === "active" || c.status === "running" || c.status === "starting" || c.status === "pending",
  ).length;

  return {
    threadId: snapshot.threadId,
    planDone: plan.doneCount + plan.skippedCount,
    planTotal: plan.total,
    planActive,
    planFailed: plan.failedCount,
    activeBgCount: activeSubagents + activeTimers + activeChildren,
    activeRetryAttempt: usage.activeRetry?.attempt ?? 0,
    cacheHitRate: usage.lastCacheHitRate ?? usage.overallCacheHitRate,
    pendingFeedback: pendingFeedback !== null,
  };
}
