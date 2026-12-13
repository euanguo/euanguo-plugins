import type { PluginRpcContract, StandardSchemaV1 } from "@get-bb/plugin-sdk";
import type { SwarmBoardSnapshot } from "../lib/swarm-contract.ts";
import type {
  ArtifactPreviewResult,
  NativeSubagentEntry,
  PlanStep,
  PlanStepStatus,
  ThreadBadgeSummary,
  ThreadPlanSnapshot,
  ThreadTelemetrySnapshot,
} from "../lib/telemetry-contract.ts";

function clientSchema<T>(
  validate: (value: unknown) => { readonly value: T } | { readonly issues: readonly { readonly message: string }[] },
): StandardSchemaV1<T, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "antigravity-pro",
      validate,
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateThreadIdInput(value: unknown) {
  if (!isPlainObject(value)) {
    return { issues: [{ message: "Expected object input" }] };
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || typeof value.threadId !== "string" || value.threadId.length === 0) {
    return { issues: [{ message: "Expected non-empty threadId" }] };
  }
  return { value: { threadId: value.threadId } };
}

function validateBadgeKeysInput(value: unknown) {
  if (!isPlainObject(value)) {
    return { issues: [{ message: "Expected object input" }] };
  }
  const keys = Object.keys(value);
  if (
    keys.length !== 1 ||
    !Array.isArray(value.keys) ||
    value.keys.length > 200 ||
    !value.keys.every((item): item is string => typeof item === "string" && item.length > 0)
  ) {
    return { issues: [{ message: "Expected keys array of non-empty strings (max 200)" }] };
  }
  return { value: { keys: value.keys } };
}

function validateArtifactPreviewInput(value: unknown) {
  if (!isPlainObject(value)) {
    return { issues: [{ message: "Expected object input" }] };
  }
  const keys = Object.keys(value);
  if (
    keys.length !== 3 ||
    typeof value.threadId !== "string" ||
    value.threadId.length === 0 ||
    typeof value.relativePath !== "string" ||
    value.relativePath.length === 0 ||
    (value.mode !== "text" && value.mode !== "image")
  ) {
    return { issues: [{ message: "Expected threadId, relativePath, and mode ('text' | 'image')" }] };
  }
  return {
    value: {
      threadId: value.threadId,
      relativePath: value.relativePath,
      mode: value.mode as "text" | "image",
    },
  };
}

function passthroughOutputSchema<T>(): StandardSchemaV1<T, T> {
  return clientSchema<T>((value) => ({ value: value as T }));
}

/**
 * Zero-`zod` frontend RPC contracts matching `swarmRpcContract` and
 * `telemetryRpcContract` method names, input validation, and cache tags.
 */
export const swarmClientRpcContract = {
  getSwarmBoard: {
    input: clientSchema<{ threadId: string }>(validateThreadIdInput),
    output: passthroughOutputSchema<SwarmBoardSnapshot>(),
    tags: ({ threadId }: { threadId: string }) => [`swarm:${threadId}`],
  },
} as const satisfies PluginRpcContract;

export const telemetryClientRpcContract = {
  getThreadTelemetry: {
    input: clientSchema<{ threadId: string }>(validateThreadIdInput),
    output: passthroughOutputSchema<ThreadTelemetrySnapshot>(),
    tags: ({ threadId }: { threadId: string }) => [`telemetry:${threadId}`],
  },
  listThreadsBadgeTelemetry: {
    input: clientSchema<{ keys: string[] }>(validateBadgeKeysInput),
    output: passthroughOutputSchema<Record<string, ThreadBadgeSummary>>(),
    keyTags: (threadId: string) => [`telemetry:${threadId}`],
  },
  getArtifactPreview: {
    input: clientSchema<{ threadId: string; relativePath: string; mode: "text" | "image" }>(
      validateArtifactPreviewInput,
    ),
    output: passthroughOutputSchema<ArtifactPreviewResult>(),
  },
} as const satisfies PluginRpcContract;

export function swarmMentionPattern(agent: string): RegExp {
  const escaped = agent.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  return new RegExp(String.raw`(?<![\p{L}\p{N}_@-])@${escaped}(?![\p{L}\p{N}_-])`, "u");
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
