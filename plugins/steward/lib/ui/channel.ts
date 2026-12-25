import type { StewardItemState } from "../domain/types.ts";

export const STEWARD_CHANNEL_MAX_TURNS_MIN = 2;
export const STEWARD_CHANNEL_MAX_TURNS_MAX = 12;
export const STEWARD_CHANNEL_MAX_TURNS_DEFAULT = 4;
export const STEWARD_CHANNEL_MAX_MESSAGE_CHARS = 20_000;

export const STEWARD_CHANNEL_TOPOLOGY_OPTIONS = [
  "free",
  "sequential",
  "review",
  "debate",
] as const;

export function clampChannelMaxTurnsDraft(
  raw: string | number,
  fallback = STEWARD_CHANNEL_MAX_TURNS_DEFAULT,
): number {
  const numeric =
    typeof raw === "number"
      ? raw
      : raw.trim() === ""
        ? Number.NaN
        : Number(raw.trim());
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(
    STEWARD_CHANNEL_MAX_TURNS_MAX,
    Math.max(STEWARD_CHANNEL_MAX_TURNS_MIN, Math.round(numeric)),
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Append an `@slug ` token to the channel composer without duplicating an
 * already-present mention token.
 */
export function appendChannelMention(draft: string, slug: string): string {
  const cleanSlug = slug.trim().replace(/^@+/, "");
  if (!cleanSlug) return draft;
  const token = `@${cleanSlug}`;
  const existing = new RegExp(
    `(^|[^A-Za-z0-9_.-])${escapeRegExp(token)}(?![A-Za-z0-9_-])`,
    "i",
  );
  if (existing.test(draft)) return draft;
  const base = draft.trimEnd();
  return base ? `${base} ${token} ` : `${token} `;
}

export interface ChannelComposerKeyEvent {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

/**
 * Enter submits unless Shift+Enter is held or an IME composition (including
 * Safari/Chrome keyCode 229) is active.
 */
export function isChannelComposerSubmitKey(
  event: ChannelComposerKeyEvent,
): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  return true;
}

export function canSubmitChannelMessage(input: {
  readonly text: string;
  readonly sending?: boolean;
  readonly paused?: boolean;
}): boolean {
  if (input.sending || input.paused) return false;
  const trimmed = input.text.trim();
  if (!trimmed) return false;
  return trimmed.length <= STEWARD_CHANNEL_MAX_MESSAGE_CHARS;
}

export interface ChannelHandoffMemberLike {
  readonly stewardId: string;
}

export interface ChannelHandoffDraft {
  readonly title: string;
  readonly description?: string;
  readonly stewardId?: string | null;
  readonly messageId?: string | null;
}

export type ChannelHandoffValidationResult =
  | {
      readonly ok: true;
      readonly title: string;
      readonly description: string;
      readonly stewardId: string;
      readonly messageId: string | null;
    }
  | {
      readonly ok: false;
      readonly code:
        | "no_members"
        | "title_required"
        | "title_too_long"
        | "description_too_long"
        | "invalid_member";
      readonly message: string;
    };

export function isChannelMemberSteward(
  members: readonly ChannelHandoffMemberLike[],
  stewardId: string | null | undefined,
): boolean {
  if (!stewardId) return false;
  return members.some((member) => member.stewardId === stewardId);
}

/**
 * Strictly validates handoff assignment against the channel's current
 * members and normalizes the RPC payload (always passing `messageId` when
 * materializing from a channel message).
 */
export function validateChannelHandoffDraft(
  members: readonly ChannelHandoffMemberLike[],
  draft: ChannelHandoffDraft,
  options?: { readonly defaultStewardId?: string | null },
): ChannelHandoffValidationResult {
  if (members.length === 0) {
    return {
      ok: false,
      code: "no_members",
      message: "Channel has no steward members for handoff.",
    };
  }
  const title = draft.title.trim();
  if (!title) {
    return {
      ok: false,
      code: "title_required",
      message: "Enter a handoff item title.",
    };
  }
  if (title.length > 200) {
    return {
      ok: false,
      code: "title_too_long",
      message: "Handoff title must be 200 characters or fewer.",
    };
  }
  const description = draft.description?.trim() ?? "";
  if (description.length > 20_000) {
    return {
      ok: false,
      code: "description_too_long",
      message: "Handoff description must be 20,000 characters or fewer.",
    };
  }
  const requested = draft.stewardId?.trim() || "";
  if (requested) {
    if (!isChannelMemberSteward(members, requested)) {
      return {
        ok: false,
        code: "invalid_member",
        message: "Selected steward is not a member of this channel.",
      };
    }
    return {
      ok: true,
      title,
      description,
      stewardId: requested,
      messageId: draft.messageId?.trim() || null,
    };
  }
  const fallbackDefault = options?.defaultStewardId?.trim() || "";
  const resolved =
    fallbackDefault && isChannelMemberSteward(members, fallbackDefault)
      ? fallbackDefault
      : members[0]?.stewardId;
  if (!resolved) {
    return {
      ok: false,
      code: "no_members",
      message: "Channel has no steward members for handoff.",
    };
  }
  return {
    ok: true,
    title,
    description,
    stewardId: resolved,
    messageId: draft.messageId?.trim() || null,
  };
}

export function channelItemStatePillClass(state: StewardItemState): string {
  if (state === "needs_you") {
    return "steward-status-pill steward-status-pill-needs_you";
  }
  if (state === "working") {
    return "steward-status-pill steward-status-pill-working";
  }
  if (state === "waiting") {
    return "steward-status-pill steward-status-pill-waiting";
  }
  if (state === "done") {
    return "steward-status-pill steward-status-pill-done";
  }
  if (state === "canceled") {
    return "steward-status-pill steward-status-pill-canceled";
  }
  return "steward-status-pill steward-status-pill-planned";
}
