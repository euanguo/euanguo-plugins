import type { ExperimentalLiveFileTarget } from "@get-bb/plugin-sdk/app";
import {
  STEWARD_SCHEDULE_KINDS,
  type StewardScheduleKind,
} from "../domain/types.ts";

export function normalizeRelativeFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

/**
 * Resolve a live-file target safely for both Steward Home relative files and
 * absolute host paths. Relative paths prefer `{ kind: "workspace", environmentId }`
 * so previews still work when `steward.hostId` is null.
 */
export function resolveStewardFileLinkTarget(input: {
  readonly path: string;
  readonly stewardHostId: string | null;
  readonly homeEnvironmentId: string | null;
  readonly fallbackHostId?: string | null;
}): ExperimentalLiveFileTarget | null {
  const trimmed = input.path.trim();
  if (!trimmed) return null;

  if (!trimmed.startsWith("/")) {
    const cleanRel = normalizeRelativeFilePath(trimmed);
    if (!cleanRel || cleanRel.split("/").some((segment) => segment === "..")) {
      return null;
    }
    if (input.homeEnvironmentId?.trim()) {
      return {
        kind: "workspace",
        environmentId: input.homeEnvironmentId.trim(),
        path: cleanRel,
      };
    }
    return null;
  }

  const effectiveHostId = input.stewardHostId?.trim() || input.fallbackHostId?.trim() || "";
  if (!effectiveHostId) return null;
  return {
    kind: "host",
    hostId: effectiveHostId,
    path: trimmed,
  };
}

export interface ParsedScheduleOffer {
  readonly kind: StewardScheduleKind;
  readonly cronExpr?: string;
  readonly prompt?: string;
  readonly runAt?: number;
  readonly eventSpec?: Record<string, unknown>;
}

const HTTP_URL_RE = /^https?:\/\/\S+/i;

export function isValidScheduleOffer(offer: ParsedScheduleOffer | null): boolean {
  if (!offer) return false;
  if (offer.kind === "cron") {
    return Boolean(offer.cronExpr?.trim());
  }
  if (offer.kind === "once") {
    return typeof offer.runAt === "number" && Number.isFinite(offer.runAt) && offer.runAt > 0;
  }
  if (offer.kind === "watch_pr") {
    const prUrl = typeof offer.eventSpec?.prUrl === "string" ? offer.eventSpec.prUrl.trim() : "";
    return HTTP_URL_RE.test(prUrl);
  }
  const eventKey = typeof offer.eventSpec?.event === "string" ? offer.eventSpec.event.trim() : "";
  return eventKey.length > 0;
}

export function parseScheduleOfferFromObject(
  obj: Readonly<Record<string, unknown>>,
): ParsedScheduleOffer | null {
  const rawKind = typeof obj.scheduleKind === "string"
    ? obj.scheduleKind
    : typeof obj.kind === "string" && STEWARD_SCHEDULE_KINDS.includes(obj.kind as StewardScheduleKind)
      ? obj.kind
      : "cron";
  const kind = STEWARD_SCHEDULE_KINDS.includes(rawKind as StewardScheduleKind)
    ? (rawKind as StewardScheduleKind)
    : "cron";

  const cronExpr =
    typeof obj.cronExpr === "string" && obj.cronExpr.trim()
      ? obj.cronExpr.trim()
      : typeof obj.cron === "string" && obj.cron.trim()
        ? obj.cron.trim()
        : undefined;

  const prompt =
    typeof obj.prompt === "string" && obj.prompt.trim()
      ? obj.prompt.trim()
      : undefined;

  let runAt: number | undefined;
  if (typeof obj.runAt === "number" && Number.isFinite(obj.runAt) && obj.runAt > 0) {
    runAt = obj.runAt;
  } else if (typeof obj.runAt === "string" && obj.runAt.trim()) {
    const parsedNum = Number(obj.runAt);
    if (Number.isFinite(parsedNum) && parsedNum > 0) {
      runAt = parsedNum;
    } else {
      const parsedDate = Date.parse(obj.runAt);
      if (Number.isFinite(parsedDate) && parsedDate > 0) {
        runAt = parsedDate;
      }
    }
  }

  let eventSpec: Record<string, unknown> | undefined;
  if (obj.eventSpec && typeof obj.eventSpec === "object" && !Array.isArray(obj.eventSpec)) {
    eventSpec = { ...(obj.eventSpec as Record<string, unknown>) };
  }
  const prUrl = typeof obj.prUrl === "string" && obj.prUrl.trim() ? obj.prUrl.trim() : undefined;
  const eventKey = typeof obj.event === "string" && obj.event.trim() ? obj.event.trim() : undefined;
  if (prUrl || eventKey) {
    eventSpec = {
      ...(eventSpec ?? {}),
      ...(prUrl ? { prUrl } : {}),
      ...(eventKey ? { event: eventKey } : {}),
    };
  }

  return {
    kind,
    ...(cronExpr ? { cronExpr } : {}),
    ...(prompt ? { prompt } : {}),
    ...(runAt !== undefined ? { runAt } : {}),
    ...(eventSpec ? { eventSpec } : {}),
  };
}

export function validateScheduleDraft(draft: {
  readonly kind: StewardScheduleKind;
  readonly name: string;
  readonly cronExpr: string;
  readonly runAtInput: string;
  readonly prUrl: string;
  readonly eventKey: string;
}):
  | {
      readonly ok: true;
      readonly cronExpr: string | null;
      readonly runAt: number | null;
      readonly eventSpec: Record<string, unknown> | null;
    }
  | { readonly ok: false; readonly message: string } {
  if (!draft.name.trim()) {
    return { ok: false, message: "Enter a schedule name." };
  }
  if (draft.kind === "cron") {
    const expr = draft.cronExpr.trim();
    if (!expr) return { ok: false, message: "Enter a cron expression (e.g. 0 9 * * 1-5)." };
    return { ok: true, cronExpr: expr, runAt: null, eventSpec: null };
  }
  if (draft.kind === "once") {
    const raw = draft.runAtInput.trim();
    if (!raw) return { ok: false, message: "Pick a valid date and time." };
    const ts = Date.parse(raw);
    if (!Number.isFinite(ts) || ts <= 0) {
      return { ok: false, message: "Run time must be a valid date/time." };
    }
    return { ok: true, cronExpr: null, runAt: ts, eventSpec: null };
  }
  if (draft.kind === "watch_pr") {
    const url = draft.prUrl.trim();
    if (!HTTP_URL_RE.test(url)) {
      return { ok: false, message: "Enter a full http(s) Pull Request URL." };
    }
    return { ok: true, cronExpr: null, runAt: null, eventSpec: { prUrl: url } };
  }
  const eventKey = draft.eventKey.trim();
  if (!eventKey) {
    return { ok: false, message: "Enter an event key or wait condition." };
  }
  return { ok: true, cronExpr: null, runAt: null, eventSpec: { event: eventKey } };
}
