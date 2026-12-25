import type {
  StewardItemAnswerInput,
  StewardItemDecision,
  StewardItemQuickOption,
} from "../domain/types.ts";

export interface HoverAnswerState {
  readonly stepIndex: number;
  readonly answers: Readonly<Record<string, string>>;
}

export type HoverStepOutcome =
  | {
      readonly kind: "next";
      readonly state: HoverAnswerState;
    }
  | {
      readonly kind: "submit";
      readonly answers: readonly StewardItemAnswerInput[];
    }
  | {
      readonly kind: "open_pane";
      readonly reason: "no_decisions" | "requires_free_text" | "partially_answered";
    };

/**
 * Sort quick-reply options with `recommended` choices promoted to the top while
 * preserving original relative ordering inside each group.
 */
export function sortRecommendedOptions(
  options: readonly StewardItemQuickOption[],
): StewardItemQuickOption[] {
  const recommended: StewardItemQuickOption[] = [];
  const rest: StewardItemQuickOption[] = [];
  for (const option of options) {
    if (option.recommended) {
      recommended.push(option);
    } else {
      rest.push(option);
    }
  }
  return [...recommended, ...rest];
}

export function createInitialHoverAnswerState(
  decisions: readonly StewardItemDecision[],
): HoverAnswerState {
  const prefilled: Record<string, string> = {};
  for (const decision of decisions) {
    if (decision.resolvedValue?.trim()) {
      prefilled[decision.id] = decision.resolvedValue.trim();
    }
  }
  const firstOpen = decisions.findIndex((decision) => !decision.resolvedValue?.trim());
  return {
    stepIndex: firstOpen >= 0 ? firstOpen : 0,
    answers: prefilled,
  };
}

export function inspectHoverAnswerability(
  decisions: readonly StewardItemDecision[],
):
  | { readonly interactive: true; readonly activeIndex: number }
  | {
      readonly interactive: false;
      readonly reason: "no_decisions" | "requires_free_text" | "partially_answered";
    } {
  if (decisions.length === 0) {
    return { interactive: false, reason: "no_decisions" };
  }
  const hasResolved = decisions.some((d) => Boolean(d.resolvedValue?.trim()));
  const hasUnresolved = decisions.some((d) => !d.resolvedValue?.trim());
  if (hasResolved && hasUnresolved) {
    return { interactive: false, reason: "partially_answered" };
  }
  for (const decision of decisions) {
    if (decision.options.length === 0) {
      return { interactive: false, reason: "requires_free_text" };
    }
  }
  return { interactive: true, activeIndex: 0 };
}

/**
 * Pure state-machine step for hover-to-answer option clicks.
 * Advances across `1..N` unresolved decisions and emits `submit` only once all
 * decisions have concrete answers.
 */
export function advanceHoverAnswer(
  decisions: readonly StewardItemDecision[],
  state: HoverAnswerState,
  decisionId: string,
  value: string,
): HoverStepOutcome {
  const check = inspectHoverAnswerability(decisions);
  if (!check.interactive) {
    return { kind: "open_pane", reason: check.reason };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { kind: "open_pane", reason: "requires_free_text" };
  }
  const nextAnswers: Record<string, string> = {
    ...state.answers,
    [decisionId]: trimmed,
  };
  const nextUnansweredIndex = decisions.findIndex((decision, index) => {
    if (index <= state.stepIndex) return false;
    return !nextAnswers[decision.id]?.trim();
  });
  if (nextUnansweredIndex >= 0) {
    return {
      kind: "next",
      state: {
        stepIndex: nextUnansweredIndex,
        answers: nextAnswers,
      },
    };
  }
  const missingIndex = decisions.findIndex((decision) => !nextAnswers[decision.id]?.trim());
  if (missingIndex >= 0) {
    return {
      kind: "next",
      state: {
        stepIndex: missingIndex,
        answers: nextAnswers,
      },
    };
  }
  return {
    kind: "submit",
    answers: decisions.map((decision) => ({
      decisionId: decision.id,
      value: nextAnswers[decision.id],
    })),
  };
}
