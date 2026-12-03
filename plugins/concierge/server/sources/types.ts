import type {
  BriefingActionDto,
  BriefingHorizon,
  DataSourceDto,
  PreflightStatus,
} from "../../lib/schemas/concierge.ts";

export interface SourcePreflightResult {
  readonly status: PreflightStatus;
  readonly message: string;
}

export interface SourceCursorState {
  readonly cursor: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly seen: string[];
}

export interface BriefingDraft {
  readonly dedupeKey: string;
  readonly horizon: BriefingHorizon;
  readonly title: string;
  readonly summary: string;
  readonly sourceUrl?: string | null;
  readonly draftReply?: string | null;
  readonly actions?: BriefingActionDto[];
}

export interface SourceSyncResult {
  readonly items: BriefingDraft[];
  readonly cursor?: string | null;
  readonly etag?: string | null;
  readonly lastModified?: string | null;
  readonly seen?: string[];
  readonly auditNote?: string | null;
}

export function resolveHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("~/")) {
    return trimmed.replace(/^~/u, process.env.HOME ?? "~");
  }
  return trimmed;
}

export function classifyByAge(
  publishedAtMs: number | null,
  nowMs: number,
): BriefingHorizon {
  if (!publishedAtMs || !Number.isFinite(publishedAtMs)) {
    return "nice_to_know";
  }
  const ageMs = nowMs - publishedAtMs;
  if (ageMs <= 6 * 3_600_000) return "next";
  if (ageMs <= 48 * 3_600_000) return "later";
  return "nice_to_know";
}

export function clipText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

export type SyncableSource = Pick<
  DataSourceDto,
  "id" | "name" | "kind" | "target" | "agentId" | "pollMinutes" | "readOnly"
>;
