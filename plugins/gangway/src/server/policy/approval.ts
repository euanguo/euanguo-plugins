import { createHash, randomUUID } from "node:crypto";
import { APPROVAL_SUMMARY_MAX_BYTES } from "../../shared/policy-rules.ts";
import { normalizeComparePath } from "../../shared/runtime-utils.ts";
import type { ApprovalSummary, PolicyTier, TransferDestination } from "../../shared/types.ts";
import type { ApprovalDecisionRecord, GangwayStore } from "../storage.ts";

export const APPROVAL_TTL_MS = 10 * 60 * 1000;

export interface ApprovalOperationBinding {
  readonly action: "pull" | "push" | "migrate" | "offload_verify" | "direct_apply";
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly mode?: string | null;
  readonly strategy?: string | null;
  readonly destination: string;
  readonly sourceBranch?: string | null;
  readonly targetBranch?: string | null;
  readonly paths?: readonly string[] | null;
  readonly directOverwrite?: boolean;
  readonly includeSecrets?: boolean;
}

/**
 * Deterministic canonical digest binding a server-issued approval requestId
 * to the exact operation parameters so tokens cannot be tampered or reused.
 */
export function computeApprovalDigest(binding: ApprovalOperationBinding): string {
  const canonical = {
    action: binding.action,
    sourceHostId: binding.sourceHostId.trim(),
    sourceRepoPath: normalizeComparePath(binding.sourceRepoPath),
    targetHostId: binding.targetHostId.trim(),
    targetRepoPath: normalizeComparePath(binding.targetRepoPath),
    mode: binding.mode ?? null,
    strategy: binding.strategy ?? null,
    destination: binding.destination,
    sourceBranch: binding.sourceBranch?.trim() || null,
    targetBranch: binding.targetBranch?.trim() || null,
    paths: binding.paths
      ? [...new Set(binding.paths.map((p) => p.normalize("NFC").replace(/\\/g, "/")))].sort()
      : null,
    directOverwrite: Boolean(binding.directOverwrite),
    includeSecrets: Boolean(binding.includeSecrets),
  };
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

function parseDecisionMeta(raw: string | null): {
  bindingDigest?: string;
  decision?: string;
  fallbackIsolated?: boolean;
} {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      return {
        ...(typeof obj.bindingDigest === "string" ? { bindingDigest: obj.bindingDigest } : {}),
        ...(typeof obj.decision === "string" ? { decision: obj.decision } : {}),
        ...(typeof obj.fallbackIsolated === "boolean"
          ? { fallbackIsolated: obj.fallbackIsolated }
          : {}),
      };
    }
  } catch {
    // Non-JSON legacy decision payload.
  }
  return {};
}

export interface ApprovalPayload extends ApprovalSummary {
  readonly moreCount: number;
}

export interface ApprovalUiAdapter {
  requestInput(
    request: {
      readonly threadId: string;
      readonly rendererId: string;
      readonly title: string;
      readonly payload: ApprovalPayload;
      readonly timeoutMs?: number;
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<
    | { readonly outcome: "submitted"; readonly value: unknown }
    | { readonly outcome: "cancelled"; readonly reason?: string }
  >;
}

export interface BuildApprovalSummaryInput {
  readonly requestId?: string;
  readonly action: ApprovalSummary["action"];
  readonly tier: PolicyTier;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly destination: TransferDestination | "direct_worktree";
  readonly summary: string;
  readonly estimatedWireBytes: number;
  readonly fileCount: number;
  readonly commitCount: number;
  readonly samplePaths: readonly string[];
  readonly reasons: readonly string[];
  readonly alternativeIsolatedOption?: string | null;
}

export interface ApprovalSummaryBuildResult {
  readonly payload: ApprovalPayload;
  readonly byteLength: number;
}

export interface ApprovalRequestResult {
  readonly status: "approved" | "rejected" | "cancelled" | "requires_ui_dialog";
  readonly requestId: string;
  readonly payload: ApprovalPayload;
  readonly byteLength: number;
  readonly decision: ApprovalDecisionRecord;
  readonly fallbackIsolated?: boolean;
}

const APPROVAL_RENDERER_ID = "gangway-approval";
const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function truncateUtf8(raw: string, maxBytes: number): string {
  const buf = Buffer.from(raw, "utf8");
  if (buf.byteLength <= maxBytes) return raw;
  const suffix = "...";
  const target = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let end = target;
  // Walk back from UTF-8 continuation bytes so output stays valid UTF-8.
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return `${buf.subarray(0, end).toString("utf8")}${suffix}`;
}

/**
 * Build a strictly bounded `<= 16 KiB` approval summary payload (well under
 * BB's 64 KiB `ui.requestInput` cap). Trims `samplePaths` by UTF-8 byte budget
 * and records omitted count in `moreCount`.
 */
export function buildApprovalSummary(
  input: BuildApprovalSummaryInput,
): ApprovalSummaryBuildResult {
  const requestId = input.requestId ?? `appr_${randomUUID().slice(0, 12)}`;
  const totalPaths = Math.max(input.fileCount, input.samplePaths.length);

  // Start by capping obviously oversized prose fields while reserving space for paths.
  let summaryText = truncateUtf8(input.summary, 1024);
  let reasons = input.reasons.slice(0, 12).map((r) => truncateUtf8(r, 512));
  let altOption =
    input.alternativeIsolatedOption !== undefined
      ? input.alternativeIsolatedOption
        ? truncateUtf8(input.alternativeIsolatedOption, 256)
        : null
      : input.destination === "direct_worktree"
        ? "Apply into an isolated worktree instead of touching your active branch."
        : null;

  const candidatePaths = input.samplePaths
    .slice(0, 200)
    .map((p) => truncateUtf8(p, 512));

  const buildPayload = (paths: readonly string[], moreCount: number): ApprovalPayload => ({
    requestId,
    action: input.action,
    tier: input.tier,
    sourceHostId: truncateUtf8(input.sourceHostId, 128),
    targetHostId: truncateUtf8(input.targetHostId, 128),
    destination: input.destination,
    summary: summaryText,
    estimatedWireBytes: Math.max(0, Math.floor(input.estimatedWireBytes)),
    fileCount: Math.max(0, Math.floor(input.fileCount)),
    commitCount: Math.max(0, Math.floor(input.commitCount)),
    samplePaths: paths,
    reasons,
    alternativeIsolatedOption: altOption,
    moreCount: Math.max(0, moreCount),
  });

  // Pack as many samplePaths as fit strictly inside APPROVAL_SUMMARY_MAX_BYTES.
  const keptPaths: string[] = [];
  let payload = buildPayload([], totalPaths);

  if (jsonByteLength(payload) > APPROVAL_SUMMARY_MAX_BYTES) {
    // Hard-trim prose fields if caller supplied extreme metadata.
    summaryText = truncateUtf8(summaryText, 256);
    reasons = reasons.slice(0, 3).map((r) => truncateUtf8(r, 160));
    altOption = altOption ? truncateUtf8(altOption, 128) : null;
    payload = buildPayload([], totalPaths);
  }

  for (let i = 0; i < candidatePaths.length; i += 1) {
    const nextPath = candidatePaths[i]!;
    const trialPaths = [...keptPaths, nextPath];
    const remaining = Math.max(0, totalPaths - trialPaths.length);
    const trial = buildPayload(trialPaths, remaining);
    if (jsonByteLength(trial) > APPROVAL_SUMMARY_MAX_BYTES) {
      break;
    }
    keptPaths.push(nextPath);
    payload = trial;
  }

  const finalMoreCount = Math.max(0, totalPaths - keptPaths.length);
  payload = buildPayload(keptPaths, finalMoreCount);
  const byteLength = jsonByteLength(payload);
  return { payload, byteLength };
}

function isApprovedValue(value: unknown): boolean {
  if (value === true) return true;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return record.approved === true || record.decision === "approve";
  }
  return false;
}

function isFallbackIsolatedValue(value: unknown): boolean {
  if (value && typeof value === "object") {
    return (value as Record<string, unknown>).fallbackIsolated === true;
  }
  return false;
}

/**
 * Bridges Tier-2 approvals to `bb.ui.requestInput` when a `threadId` is present,
 * returns structured `requires_ui_dialog` when called outside a thread, and
 * persists every decision in SQLite so offline/idle agents can read outcomes.
 */
export class ApprovalBridge {
  private readonly store: GangwayStore;
  private readonly ui: ApprovalUiAdapter | null;
  private readonly now: () => number;

  constructor(deps: {
    readonly store: GangwayStore;
    readonly ui?: ApprovalUiAdapter | null;
    readonly now?: () => number;
  }) {
    this.store = deps.store;
    this.ui = deps.ui ?? null;
    this.now = deps.now ?? (() => Date.now());
  }

  async requestApproval(
    input: BuildApprovalSummaryInput & {
      readonly threadId?: string | null;
      readonly jobId?: string | null;
      readonly binding?: ApprovalOperationBinding;
      readonly title?: string;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<ApprovalRequestResult> {
    const { payload, byteLength } = buildApprovalSummary(input);
    const summaryJson = JSON.stringify(payload);
    const bindingDigest = input.binding ? computeApprovalDigest(input.binding) : null;
    const pendingMetaJson = bindingDigest ? JSON.stringify({ bindingDigest }) : null;
    const threadId = input.threadId?.trim() || null;

    if (!threadId || !this.ui) {
      const decision = this.store.recordApprovalPending({
        requestId: payload.requestId,
        threadId,
        jobId: input.jobId ?? null,
        action: input.action,
        summaryJson,
        decidedValueJson: pendingMetaJson,
        outcome: "pending",
        reason: threadId
          ? "Approval UI bridge is unavailable in this context; confirm in the dialog."
          : "No thread context attached; please review and confirm in the dialog.",
      });
      return {
        status: "requires_ui_dialog",
        requestId: payload.requestId,
        payload,
        byteLength,
        decision,
      };
    }

    this.store.recordApprovalPending({
      requestId: payload.requestId,
      threadId,
      jobId: input.jobId ?? null,
      action: input.action,
      summaryJson,
      decidedValueJson: pendingMetaJson,
      outcome: "pending",
    });

    const title = input.title ?? `Approve Gangway ${input.action}`;
    const result = await this.ui.requestInput(
      {
        threadId,
        rendererId: APPROVAL_RENDERER_ID,
        title,
        payload,
        timeoutMs: input.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS,
      },
      { signal: input.signal },
    );

    if (result.outcome === "cancelled") {
      const decision = this.store.recordApprovalDecision({
        requestId: payload.requestId,
        threadId,
        jobId: input.jobId ?? null,
        action: input.action,
        outcome: "cancelled",
        reason: result.reason ?? "User cancelled approval prompt.",
        summaryJson,
      });
      return {
        status: "cancelled",
        requestId: payload.requestId,
        payload,
        byteLength,
        decision,
      };
    }

    const approved = isApprovedValue(result.value);
    const fallbackIsolated = !approved && isFallbackIsolatedValue(result.value);
    const decidedValueJson = (() => {
      try {
        return truncateUtf8(JSON.stringify(result.value), 4096);
      } catch {
        return null;
      }
    })();
    const decision = this.store.recordApprovalDecision({
      requestId: payload.requestId,
      threadId,
      jobId: input.jobId ?? null,
      action: input.action,
      outcome: approved ? "approved" : "rejected",
      reason: approved
        ? "Approved by user."
        : fallbackIsolated
          ? "User selected isolated worktree fallback."
          : "Rejected by user.",
      summaryJson,
      decidedValueJson,
    });
    return {
      status: approved ? "approved" : "rejected",
      requestId: payload.requestId,
      payload,
      byteLength,
      decision,
      ...(fallbackIsolated ? { fallbackIsolated: true } : {}),
    };
  }

  /**
   * Resolve a server-issued non-thread pending approval record (with 10-minute
   * TTL and single-resolution enforcement).
   */
  resolvePendingApproval(input: {
    readonly requestId: string;
    readonly decision: "approved" | "rejected" | "fallback_isolated";
    readonly nowMs?: number;
  }):
    | {
        readonly ok: true;
        readonly requestId: string;
        readonly outcome: "approved" | "rejected";
        readonly fallbackIsolated: boolean;
        readonly message: string;
      }
    | { readonly ok: false; readonly message: string } {
    const nowMs = input.nowMs ?? this.now();
    const record = this.store.getApprovalDecision(input.requestId);
    if (!record) {
      return { ok: false, message: `Approval request "${input.requestId}" was not found.` };
    }
    if (nowMs - record.createdAtMs > APPROVAL_TTL_MS) {
      return { ok: false, message: `Approval request "${input.requestId}" has expired; retry the action.` };
    }
    if (record.outcome !== "pending" && record.outcome !== "requires_ui_dialog") {
      return {
        ok: false,
        message: `Approval request "${input.requestId}" is already ${record.outcome}.`,
      };
    }
    const existingMeta = parseDecisionMeta(record.decidedValueJson);
    const fallbackIsolated = input.decision === "fallback_isolated";
    const outcome = input.decision === "rejected" ? "rejected" : "approved";
    const reason =
      input.decision === "approved"
        ? "Approved by user."
        : fallbackIsolated
          ? "User selected isolated worktree fallback."
          : "Rejected by user.";
    const decidedValueJson = JSON.stringify({
      ...(existingMeta.bindingDigest ? { bindingDigest: existingMeta.bindingDigest } : {}),
      decision: input.decision,
      fallbackIsolated,
    });
    this.store.recordApprovalDecision({
      requestId: record.requestId,
      threadId: record.threadId,
      jobId: record.jobId,
      action: record.action,
      outcome,
      reason,
      summaryJson: record.summaryJson,
      decidedValueJson,
    });
    return {
      ok: true,
      requestId: record.requestId,
      outcome,
      fallbackIsolated,
      message: reason,
    };
  }

  /**
   * Verify TTL, approved status, and exact canonical operation digest before
   * atomically consuming the token once in SQLite.
   */
  consumeApprovedRequest(input: {
    readonly requestId: string;
    readonly binding: ApprovalOperationBinding;
    readonly nowMs?: number;
  }):
    | { readonly ok: true; readonly fallbackIsolated: boolean }
    | { readonly ok: false; readonly message: string } {
    const nowMs = input.nowMs ?? this.now();
    const record = this.store.getApprovalDecision(input.requestId);
    if (!record) {
      return { ok: false, message: `Approval request "${input.requestId}" was not found.` };
    }
    if (nowMs - record.createdAtMs > APPROVAL_TTL_MS) {
      return { ok: false, message: `Approval request "${input.requestId}" has expired; please confirm again.` };
    }
    if (record.outcome !== "approved") {
      return {
        ok: false,
        message: `Approval request "${input.requestId}" is not approved (current status: ${record.outcome}).`,
      };
    }
    const meta = parseDecisionMeta(record.decidedValueJson);
    const expectedDigest = computeApprovalDigest(input.binding);
    if (!meta.bindingDigest || meta.bindingDigest !== expectedDigest) {
      return {
        ok: false,
        message: `Approval request "${input.requestId}" does not match the submitted operation parameters.`,
      };
    }
    const consumed = this.store.consumeApprovalDecision(input.requestId, nowMs);
    if (!consumed) {
      return {
        ok: false,
        message: `Approval request "${input.requestId}" has already been used.`,
      };
    }
    return { ok: true, fallbackIsolated: Boolean(meta.fallbackIsolated) };
  }
}
