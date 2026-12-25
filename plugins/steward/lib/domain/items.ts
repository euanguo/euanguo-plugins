import {
  STEWARD_ITEM_GROUPS,
  STEWARD_STALE_MS,
  type StewardItemAnswerInput,
  type StewardItemAskPayload,
  type StewardItemAskSubmission,
  type StewardItemDecision,
  type StewardItemDecisionInput,
  type StewardItemGroup,
  type StewardItemQuickOption,
  type StewardItemRecord,
  type StewardItemState,
} from "./types.ts";

export interface StewardItemGroupedBucket {
  readonly group: StewardItemGroup;
  readonly items: readonly StewardItemRecord[];
}

export function isItemClosed(state: StewardItemState): boolean {
  return state === "done" || state === "canceled";
}

export function isItemSnoozed(
  item: Pick<StewardItemRecord, "state" | "snoozedUntil">,
  nowMs: number,
): boolean {
  if (isItemClosed(item.state)) return false;
  return item.snoozedUntil !== null && item.snoozedUntil > nowMs;
}

export function isItemStale(
  item: Pick<StewardItemRecord, "state" | "snoozedUntil" | "updatedAt">,
  nowMs: number,
): boolean {
  if (isItemClosed(item.state)) return false;
  if (item.state === "needs_you") return false;
  if (isItemSnoozed(item, nowMs)) return false;
  return nowMs - item.updatedAt >= STEWARD_STALE_MS;
}

/**
 * Classifies an item into the derived right-panel group order:
 * `needs_you -> working -> waiting -> planned -> snoozed -> stale -> closed`.
 *
 * `askOwner` and `updateItem` clear `snoozedUntil` when entering `needs_you`,
 * so a `needs_you` item with a future `snoozedUntil` was explicitly snoozed by
 * the owner and automatically returns to `needs_you` once `nowMs >= snoozedUntil`.
 */
export function classifyItemGroup(
  item: Pick<StewardItemRecord, "state" | "snoozedUntil" | "updatedAt">,
  nowMs: number,
): StewardItemGroup {
  if (item.state === "done" || item.state === "canceled") return "closed";
  if (isItemSnoozed(item, nowMs)) return "snoozed";
  if (isItemStale(item, nowMs)) return "stale";
  return item.state;
}

export function groupStewardItems(
  items: readonly StewardItemRecord[],
  nowMs: number,
): StewardItemGroupedBucket[] {
  const buckets = new Map<StewardItemGroup, StewardItemRecord[]>();
  for (const group of STEWARD_ITEM_GROUPS) {
    buckets.set(group, []);
  }
  for (const item of items) {
    const group = classifyItemGroup(item, nowMs);
    buckets.get(group)?.push(item);
  }
  return STEWARD_ITEM_GROUPS.map((group) => ({
    group,
    items: (buckets.get(group) ?? []).sort((a, b) => b.updatedAt - a.updatedAt),
  }));
}

export function normalizeDecisions(
  rawDecisions: readonly StewardItemDecisionInput[],
): StewardItemDecision[] {
  return rawDecisions.map((decision, dIdx) => {
    const id = decision.id?.trim() || `dec_${dIdx + 1}`;
    const options: StewardItemQuickOption[] = (decision.options ?? []).map((opt, oIdx) => {
      const label = opt.label.trim();
      const value = opt.value?.trim() || label;
      return {
        id: opt.id?.trim() || `opt_${dIdx + 1}_${oIdx + 1}`,
        label,
        value,
        ...(opt.description?.trim() ? { description: opt.description.trim() } : {}),
        ...(opt.recommended === true ? { recommended: true } : {}),
        ...(opt.style ? { style: opt.style } : {}),
      };
    });
    const allowFreeText =
      decision.allowFreeText !== undefined ? decision.allowFreeText : options.length === 0;
    return {
      id,
      prompt: decision.prompt.trim(),
      options,
      allowFreeText,
      resolvedValue: null,
      resolvedBy: null,
      resolvedAt: null,
    };
  });
}

export function hasUnresolvedDecisions(
  decisions: readonly StewardItemDecision[],
): boolean {
  return decisions.some((decision) => !decision.resolvedValue?.trim());
}

export function formatDecisionSummary(
  decisions: readonly StewardItemDecision[],
  comment?: string | null,
): string {
  const lines: string[] = [];
  for (const decision of decisions) {
    const value = decision.resolvedValue?.trim() || "(unanswered)";
    lines.push(`- ${decision.id}: ${value} (${decision.prompt})`);
  }
  const note = comment?.trim();
  if (note) {
    lines.push(`note: ${note}`);
  }
  return lines.join("\n");
}

export function validateAndApplyDecisionAnswers(args: {
  readonly decisions: readonly StewardItemDecision[];
  readonly answers: readonly StewardItemAnswerInput[];
  readonly actor: string;
  readonly nowMs: number;
  readonly comment?: string | null;
}):
  | {
      readonly ok: true;
      readonly decisions: StewardItemDecision[];
      readonly formattedSummary: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
    } {
  if (args.decisions.length === 0) {
    const note = args.comment?.trim() || args.answers[0]?.value?.trim() || "";
    if (!note) {
      return {
        ok: false,
        message: "Provide at least one answer value or comment to resolve this item.",
      };
    }
    return {
      ok: true,
      decisions: [],
      formattedSummary: `response: ${note}`,
    };
  }

  const knownIds = new Set(args.decisions.map((decision) => decision.id));
  const answerMap = new Map<string, string>();
  for (const answer of args.answers) {
    const id = answer.decisionId.trim();
    const val = answer.value.trim();
    if (!knownIds.has(id)) {
      return {
        ok: false,
        message: `Unknown decision id "${id}". Expected one of: ${[...knownIds].join(", ")}.`,
      };
    }
    if (!val) {
      return {
        ok: false,
        message: `Answer for decision "${id}" cannot be empty.`,
      };
    }
    answerMap.set(id, val);
  }

  const nextDecisions: StewardItemDecision[] = [];
  for (const decision of args.decisions) {
    const provided = answerMap.get(decision.id);
    if (provided === undefined) {
      if (decision.resolvedValue?.trim()) {
        nextDecisions.push(decision);
        continue;
      }
      return {
        ok: false,
        message: `Missing answer for decision "${decision.id}" (${decision.prompt}).`,
      };
    }

    let resolvedValue = provided;
    if (decision.options.length > 0) {
      const matched = decision.options.find(
        (opt) =>
          opt.value.toLowerCase() === provided.toLowerCase() ||
          opt.label.toLowerCase() === provided.toLowerCase() ||
          opt.id.toLowerCase() === provided.toLowerCase(),
      );
      if (matched) {
        resolvedValue = matched.value;
      } else if (decision.allowFreeText !== true) {
        const choices = decision.options.map((opt) => opt.label).join(", ");
        return {
          ok: false,
          message: `Invalid answer "${provided}" for decision "${decision.id}". Choose one of: ${choices}.`,
        };
      }
    }

    nextDecisions.push({
      ...decision,
      resolvedValue,
      resolvedBy: args.actor,
      resolvedAt: args.nowMs,
    });
  }

  return {
    ok: true,
    decisions: nextDecisions,
    formattedSummary: formatDecisionSummary(nextDecisions, args.comment),
  };
}

export function isStewardAskPayload(value: unknown): value is StewardItemAskPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.itemUid === "string" &&
    typeof obj.stewardId === "string" &&
    typeof obj.version === "number" &&
    typeof obj.title === "string" &&
    Array.isArray(obj.decisions)
  );
}

export function parseAskSubmission(value: unknown): StewardItemAskSubmission | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const rawAnswers = obj.answers;
  if (!Array.isArray(rawAnswers)) return null;
  const answers: StewardItemAnswerInput[] = [];
  for (const entry of rawAnswers) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.decisionId === "string" && typeof rec.value === "string") {
      const decisionId = rec.decisionId.trim();
      const val = rec.value.trim();
      if (decisionId && val) {
        answers.push({ decisionId, value: val });
      }
    }
  }
  const comment =
    typeof obj.comment === "string" && obj.comment.trim().length > 0
      ? obj.comment.trim()
      : undefined;
  return { answers, ...(comment ? { comment } : {}) };
}
