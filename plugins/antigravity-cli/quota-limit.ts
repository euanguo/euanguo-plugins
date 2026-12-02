import { BoundedSet } from "./runtime-primitives.ts";

export const ANTIGRAVITY_RATE_LIMIT_PROVIDER_ID = "antigravity-cli";
export const QUOTA_REACHED_PROVIDER_CODE = "quota_reached";

const QUOTA_WINDOW_KEY = "antigravity-quota";
const QUOTA_WINDOW_LABEL = "Antigravity quota";
const MAX_NOTICE_LENGTH = 600;
const NOTICE_PATTERN = /^⚠️?\s*[^\n]*\bquota\b/i;
const QUOTA_EXHAUSTION_PATTERN =
  /\b(?:reached|exceeded|exhausted|limit|depleted|out\s+of\s+quota|ran\s+out)\b/i;
const RESETS_IN_PATTERN =
  /\bresets?\s+in\s+((?:\d+\s*(?:d|h|m|s)(?![a-z])(?:\s+(?=\d))?)+)(?!\s*\d)/i;
const DURATION_PART_PATTERN = /(\d+)\s*(d|h|m|s)(?![a-z])/gi;
const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1_000,
};
const MAX_RESET_DURATION_MS = 365 * 86_400_000;
const MAX_BLOCKED_THREADS = 512;

export interface QuotaNotice {
  message: string;
  resetsAtMs: number | null;
}

export function parseQuotaNotice(text: string, nowMs: number): QuotaNotice | null {
  const message = text.trim();
  if (
    message.length === 0 ||
    message.length > MAX_NOTICE_LENGTH ||
    !NOTICE_PATTERN.test(message) ||
    !QUOTA_EXHAUSTION_PATTERN.test(message)
  ) {
    return null;
  }
  const resetsIn = RESETS_IN_PATTERN.exec(message)?.[1];
  let resetsAtMs: number | null = null;
  if (resetsIn !== undefined) {
    let durationMs = 0;
    for (const [, amount, unit] of resetsIn.matchAll(DURATION_PART_PATTERN)) {
      durationMs += Number(amount) * UNIT_MS[unit!.toLowerCase()]!;
      if (!Number.isFinite(durationMs) || durationMs > MAX_RESET_DURATION_MS) {
        durationMs = Number.NaN;
        break;
      }
    }
    if (Number.isFinite(durationMs) && Number.isFinite(nowMs)) {
      const candidate = Math.max(0, Math.round(nowMs + durationMs));
      if (Number.isSafeInteger(candidate)) resetsAtMs = candidate;
    }
  }
  return { message, resetsAtMs };
}

function rateLimitState(status: "blocked" | "allowed", notice: QuotaNotice | null) {
  return {
    providerId: ANTIGRAVITY_RATE_LIMIT_PROVIDER_ID,
    status,
    kind: "subscription-window",
    windows: [
      {
        providerKey: QUOTA_WINDOW_KEY,
        label: QUOTA_WINDOW_LABEL,
        status,
        resetsAtMs: notice?.resetsAtMs ?? null,
      },
    ],
    reachedReason: notice?.message ?? null,
    overageStatus: null,
    overageReason: null,
  };
}

interface ThreadState {
  lastMessage: string;
  streamOpen: boolean;
}

type Delta = {
  kind?: unknown;
  channel?: unknown;
  text?: unknown;
  status?: unknown;
  [key: string]: unknown;
};

export function createQuotaLimitTracker(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const threads = new Map<string, ThreadState>();
  const blockedThreads = new BoundedSet<string>(MAX_BLOCKED_THREADS);

  function stateFor(threadId: string): ThreadState {
    let state = threads.get(threadId);
    if (!state) {
      state = { lastMessage: "", streamOpen: false };
      threads.set(threadId, state);
    }
    return state;
  }

  function processDeltas<T extends Delta>(
    threadId: string,
    deltas: readonly T[],
  ): readonly (T | Delta)[] {
    let rewritten: (T | Delta)[] | undefined;
    for (const [index, delta] of deltas.entries()) {
      const replacement = processDelta(threadId, delta);
      if (replacement !== undefined) {
        rewritten ??= deltas.slice(0, index);
        rewritten.push(...replacement);
      } else {
        rewritten?.push(delta);
      }
    }
    return rewritten ?? deltas;
  }

  function processDelta(threadId: string, delta: Delta): Delta[] | undefined {
    switch (delta?.kind) {
      case "item.textDelta":
        if (delta.channel === "agentMessage" && typeof delta.text === "string") {
          const state = stateFor(threadId);
          if (!state.streamOpen) state.lastMessage = "";
          state.streamOpen = true;
          if (state.lastMessage.length <= MAX_NOTICE_LENGTH) {
            state.lastMessage += delta.text;
          }
        } else {
          threads.delete(threadId);
        }
        return undefined;
      case "item.textClose":
        if (delta.channel === "agentMessage") {
          const state = threads.get(threadId);
          if (typeof delta.text === "string" && !state?.streamOpen) {
            stateFor(threadId).lastMessage = delta.text;
          }
          if (state) state.streamOpen = false;
        }
        return undefined;
      case "item.open":
      case "item.close":
      case "turn.open":
      case "input.accepted":
      case "input.provider":
      case "session.reset":
      case "session.ended":
        threads.delete(threadId);
        return undefined;
      case "turn.boundary": {
        const lastMessage = threads.get(threadId)?.lastMessage ?? "";
        threads.delete(threadId);
        if (delta.status !== "completed") return undefined;
        const notice = parseQuotaNotice(lastMessage, now());
        if (notice === null) {
          if (!blockedThreads.delete(threadId)) return undefined;
          return [
            {
              kind: "provider.rateLimits",
              rateLimits: rateLimitState("allowed", null),
            },
            delta,
          ];
        }
        blockedThreads.add(threadId);
        const providerTurnId =
          typeof delta.providerTurnId === "string"
            ? { providerTurnId: delta.providerTurnId }
            : {};
        return [
          {
            kind: "provider.rateLimits",
            rateLimits: rateLimitState("blocked", notice),
          },
          {
            kind: "provider.error",
            message: notice.message,
            errorInfo: {
              category: "rate-limit",
              providerCode: QUOTA_REACHED_PROVIDER_CODE,
              httpStatusCode: 429,
            },
            ...providerTurnId,
          },
          { ...delta, status: "failed", error: { message: notice.message } },
        ];
      }
      default:
        return undefined;
    }
  }

  return {
    processDeltas,
    onThreadStop(threadId: string) {
      threads.delete(threadId);
    },
    forgetThread(threadId: string) {
      threads.delete(threadId);
      blockedThreads.delete(threadId);
    },
    trackedThreadCount() {
      return new Set([...threads.keys(), ...blockedThreads]).size;
    },
    dispose() {
      threads.clear();
      blockedThreads.clear();
    },
  };
}
