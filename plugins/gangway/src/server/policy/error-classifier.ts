import type { ErrorCategory } from "../../shared/types.ts";

/**
 * 4-step safe-data error recovery payload aligned with `ai-ux-iron-laws` #4.
 */
export interface ClassifiedError {
  readonly category: ErrorCategory;
  readonly dataReassurance: string;
  readonly plainCause: string;
  readonly primaryActionLabel: string;
  readonly technicalDetail: string;
}

export class GangwayPolicyError extends Error {
  readonly category: ErrorCategory;
  readonly classified: ClassifiedError;

  constructor(category: ErrorCategory, message: string, technicalDetail?: string) {
    super(message);
    this.name = "GangwayPolicyError";
    this.category = category;
    this.classified = buildClassifiedError(category, technicalDetail ?? message);
  }
}

function truncateDetail(raw: string, maxChars = 400): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 3)}...`;
}

function extractMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function buildClassifiedError(
  category: ErrorCategory,
  technicalDetail: string,
): ClassifiedError {
  const detail = truncateDetail(technicalDetail);
  switch (category) {
    case "offline":
      return {
        category,
        dataReassurance: "No local files or branches were modified. Any completed chunks remain safely saved for resume.",
        plainCause: "The peer machine is currently offline or unreachable.",
        primaryActionLabel: "Retry when peer is online",
        technicalDetail: detail,
      };
    case "timeout":
      return {
        category,
        dataReassurance: "Your working tree and existing branches are untouched. Completed chunks are preserved for resume.",
        plainCause: "The transfer or probe waited too long for a response over the current link.",
        primaryActionLabel: "Resume transfer",
        technicalDetail: detail,
      };
    case "conflict_cas":
      return {
        category,
        dataReassurance: "No changes were overwritten. Your peer's newer commits or files remain intact.",
        plainCause: "The target reference or file changed since this transfer was prepared.",
        primaryActionLabel: "Refresh diff and retry",
        technicalDetail: detail,
      };
    case "policy_denied":
      return {
        category,
        dataReassurance: "No files or refs were changed.",
        plainCause: "This action is restricted to explicit human confirmation in the UI or CLI.",
        primaryActionLabel: "Review in UI or use isolated worktree",
        technicalDetail: detail,
      };
    case "path_outside_root":
      return {
        category,
        dataReassurance: "Nothing was written outside your allowed directories.",
        plainCause: "The target folder is outside the machine's allowed clone roots.",
        primaryActionLabel: "Choose an allowed folder",
        technicalDetail: detail,
      };
    case "secret_blocked":
      return {
        category,
        dataReassurance: "No credential or secret files were read, transferred, or overwritten.",
        plainCause: "Secret and credential files are blocked from automated agent transfers.",
        primaryActionLabel: "Remove secret files or sync manually in UI",
        technicalDetail: detail,
      };
    case "size_guard":
      return {
        category,
        dataReassurance: "No data has been sent yet.",
        plainCause: "The estimated transfer size exceeds your configured wire-guard threshold.",
        primaryActionLabel: "Approve transfer size",
        technicalDetail: detail,
      };
    case "disk_full":
      return {
        category,
        dataReassurance: "Existing repository files were preserved; partial transfer artifacts can be cleaned safely.",
        plainCause: "The target machine ran out of available disk space.",
        primaryActionLabel: "Free disk space and resume",
        technicalDetail: detail,
      };
    case "git_error":
      return {
        category,
        dataReassurance: "No active branch was overwritten; isolated refs and worktrees remain safe.",
        plainCause: "Git reported an error while inspecting, packing, or applying the repository data.",
        primaryActionLabel: "Inspect details and retry",
        technicalDetail: detail,
      };
    case "not_implemented":
      return {
        category,
        dataReassurance: "No repository data was changed.",
        plainCause: "This operation is not available yet in the current runtime.",
        primaryActionLabel: "Use supported fallback",
        technicalDetail: detail,
      };
    case "cancelled":
      return {
        category,
        dataReassurance: "No active branch was overwritten. Previously transferred chunks can be resumed or cleaned up.",
        plainCause: "The transfer was cancelled before finishing.",
        primaryActionLabel: "Resume or clean up",
        technicalDetail: detail,
      };
    case "unknown":
    default:
      return {
        category: "unknown",
        dataReassurance: "Your active branches were not modified. Check job status before retrying.",
        plainCause: "An unexpected error stopped this operation.",
        primaryActionLabel: "View details and retry",
        technicalDetail: detail,
      };
  }
}

export function classifyError(
  err: unknown,
  fallbackCategory: ErrorCategory = "unknown",
): ClassifiedError {
  if (err instanceof GangwayPolicyError) {
    return err.classified;
  }

  const name = err instanceof Error ? err.name : "";
  const message = extractMessage(err);
  const lower = `${name} ${message}`.toLowerCase();

  if (lower.includes("not_implemented_yet") || lower.includes("not implemented")) {
    return buildClassifiedError("not_implemented", message);
  }
  if (lower.includes("path_outside_root") || lower.includes("allowedcloneroots") || lower.includes("allowed clone root")) {
    return buildClassifiedError("path_outside_root", message);
  }
  if (lower.includes("secret_blocked") || lower.includes("credential file")) {
    return buildClassifiedError("secret_blocked", message);
  }
  if (lower.includes("size_guard") || lower.includes("exceeds wire guard")) {
    return buildClassifiedError("size_guard", message);
  }
  if (lower.includes("target_not_empty")) {
    return {
      category: "policy_denied",
      dataReassurance: "No files or existing repository data were overwritten.",
      plainCause: "The migration target directory already exists and is non-empty.",
      primaryActionLabel: "Choose an empty target folder",
      technicalDetail: truncateDetail(message),
    };
  }
  if (lower.includes("policy_denied")) {
    return buildClassifiedError("policy_denied", message);
  }
  if (name === "AbortError" || lower.includes("cancelled") || lower.includes("canceled") || lower.includes("aborted")) {
    if (name === "TimeoutError" || lower.includes("timed out") || lower.includes("timeout")) {
      return buildClassifiedError("timeout", message);
    }
    return buildClassifiedError("cancelled", message);
  }
  if (
    name === "TimeoutError" ||
    lower.includes("etimedout") ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  ) {
    return buildClassifiedError("timeout", message);
  }
  if (
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("ehostunreach") ||
    lower.includes("enetunreach") ||
    lower.includes("enotfound") ||
    lower.includes("offline") ||
    lower.includes("disconnected") ||
    lower.includes("worker exited")
  ) {
    return buildClassifiedError("offline", message);
  }
  if (
    lower.includes("conflict") ||
    lower.includes("cas ") ||
    lower.includes("expectedoldsha") ||
    lower.includes("expectedsha256") ||
    lower.includes("non-fast-forward") ||
    lower.includes("hash mismatch") ||
    lower.includes("sha256 mismatch")
  ) {
    return buildClassifiedError("conflict_cas", message);
  }
  if (lower.includes("enospc") || lower.includes("no space left") || lower.includes("disk full")) {
    return buildClassifiedError("disk_full", message);
  }
  if (
    lower.includes("git ") ||
    lower.includes("fatal:") ||
    lower.includes("bad object") ||
    lower.includes("invalid ref") ||
    lower.includes("index.lock") ||
    lower.includes("bundle")
  ) {
    return buildClassifiedError("git_error", message);
  }

  return buildClassifiedError(fallbackCategory, message);
}
