import type {
  StewardItemAnswerInput,
  StewardItemDecision,
} from "../domain/types.ts";

/**
 * Whether an owner may type a free-text answer for this decision instead of
 * picking one of its quick options. Matches server normalization/validation:
 * explicit `allowFreeText: true` or optionless decisions allow free text;
 * option-bearing decisions with `undefined`/`false` stay option-only.
 */
export function decisionAllowsFreeText(decision: StewardItemDecision): boolean {
  return decision.allowFreeText === true || decision.options.length === 0;
}

export interface InboxAnswerDraft {
  readonly selected?: Readonly<Record<string, string>>;
  readonly freeText?: Readonly<Record<string, string>>;
  readonly comment?: string;
}

export type InboxAnswerBuildResult =
  | {
      readonly ok: true;
      readonly answers: readonly StewardItemAnswerInput[];
      readonly comment?: string;
    }
  | {
      readonly ok: false;
      readonly missingDecisionId: string | null;
    };

/**
 * Pure answer payload builder for Inbox quick-answering.
 *
 * - Option-only decisions (`allowFreeText !== true` with options) NEVER accept
 *   typed text; a valid selected/recommended/first option value is required.
 * - Free-text decisions use their per-decision typed draft when present, and
 *   fall back to a valid option choice when the draft is empty.
 * - Multi-question items resolve every unresolved decision independently so
 *   no typed input is silently dropped.
 * - Decision-less items require a non-empty comment.
 */
export function buildInboxAnswerPayload(
  decisions: readonly StewardItemDecision[],
  draft: InboxAnswerDraft,
): InboxAnswerBuildResult {
  if (decisions.length === 0) {
    const note = draft.comment?.trim() ?? "";
    if (!note) {
      return { ok: false, missingDecisionId: null };
    }
    return { ok: true, answers: [], comment: note };
  }

  const answers: StewardItemAnswerInput[] = [];
  for (const decision of decisions) {
    const options = decision.options ?? [];
    const allowFreeText = decisionAllowsFreeText(decision);
    const typed = allowFreeText
      ? (draft.freeText?.[decision.id]?.trim() ?? "")
      : "";
    const picked = draft.selected?.[decision.id]?.trim() ?? "";
    const recommended = options.find((option) => option.recommended)?.value;
    const firstOption = options[0]?.value;
    const value = typed || picked || recommended || firstOption || "";
    if (!value) {
      return { ok: false, missingDecisionId: decision.id };
    }
    answers.push({ decisionId: decision.id, value });
  }

  const comment = draft.comment?.trim();
  return {
    ok: true,
    answers,
    ...(comment ? { comment } : {}),
  };
}
