/**
 * Pure TypeScript domain model, constants, state helpers, and prompt
 * sanitization for Harbor Captain. Zero `zod`, zero `lib/schemas/` value
 * imports, and zero React/SDK/SQLite runtime dependencies.
 */

import type { AgentAccessTier } from "./constants.ts";

export const CAPTAIN_SETTINGS_KV_KEY = "captainSettings:v1";

export const CAPTAIN_SCOPE_KINDS = ["standalone", "feature"] as const;
export type CaptainScopeKind = (typeof CAPTAIN_SCOPE_KINDS)[number];

export const CAPTAIN_STATES = ["active", "paused", "demoted"] as const;
export type CaptainState = (typeof CAPTAIN_STATES)[number];

export const CAPTAIN_MEMBER_ORIGINS = ["spawned", "adopted"] as const;
export type CaptainMemberOrigin = (typeof CAPTAIN_MEMBER_ORIGINS)[number];

export const CAPTAIN_MEMBER_STATES = ["active", "released", "archived"] as const;
export type CaptainMemberState = (typeof CAPTAIN_MEMBER_STATES)[number];

export const CAPTAIN_INBOX_KINDS = [
  "taken",
  "given_back",
  "user_said",
  "settled",
  "failed",
  "needs_you",
] as const;
export type CaptainInboxKind = (typeof CAPTAIN_INBOX_KINDS)[number];

export const CAPTAIN_WAKE_MODES = ["coalesced", "manual"] as const;
export type CaptainWakeMode = (typeof CAPTAIN_WAKE_MODES)[number];

export const CAPTAIN_WAKE_OUTCOMES = [
  "sent",
  "queued",
  "skipped_paused",
  "skipped_stopped",
  "tripped_breaker",
  "error",
] as const;
export type CaptainWakeOutcome = (typeof CAPTAIN_WAKE_OUTCOMES)[number];

export const CAPTAIN_TOOL_NAMES = [
  "harbor_captain_roster",
  "harbor_captain_dispatch",
  "harbor_captain_control",
  "harbor_captain_status",
] as const;
export type CaptainToolName = (typeof CAPTAIN_TOOL_NAMES)[number];

export const CAPTAIN_READ_ONLY_TOOL_NAMES = [
  "harbor_captain_roster",
  "harbor_captain_status",
] as const;

export const MIN_CAPTAIN_CONCURRENCY = 1;
export const MAX_CAPTAIN_CONCURRENCY = 20;
export const MAX_CAPTAIN_ADOPT_BATCH = 50;
export const MAX_CAPTAIN_STATUS_LENGTH = 200;
export const MAX_CAPTAIN_PAUSED_REASON_LENGTH = 120;
export const MAX_CAPTAIN_INBOX_PREVIEW = 600;
export const MAX_CAPTAIN_WAKE_DETAIL = 400;
export const MAX_CAPTAIN_WAKE_LOGS = 200;
export const MAX_CAPTAIN_PROMPT_LENGTH = 20_000;
export const CAPTAIN_SPILL_THRESHOLD_BYTES = 4_096;
export const MAX_CAPTAIN_SPILL_FILES = 40;
export const CAPTAIN_CLAIM_STALE_MS = 30_000;
export const CAPTAIN_BACKOFF_BASE_MS = 1_500;
export const CAPTAIN_BACKOFF_MAX_MS = 30_000;
export const CAPTAIN_BACKOFF_MAX_ATTEMPTS = 5;
export const MAX_CAPTAIN_ROLE_INSTRUCTION_CHARS = 900;

export interface CaptainSettings {
  readonly enabled: boolean;
  readonly wakeMode: CaptainWakeMode;
  readonly maxConcurrency: number;
  readonly moveSettleMs: number;
  readonly turnCoalesceMs: number;
  readonly breakerWindowMs: number;
  readonly breakerMaxWakes: number;
}

export const DEFAULT_CAPTAIN_SETTINGS: CaptainSettings = {
  enabled: false,
  wakeMode: "coalesced",
  maxConcurrency: 6,
  moveSettleMs: 1_000,
  turnCoalesceMs: 2_500,
  breakerWindowMs: 60_000,
  breakerMaxWakes: 6,
};

export interface CaptainRecord {
  readonly threadId: string;
  readonly scopeKind: CaptainScopeKind;
  readonly featureId: string | null;
  readonly state: CaptainState;
  readonly statusText: string | null;
  readonly statusUpdatedAt: number | null;
  readonly maxConcurrency: number;
  readonly pausedReason: string | null;
  readonly lastStoppedAt: number | null;
  readonly breakerResetAt: number | null;
  readonly promotedAt: number;
  readonly demotedAt: number | null;
  readonly updatedAt: number;
}

export interface CaptainMemberRecord {
  readonly crewThreadId: string;
  readonly captainThreadId: string;
  readonly origin: CaptainMemberOrigin;
  readonly epoch: number;
  readonly state: CaptainMemberState;
  readonly retryCount: number;
  readonly assignedAt: number;
  readonly releasedAt: number | null;
  readonly updatedAt: number;
}

export interface CaptainInboxRecord {
  readonly id: number;
  readonly captainThreadId: string;
  readonly crewThreadId: string;
  readonly crewEpoch: number;
  readonly kind: CaptainInboxKind;
  readonly dedupeKey: string;
  readonly payloadJson: string;
  readonly occurredAt: number;
  readonly claimedAt: number | null;
  readonly claimToken: string | null;
  readonly deliveredAt: number | null;
}

export interface CaptainWakeLogRecord {
  readonly id: number;
  readonly captainThreadId: string;
  readonly batchSize: number;
  readonly triggeredAt: number;
  readonly outcome: CaptainWakeOutcome;
  readonly detail: string | null;
}

export interface CaptainPendingInteractionOption {
  readonly label: string;
  readonly value: string;
  readonly description?: string;
}

export interface CaptainPendingInteractionQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly allowFreeText: boolean;
  readonly multiSelect: boolean;
  readonly required: boolean;
  readonly options: readonly CaptainPendingInteractionOption[];
}

export interface CaptainPendingInteractionSummary {
  readonly interactionId: string;
  readonly crewThreadId: string;
  readonly crewTitle: string | null;
  readonly kind: "approval" | "user_question" | "unsupported";
  readonly createdAt: number;
  readonly reason: string | null;
  readonly command: string | null;
  readonly subjectKind: string | null;
  readonly availableDecisions: readonly ("allow_once" | "allow_for_session" | "deny")[];
  readonly questions: readonly CaptainPendingInteractionQuestion[];
  readonly unsupportedReason: string | null;
}

export interface CaptainSnapshot {
  readonly settings: CaptainSettings;
  readonly captains: readonly CaptainRecord[];
  readonly members: readonly CaptainMemberRecord[];
  readonly pendingCounts: Readonly<Record<string, number>>;
  readonly recentWakeLogs: readonly CaptainWakeLogRecord[];
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;
const ALL_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/gu;
const CAPTAIN_TAG_BREAKOUT_RE = /<\/?captain-crew-data\b/giu;
const CAPTAIN_READ_ONLY_SET: ReadonlySet<string> = new Set(CAPTAIN_READ_ONLY_TOOL_NAMES);

export function isCaptainScopeKind(value: unknown): value is CaptainScopeKind {
  return value === "standalone" || value === "feature";
}

export function isCaptainState(value: unknown): value is CaptainState {
  return value === "active" || value === "paused" || value === "demoted";
}

export function isCaptainMemberOrigin(value: unknown): value is CaptainMemberOrigin {
  return value === "spawned" || value === "adopted";
}

export function isCaptainMemberState(value: unknown): value is CaptainMemberState {
  return value === "active" || value === "released" || value === "archived";
}

export function isCaptainInboxKind(value: unknown): value is CaptainInboxKind {
  return (
    value === "taken" ||
    value === "given_back" ||
    value === "user_said" ||
    value === "settled" ||
    value === "failed" ||
    value === "needs_you"
  );
}

export function isCaptainWakeMode(value: unknown): value is CaptainWakeMode {
  return value === "coalesced" || value === "manual";
}

export function isCaptainWakeOutcome(value: unknown): value is CaptainWakeOutcome {
  return (
    value === "sent" ||
    value === "queued" ||
    value === "skipped_paused" ||
    value === "skipped_stopped" ||
    value === "tripped_breaker" ||
    value === "error"
  );
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Decodes an untrusted KV payload into validated `CaptainSettings`, falling
 * back field-by-field to safe defaults (default disabled).
 */
export function decodeCaptainSettings(raw: unknown): CaptainSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_CAPTAIN_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_CAPTAIN_SETTINGS.enabled,
    wakeMode: isCaptainWakeMode(obj.wakeMode) ? obj.wakeMode : DEFAULT_CAPTAIN_SETTINGS.wakeMode,
    maxConcurrency: clampInt(
      obj.maxConcurrency,
      DEFAULT_CAPTAIN_SETTINGS.maxConcurrency,
      MIN_CAPTAIN_CONCURRENCY,
      MAX_CAPTAIN_CONCURRENCY,
    ),
    moveSettleMs: clampInt(obj.moveSettleMs, DEFAULT_CAPTAIN_SETTINGS.moveSettleMs, 0, 60_000),
    turnCoalesceMs: clampInt(
      obj.turnCoalesceMs,
      DEFAULT_CAPTAIN_SETTINGS.turnCoalesceMs,
      0,
      120_000,
    ),
    breakerWindowMs: clampInt(
      obj.breakerWindowMs,
      DEFAULT_CAPTAIN_SETTINGS.breakerWindowMs,
      5_000,
      600_000,
    ),
    breakerMaxWakes: clampInt(
      obj.breakerMaxWakes,
      DEFAULT_CAPTAIN_SETTINGS.breakerMaxWakes,
      1,
      100,
    ),
  };
}

/**
 * Scoped dedupe key ensuring re-adopted crew epochs never collide with prior
 * epochs under SQLite's `UNIQUE` index on `captain_inbox.dedupe_key`.
 */
export function captainDedupeKey(
  captainThreadId: string,
  crewThreadId: string,
  crewEpoch: number,
  suffix: string,
): string {
  return `${captainThreadId}:${crewThreadId}:e${crewEpoch}:${suffix}`;
}

export function captainToolsForSession(
  tier: AgentAccessTier,
  enabled: boolean,
  isActiveCaptain: boolean,
): readonly CaptainToolName[] {
  if (!enabled || !isActiveCaptain || tier === "off") return [];
  if (tier === "read-only") return [...CAPTAIN_READ_ONLY_TOOL_NAMES];
  return [...CAPTAIN_TOOL_NAMES];
}

export function isCaptainToolAllowed(
  toolName: string,
  tier: AgentAccessTier,
  enabled: boolean,
  isActiveCaptain: boolean,
): boolean {
  if (!enabled || !isActiveCaptain || tier === "off") return false;
  if (tier === "read-only") return CAPTAIN_READ_ONLY_SET.has(toolName);
  return (CAPTAIN_TOOL_NAMES as readonly string[]).includes(toolName);
}

/** Urgent kinds wake immediately; movement settles briefly; turns coalesce longer. */
export function computeWakeDelayMs(
  kinds: readonly CaptainInboxKind[],
  settings: CaptainSettings,
): number {
  let delay = settings.turnCoalesceMs;
  for (const kind of kinds) {
    if (kind === "needs_you" || kind === "failed") {
      return 0;
    }
    if (kind === "taken" || kind === "given_back") {
      delay = Math.min(delay, settings.moveSettleMs);
    } else {
      delay = Math.min(delay, settings.turnCoalesceMs);
    }
  }
  return Math.max(0, delay);
}

export function computeWakeBackoffMs(attempt: number): number {
  const step = Math.max(0, attempt - 1);
  return Math.min(CAPTAIN_BACKOFF_MAX_MS, CAPTAIN_BACKOFF_BASE_MS * 2 ** step);
}

/**
 * Strips control characters and neutralizes closing/opening XML delimiter tags
 * before embedding untrusted crew output or user messages inside a wake prompt.
 */
export function sanitizeCaptainText(
  raw: string,
  maxChars = MAX_CAPTAIN_INBOX_PREVIEW,
): string {
  const cleaned = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(CAPTAIN_TAG_BREAKOUT_RE, (match) =>
      match.startsWith("</") ? "[/captain-crew-data" : "[captain-crew-data",
    )
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function wrapCaptainCrewData(raw: string, maxChars = MAX_CAPTAIN_INBOX_PREVIEW): string {
  const safe = sanitizeCaptainText(raw, maxChars);
  return `<captain-crew-data trust="reference-only">\n${safe}\n</captain-crew-data>`;
}

export function normalizeCaptainStatusText(raw: string): string | null {
  const cleaned = raw
    .replace(ALL_CONTROL_CHARS_RE, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_CAPTAIN_STATUS_LENGTH);
  return cleaned.length === 0 ? null : cleaned;
}

export function isPathWithinAny(targetPath: string, roots: readonly string[]): boolean {
  const normalize = (value: string): string =>
    value.replaceAll("\\", "/").replace(/\/+$/u, "");
  const target = normalize(targetPath);
  if (target.length === 0) return false;
  for (const rawRoot of roots) {
    const root = normalize(rawRoot);
    if (root.length === 0) continue;
    if (target === root || target.startsWith(`${root}/`)) return true;
  }
  return false;
}

export function rewriteCaptainDedupeKeyPrefix(
  dedupeKey: string,
  oldCaptainId: string,
  newCaptainId: string,
): string {
  const oldPrefix = `${oldCaptainId}:`;
  if (dedupeKey.startsWith(oldPrefix)) {
    return `${newCaptainId}:${dedupeKey.slice(oldPrefix.length)}`;
  }
  return `${newCaptainId}:${dedupeKey}`;
}

export function shortCaptainHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
