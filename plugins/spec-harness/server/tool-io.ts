import { z } from "zod";
import type {
  FindingRecord,
  GateRunSummary,
  RunRecord,
  WaveRecord,
} from "../lib/schemas.ts";

export const toolDetailModeSchema = z
  .enum(["concise", "detailed"])
  .describe(
    "Response verbosity: 'concise' (default, compact ~1/3 tokens stripping null/empty noise and hashes) or 'detailed' (full metadata, fingerprints, and expanded records).",
  );
export type ToolDetailMode = z.infer<typeof toolDetailModeSchema>;

export const DEFAULT_TOOL_MAX_CHARS = 16_000;

export interface StructuredToolErrorIssue {
  readonly path: string;
  readonly message: string;
}

export interface StructuredToolErrorBody {
  readonly code: string;
  readonly message: string;
  readonly issues?: readonly StructuredToolErrorIssue[];
  readonly recoveryHint?: string;
  readonly retryable: boolean;
}

const PRESERVED_TOP_LEVEL_ARRAYS = new Set([
  "actions",
  "activeCooldowns",
  "activeRuns",
  "availableOpenSpecChanges",
  "changedFiles",
  "changes",
  "createdFiles",
  "holdouts",
  "issues",
  "models",
  "providers",
  "results",
  "runs",
  "skills",
  "violations",
  "waves",
]);

const PRESERVED_NESTED_ARRAYS = new Set(["models", "results", "issues"]);

export function compactPayloadForAgent(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => compactPayloadForAgent(item, depth + 1));
  }
  if (typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(record)) {
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) {
      if (raw.length === 0) {
        const keepEmpty =
          depth === 0
            ? PRESERVED_TOP_LEVEL_ARRAYS.has(key)
            : PRESERVED_NESTED_ARRAYS.has(key);
        if (!keepEmpty) continue;
        out[key] = [];
        continue;
      }
      out[key] = raw.map((item) => compactPayloadForAgent(item, depth + 1));
      continue;
    }
    if (typeof raw === "object") {
      const compacted = compactPayloadForAgent(raw, depth + 1);
      if (
        compacted !== null &&
        typeof compacted === "object" &&
        !Array.isArray(compacted) &&
        Object.keys(compacted as Record<string, unknown>).length === 0 &&
        key !== "example" &&
        key !== "params" &&
        key !== "specs" &&
        key !== "configuredStageCounts"
      ) {
        continue;
      }
      out[key] = compacted;
      continue;
    }
    out[key] = raw;
  }
  return out;
}

export function serializeToolText(
  payload: unknown,
  options?: {
    readonly detail?: ToolDetailMode;
    readonly maxChars?: number;
    readonly hintOnTruncate?: string;
    readonly compact?: boolean;
  },
): string {
  const maxChars = Math.max(512, options?.maxChars ?? DEFAULT_TOOL_MAX_CHARS);
  const shouldCompact = options?.compact ?? (options?.detail ?? "concise") === "concise";
  let serialized: string;
  if (typeof payload === "string") {
    serialized = payload;
  } else {
    const normalized = shouldCompact ? compactPayloadForAgent(payload, 0) : payload;
    serialized = JSON.stringify(normalized);
  }
  if (serialized.length <= maxChars) {
    return serialized;
  }
  const hint =
    options?.hintOnTruncate ??
    `Output exceeded tool budget (${maxChars} chars). Retry with detail="concise" or narrower filters (providerId, query, files, activeOnly, limit).`;
  const baseEnvelope = {
    truncated: true,
    originalChars: serialized.length,
    maxChars,
    hint,
  };
  let lo = 0;
  let hi = Math.min(serialized.length, maxChars);
  let best = JSON.stringify({ ...baseEnvelope, preview: "" });
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = JSON.stringify({
      ...baseEnvelope,
      preview: serialized.slice(0, mid),
    });
    if (candidate.length <= maxChars) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function buildToolResult(
  payload: unknown,
  options?: {
    readonly isError?: boolean;
    readonly detail?: ToolDetailMode;
    readonly maxChars?: number;
    readonly hintOnTruncate?: string;
    readonly compact?: boolean;
  },
) {
  return {
    content: [
      {
        type: "text" as const,
        text: serializeToolText(payload, options),
      },
    ],
    ...(options?.isError ? { isError: true } : {}),
  };
}

export function formatGateSummaryForAgent(
  gate: GateRunSummary | null | undefined,
  detail: ToolDetailMode,
): Record<string, unknown> | null {
  if (!gate) return null;
  const tailCap = detail === "detailed" ? 2_000 : 800;
  const results = gate.results.map((r) => ({
    id: r.id,
    name: r.name,
    command: r.command,
    passed: r.passed,
    exitCode: r.exitCode,
    durationMs: r.durationMs,
    ...(r.timedOut ? { timedOut: true } : {}),
    ...(!r.passed && r.outputTail
      ? { outputTail: r.outputTail.slice(-tailCap) }
      : {}),
  }));
  if (detail === "detailed") {
    return {
      kind: gate.kind,
      passed: gate.passed,
      treeTampered: gate.treeTampered,
      beforeFingerprint: gate.beforeFingerprint,
      afterFingerprint: gate.afterFingerprint,
      results,
      ranAt: gate.ranAt,
    };
  }
  return {
    kind: gate.kind,
    passed: gate.passed,
    ...(gate.treeTampered
      ? {
          treeTampered: true,
          beforeHeadSha: gate.beforeFingerprint?.headSha ?? null,
          afterHeadSha: gate.afterFingerprint?.headSha ?? null,
        }
      : {}),
    results,
  };
}

export function deriveRunNextHint(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly openBlockingCount: number;
  readonly pendingAmendmentsCount: number;
  readonly pendingClarificationsCount: number;
}): string {
  const {
    run,
    waves,
    openBlockingCount,
    pendingAmendmentsCount,
    pendingClarificationsCount,
  } = params;
  if (run.status === "completed") {
    return "Delivery completed and archived.";
  }
  if (pendingClarificationsCount > 0) {
    return `${pendingClarificationsCount} pending clarification(s) — answer via clarify.answer or dismiss via clarify.dismiss.`;
  }
  if (pendingAmendmentsCount > 0) {
    return `${pendingAmendmentsCount} pending spec amendment(s) — decide via amendment.approve or amendment.reject.`;
  }
  if (
    run.stage === "plan" &&
    run.planStatus === "draft" &&
    run.status === "waiting_approval"
  ) {
    return "Wave DAG plan draft ready — review waves[] and call plan.approve (optional edited waves[]) or plan.reject.";
  }
  const failedWaves = waves.filter((w) => w.status === "failed");
  if (failedWaves.length > 0 && run.status === "blocked") {
    const keys = failedWaves.map((w) => w.waveKey || `w${w.seq}`).join(", ");
    return `Failed wave(s) [${keys}] — inspect error/worktree and call wave.retry, run.switch_model, or run.rollback.`;
  }
  if (run.status === "blocked") {
    return "Run blocked — inspect blockedReason, resolve or switch model (run.switch_model), then call run.resume.";
  }
  if (run.status === "paused") {
    return "Run paused — call run.resume to continue execution.";
  }
  if (run.status === "waiting_agent") {
    return `Stage "${run.stage}" running on ${run.activeThreadId ? `@thread:${run.activeThreadId}` : "active worker thread"}${openBlockingCount > 0 ? ` (${openBlockingCount} open P0/P1 findings)` : ""}.`;
  }
  return `Stage "${run.stage}" (${run.status}) — call run.advance to drive next step if needed.`;
}

export function classifyStructuredToolError(
  err: unknown,
  context?: {
    readonly toolName?: string;
    readonly action?: string;
    readonly code?: string;
    readonly hint?: string;
    readonly issues?: readonly StructuredToolErrorIssue[];
  },
): StructuredToolErrorBody {
  if (err instanceof z.ZodError) {
    const issues: StructuredToolErrorIssue[] = err.issues.slice(0, 8).map((i) => ({
      path: i.path.join(".") || "(root)",
      message: i.message,
    }));
    const recoveryHint = context?.action
      ? `Fix the listed parameter issues and retry, or call action="schema" with {"action":"${context.action}"} for exact params & example.`
      : context?.toolName
        ? `Fix the listed parameter issues and call ${context.toolName} again.`
        : "Fix the listed parameter issues and retry.";
    return {
      code: "invalid_params",
      message: `Invalid parameters: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      issues,
      recoveryHint,
      retryable: true,
    };
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const explicitCode = context?.code;
  const explicitHint = context?.hint;
  const explicitIssues = context?.issues;

  if (explicitCode) {
    const retryable =
      explicitCode === "invalid_value" ||
      explicitCode === "invalid_params" ||
      explicitCode === "missing_required" ||
      explicitCode === "unknown_action" ||
      explicitCode === "invalid_wave_dag";
    return {
      code: explicitCode,
      message: rawMessage,
      ...(explicitIssues && explicitIssues.length > 0 ? { issues: explicitIssues } : {}),
      ...(explicitHint ? { recoveryHint: explicitHint } : {}),
      retryable,
    };
  }

  if (/permission denied|cannot run from inside|may only inspect|forbidden/i.test(rawMessage)) {
    return {
      code: "permission_denied",
      message: rawMessage,
      recoveryHint:
        "This thread does not have permission for that operation. Managed stage threads may only use their assigned stage tools and read-only spec_harness_status.",
      retryable: false,
    };
  }

  if (
    /cycle|dependsOn|allowedScope|overlap|parallel_slices|waveKey|invalid wave dag/i.test(
      rawMessage,
    )
  ) {
    return {
      code: "invalid_wave_dag",
      message: rawMessage,
      recoveryHint:
        "Ensure waveKeys are unique alphanumeric/dash/underscore IDs, dependsOn only references earlier waves with no cycles, and every concurrent parallel_slices sibling declares a non-empty disjoint allowedScope (move shared files to an earlier serial wave). Then retry spec_harness_submit_plan.",
      retryable: true,
    };
  }

  if (/tree tampered|modified files during read-only/i.test(rawMessage)) {
    return {
      code: "workspace_tampered",
      message: rawMessage,
      recoveryHint:
        "Read-only stages must not create, edit, or delete workspace files. Do not mutate the repository.",
      retryable: false,
    };
  }

  if (/no active spec harness run|not found/i.test(rawMessage)) {
    return {
      code: "not_found",
      message: rawMessage,
      recoveryHint:
        "Call spec_harness_status to inspect bound or active runs and confirm the exact runId / target ID.",
      retryable: false,
    };
  }

  if (
    /expected stage|not waiting|not active|not the current active|already completed|paused|draft/i.test(
      rawMessage,
    )
  ) {
    return {
      code: "invalid_stage_state",
      message: rawMessage,
      recoveryHint:
        "Call spec_harness_status to check the run's current stage and status; stop if the stage has already advanced or paused.",
      retryable: false,
    };
  }

  return {
    code: "tool_failed",
    message: rawMessage,
    ...(explicitHint ? { recoveryHint: explicitHint } : {}),
    retryable: false,
  };
}

export function buildToolErrorResult(
  err: unknown,
  context?: {
    readonly toolName?: string;
    readonly action?: string;
    readonly code?: string;
    readonly hint?: string;
    readonly issues?: readonly StructuredToolErrorIssue[];
  },
) {
  const body = classifyStructuredToolError(err, context);
  return buildToolResult({ ok: false, error: body }, { isError: true, compact: true });
}

export function summarizeFindingForAgent(f: FindingRecord, detail: ToolDetailMode) {
  if (detail === "detailed") return f;
  return {
    id: f.id,
    chainKey: f.chainKey,
    severity: f.severity,
    dimension: f.dimension,
    ...(f.file ? { file: f.file } : {}),
    ...(f.line ? { line: f.line } : {}),
    title: f.title,
    detail: f.detail,
    ...(f.fix ? { fix: f.fix } : {}),
    status: f.status,
  };
}
