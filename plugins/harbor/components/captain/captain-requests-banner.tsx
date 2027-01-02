/**
 * Aggregated pending approval and question card rendered above a Captain's
 * composer.
 *
 * AI-UX Iron Law #2: pressing `Escape` inside this card ONLY folds it and
 * never commits `deny` or any negative mutation. Decision context stays
 * unfolded by default (Iron Law #3).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Pill } from "@bb-ui/pill";
import {
  captainRequestFocusBus,
  useCaptainMutations,
  useCaptainState,
  type CaptainRequestFocusTarget,
} from "@/hooks/use-captain";
import type {
  CaptainPendingInteractionQuestion,
  CaptainPendingInteractionSummary,
} from "@/lib/domain/captain";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";
import type { CaptainResolutionPayload } from "@/lib/schemas/captain";
import { cn } from "@/lib/ui/utils";

export type ApprovalDecision = "allow_once" | "allow_for_session" | "deny";

export interface QuestionAnswerDraft {
  readonly selected: readonly string[];
  readonly freeText: string;
}

export function describeInteractionDecisionLabel(decision: ApprovalDecision): string {
  switch (decision) {
    case "allow_once":
      return "Allow once";
    case "allow_for_session":
      return "Allow for session";
    case "deny":
      return "Deny";
  }
}

export function describeSubjectKindLabel(subjectKind: string | null): string {
  switch (subjectKind) {
    case "command":
      return "Command";
    case "file_change":
      return "File change";
    case "permission_grant":
      return "Permission grant";
    case "plan":
      return "Plan approval";
    case "tool_use":
      return "Tool call";
    case "plugin":
      return "Plugin request";
    default:
      return "Approval";
  }
}

/**
 * Pure key handler guaranteeing `Escape` only folds the card and can never
 * trigger a `deny` / reject mutation.
 */
export function handleCaptainRequestKeyDown(
  key: string,
  handlers: { readonly onFold: () => void },
): boolean {
  if (key === "Escape") {
    handlers.onFold();
    return true;
  }
  return false;
}

export function canSubmitUserQuestionAnswers(
  questions: readonly CaptainPendingInteractionQuestion[],
  drafts: Readonly<Record<string, QuestionAnswerDraft>>,
): boolean {
  if (questions.length === 0) return false;
  return questions.every((question) => {
    if (!question.required) return true;
    const draft = drafts[question.id];
    if (draft === undefined) return false;
    if (draft.selected.length > 0) return true;
    return question.allowFreeText && draft.freeText.trim().length > 0;
  });
}

export function buildUserQuestionResolution(
  questions: readonly CaptainPendingInteractionQuestion[],
  drafts: Readonly<Record<string, QuestionAnswerDraft>>,
): Extract<CaptainResolutionPayload, { kind: "user_question" }> {
  const answers: Record<string, { selected: string[]; freeText?: string }> = {};
  for (const question of questions) {
    const draft = drafts[question.id];
    const selected = draft ? [...draft.selected] : [];
    const freeText = draft?.freeText.trim();
    answers[question.id] = {
      selected,
      ...(question.allowFreeText && freeText ? { freeText } : {}),
    };
  }
  return { kind: "user_question", answers };
}

export function isCaptainReloadCommitAllowed(input: {
  readonly requestSeq: number;
  readonly currentSeq: number;
  readonly requestCaptainId: string;
  readonly activeCaptainId: string;
}): boolean {
  return (
    input.requestSeq === input.currentSeq &&
    input.requestCaptainId === input.activeCaptainId
  );
}

export function CaptainRequestsBannerView({
  items,
  activeIndex,
  folded,
  busyId,
  error,
  projectNameOf,
  crewTitleOf,
  onChangeIndex,
  onToggleFold,
  onFold,
  onRetry,
  onOpenCrew,
  onResolveApproval,
  onResolveQuestion,
  containerRef,
}: {
  readonly items: readonly CaptainPendingInteractionSummary[];
  readonly activeIndex: number;
  readonly folded: boolean;
  readonly busyId: string | null;
  readonly error: string | null;
  readonly projectNameOf: (crewThreadId: string) => string | null;
  readonly crewTitleOf: (item: CaptainPendingInteractionSummary) => string;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onToggleFold: () => void;
  readonly onFold: () => void;
  readonly onRetry?: () => void;
  readonly onOpenCrew: (crewThreadId: string) => void;
  readonly onResolveApproval: (
    item: CaptainPendingInteractionSummary,
    decision: ApprovalDecision,
  ) => void;
  readonly onResolveQuestion: (
    item: CaptainPendingInteractionSummary,
    resolution: Extract<CaptainResolutionPayload, { kind: "user_question" }>,
  ) => void;
  readonly containerRef?: React.RefObject<HTMLElement | null>;
}) {
  const idPrefix = useId();
  const [draftsByInteraction, setDraftsByInteraction] = useState<
    Readonly<Record<string, Readonly<Record<string, QuestionAnswerDraft>>>>
  >({});

  useEffect(() => {
    const liveIds = new Set(items.map((item) => item.interactionId));
    setDraftsByInteraction((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((key) => liveIds.has(key))) return prev;
      const next: Record<string, Readonly<Record<string, QuestionAnswerDraft>>> = {};
      for (const key of keys) {
        const value = prev[key];
        if (liveIds.has(key) && value !== undefined) next[key] = value;
      }
      return next;
    });
  }, [items]);

  if (items.length === 0) {
    if (!error) return null;
    return (
      <section
        ref={containerRef}
        tabIndex={-1}
        aria-label="Crew requests load error"
        data-harbor-captain-requests-error=""
        className="harbor-captain-border harbor-captain-surface mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-xs text-card-foreground shadow-xs"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-medium text-foreground">
            Crew requests could not be loaded. Your crew threads are still running.
          </p>
          <p role="alert" className="text-destructive">
            {error}
          </p>
        </div>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </section>
    );
  }
  const clampedIndex = Math.min(Math.max(0, activeIndex), items.length - 1);
  const current = items[clampedIndex];
  if (current === undefined) return null;

  const currentDrafts = draftsByInteraction[current.interactionId] ?? {};
  const isBusy = busyId === current.interactionId;
  const crewTitle = crewTitleOf(current);
  const projectName = projectNameOf(current.crewThreadId);
  const canSubmitAnswers =
    current.kind === "user_question" &&
    canSubmitUserQuestionAnswers(current.questions, currentDrafts);

  const updateQuestionDraft = (
    interactionId: string,
    questionId: string,
    updater: (prev: QuestionAnswerDraft) => QuestionAnswerDraft,
  ) => {
    setDraftsByInteraction((prev) => {
      const interactionDrafts = prev[interactionId] ?? {};
      const existing = interactionDrafts[questionId] ?? { selected: [], freeText: "" };
      return {
        ...prev,
        [interactionId]: {
          ...interactionDrafts,
          [questionId]: updater(existing),
        },
      };
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (handleCaptainRequestKeyDown(event.key, { onFold })) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <section
      ref={containerRef}
      tabIndex={-1}
      aria-label="Crew requests awaiting your decision"
      data-harbor-captain-requests=""
      onKeyDown={onKeyDown}
      className="harbor-captain-border harbor-captain-surface mb-2 rounded-lg border bg-card text-card-foreground shadow-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={!folded}
            aria-label={folded ? "Expand crew request" : "Fold crew request"}
            onClick={onToggleFold}
          >
            <Icon
              name={folded ? "ChevronRight" : "ChevronDown"}
              className="size-3.5 shrink-0"
              aria-hidden
            />
            <span className="harbor-captain-text">
              {items.length === 1 ? "Needs you" : `Needs you (${items.length})`}
            </span>
          </Button>

          <button
            type="button"
            onClick={() => onOpenCrew(current.crewThreadId)}
            title={`Open ${crewTitle} in split view`}
            className="min-w-0 truncate text-left text-xs font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {crewTitle}
          </button>

          {projectName ? (
            <Pill variant="outline" size="sm" className="shrink-0">
              {projectName}
            </Pill>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!folded ? (
            <span className="text-xs text-muted-foreground">Esc folds card only</span>
          ) : null}

          {items.length > 1 ? (
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Previous crew request"
                disabled={clampedIndex <= 0}
                onClick={() => onChangeIndex(clampedIndex - 1)}
              >
                <Icon name="ChevronLeft" className="size-3.5" aria-hidden />
              </Button>
              <span className="min-w-[2.75rem] text-center text-xs tabular-nums text-muted-foreground">
                {clampedIndex + 1} / {items.length}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Next crew request"
                disabled={clampedIndex >= items.length - 1}
                onClick={() => onChangeIndex(clampedIndex + 1)}
              >
                <Icon name="ChevronRight" className="size-3.5" aria-hidden />
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Unfolded decision body */}
      {folded ? null : (
        <div className="border-t border-border/60 bg-background/90 px-3 py-2.5 text-xs text-foreground">
          {error ? (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p role="alert" className="min-w-0 flex-1 text-xs text-destructive">
                {error}
              </p>
              {onRetry ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                  Retry
                </Button>
              ) : null}
            </div>
          ) : null}

          {current.kind === "approval" ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="harbor-captain-badge">
                  {describeSubjectKindLabel(current.subjectKind)}
                </Badge>
                {current.reason ? (
                  <span className="min-w-0 text-xs text-muted-foreground">{current.reason}</span>
                ) : null}
              </div>

              {current.command ? (
                <div className="rounded-md border border-border/70 bg-muted/50 px-2.5 py-2">
                  <code className="block overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-foreground">
                    {current.command}
                  </code>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {current.availableDecisions.map((decision) => (
                  <Button
                    key={decision}
                    type="button"
                    size="sm"
                    disabled={isBusy}
                    variant={
                      decision === "deny"
                        ? "destructive"
                        : decision === "allow_once"
                          ? "default"
                          : "outline"
                    }
                    onClick={() => onResolveApproval(current, decision)}
                  >
                    {describeInteractionDecisionLabel(decision)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          {current.kind === "user_question" ? (
            <div className="space-y-3">
              {current.questions.map((question) => {
                const draft = currentDrafts[question.id] ?? { selected: [], freeText: "" };
                return (
                  <div key={question.id} className="space-y-1.5">
                    <p className="text-xs font-medium text-foreground">
                      {question.prompt}
                      {question.required ? (
                        <span className="ml-1 text-destructive" aria-hidden>
                          *
                        </span>
                      ) : null}
                    </p>

                    {question.options.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        {question.options.map((option, optIdx) => {
                          const checked = draft.selected.includes(option.value);
                          if (question.multiSelect) {
                            const checkboxId = `${idPrefix}-${current.interactionId}-${question.id}-${optIdx}`;
                            return (
                              <div
                                key={option.value}
                                className={cn(
                                  "flex w-full items-start gap-2 rounded-md border border-input px-2.5 py-2 transition-colors hover:bg-state-hover",
                                  checked && "harbor-captain-border harbor-captain-surface",
                                )}
                              >
                                <Checkbox
                                  id={checkboxId}
                                  checked={checked}
                                  className="mt-0.5"
                                  onCheckedChange={(next) =>
                                    updateQuestionDraft(current.interactionId, question.id, (prev) => {
                                      const isSelected = next === true;
                                      const nextSelected = isSelected
                                        ? prev.selected.includes(option.value)
                                          ? prev.selected
                                          : [...prev.selected, option.value]
                                        : prev.selected.filter((v) => v !== option.value);
                                      return { ...prev, selected: nextSelected };
                                    })
                                  }
                                />
                                <Label
                                  htmlFor={checkboxId}
                                  className="min-w-0 flex-1 cursor-pointer font-normal leading-snug"
                                >
                                  <span className="block text-xs font-medium text-foreground">
                                    {option.label}
                                  </span>
                                  {option.description ? (
                                    <span className="block text-xs text-muted-foreground">
                                      {option.description}
                                    </span>
                                  ) : null}
                                </Label>
                              </div>
                            );
                          }
                          return (
                            <Button
                              key={option.value}
                              type="button"
                              variant={checked ? "secondary" : "outline"}
                              size="sm"
                              aria-pressed={checked}
                              onClick={() =>
                                updateQuestionDraft(current.interactionId, question.id, (prev) => ({
                                  ...prev,
                                  selected: [option.value],
                                }))
                              }
                              className={cn(
                                "w-full justify-start text-left font-normal whitespace-normal",
                                checked && "harbor-captain-border harbor-captain-surface",
                              )}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block text-xs font-medium text-foreground">
                                  {option.label}
                                </span>
                                {option.description ? (
                                  <span className="block text-xs text-muted-foreground">
                                    {option.description}
                                  </span>
                                ) : null}
                              </span>
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}

                    {question.allowFreeText ? (
                      <Input
                        value={draft.freeText}
                        aria-label={`Answer for ${question.prompt}`}
                        placeholder="Type a custom answer…"
                        onChange={(e) => {
                          const nextText = e.currentTarget.value;
                          updateQuestionDraft(current.interactionId, question.id, (prev) => ({
                            ...prev,
                            freeText: nextText,
                          }));
                        }}
                      />
                    ) : null}
                  </div>
                );
              })}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={isBusy || !canSubmitAnswers}
                  onClick={() =>
                    onResolveQuestion(
                      current,
                      buildUserQuestionResolution(current.questions, currentDrafts),
                    )
                  }
                >
                  {isBusy ? "Submitting…" : "Submit answers"}
                </Button>
              </div>
            </div>
          ) : null}

          {current.kind === "unsupported" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                {current.unsupportedReason ??
                  "This request must be handled inside the crew thread."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenCrew(current.crewThreadId)}
              >
                Open in split
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function CaptainRequestsBanner({
  captainThreadId,
}: {
  readonly captainThreadId: string;
}) {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const { threads, projects } = useSidebarThreads();
  const navigate = useBbNavigate();

  const [items, setItems] = useState<readonly CaptainPendingInteractionSummary[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [folded, setFolded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const activeCaptainRef = useRef(captainThreadId);
  const loadSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingFocusTargetRef = useRef<CaptainRequestFocusTarget | null>(null);
  const pendingCount = captainState.pendingCountOf(captainThreadId);
  const pendingCountRef = useRef(pendingCount);
  pendingCountRef.current = pendingCount;

  const threadById = useMemo(
    () => new Map(threads.map((thread) => [thread.id, thread])),
    [threads],
  );
  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const applyFocusTarget = useCallback(
    (loaded: readonly CaptainPendingInteractionSummary[], target: CaptainRequestFocusTarget) => {
      const matchIdx = loaded.findIndex((item) =>
        target.interactionId !== undefined
          ? item.interactionId === target.interactionId
          : item.crewThreadId === target.crewThreadId,
      );
      if (matchIdx >= 0) setActiveIndex(matchIdx);
      queueMicrotask(() => {
        if (activeCaptainRef.current === target.captainThreadId) {
          containerRef.current?.focus();
        }
      });
    },
    [],
  );

  useEffect(() => {
    activeCaptainRef.current = captainThreadId;
    loadSeqRef.current += 1;
    inFlightRef.current = false;
    pendingFocusTargetRef.current = null;
    setItems([]);
    setActiveIndex(0);
    setFolded(false);
    setBusyId(null);
    setError(null);
  }, [captainThreadId]);

  const reload = useCallback(async () => {
    const requestSeq = ++loadSeqRef.current;
    const requestCaptainId = captainThreadId;
    inFlightRef.current = true;
    try {
      const next = await mutations.listPendingInteractions(requestCaptainId);
      if (
        !isCaptainReloadCommitAllowed({
          requestSeq,
          currentSeq: loadSeqRef.current,
          requestCaptainId,
          activeCaptainId: activeCaptainRef.current,
        })
      ) {
        return null;
      }
      setItems(next);
      setError(null);
      setActiveIndex((prev) => (next.length === 0 ? 0 : Math.min(prev, next.length - 1)));
      const focusTarget = pendingFocusTargetRef.current;
      if (focusTarget !== null && focusTarget.captainThreadId === requestCaptainId) {
        pendingFocusTargetRef.current = null;
        applyFocusTarget(next, focusTarget);
      }
      return next;
    } catch (caught: unknown) {
      if (
        !isCaptainReloadCommitAllowed({
          requestSeq,
          currentSeq: loadSeqRef.current,
          requestCaptainId,
          activeCaptainId: activeCaptainRef.current,
        })
      ) {
        return null;
      }
      setError(errorMessage(caught, "Could not load pending crew requests."));
      return null;
    } finally {
      if (requestSeq === loadSeqRef.current) inFlightRef.current = false;
    }
  }, [applyFocusTarget, captainThreadId, mutations]);

  useEffect(() => {
    if (pendingCount === 0) {
      loadSeqRef.current += 1;
      inFlightRef.current = false;
      pendingFocusTargetRef.current = null;
      setItems([]);
      setError(null);
      return;
    }
    void reload();
  }, [pendingCount, reload]);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = captainRequestFocusBus.subscribe(captainThreadId, (target) => {
      if (cancelled || activeCaptainRef.current !== captainThreadId) return;
      setFolded(false);
      pendingFocusTargetRef.current = target;
      if (inFlightRef.current) return;
      void reload();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [captainThreadId, reload]);

  const handleResolve = async (
    item: CaptainPendingInteractionSummary,
    resolution: CaptainResolutionPayload,
  ) => {
    const countBefore = pendingCountRef.current;
    const resolvedCaptainId = captainThreadId;
    setBusyId(item.interactionId);
    setError(null);
    try {
      await mutations.resolveInteraction({
        captainThreadId: resolvedCaptainId,
        crewThreadId: item.crewThreadId,
        interactionId: item.interactionId,
        resolution,
      });
      if (activeCaptainRef.current !== resolvedCaptainId) return;
      setItems((prev) => {
        const next = prev.filter((candidate) => candidate.interactionId !== item.interactionId);
        setActiveIndex((idx) => (next.length === 0 ? 0 : Math.min(idx, next.length - 1)));
        return next;
      });
      if (pendingCountRef.current === countBefore) {
        void reload();
      }
    } catch (caught: unknown) {
      if (activeCaptainRef.current !== resolvedCaptainId) return;
      const msg = errorMessage(caught, "Could not send your response.");
      setError(msg);
      toast.error(msg);
    } finally {
      if (activeCaptainRef.current === resolvedCaptainId) setBusyId(null);
    }
  };

  return (
    <CaptainRequestsBannerView
      items={items}
      activeIndex={activeIndex}
      folded={folded}
      busyId={busyId}
      error={error}
      containerRef={containerRef}
      projectNameOf={(crewThreadId) => {
        const thread = threadById.get(crewThreadId);
        return thread ? (projectNameById.get(thread.projectId) ?? null) : null;
      }}
      crewTitleOf={(item) => {
        const thread = threadById.get(item.crewThreadId);
        if (thread) return threadDisplayTitle(thread);
        return item.crewTitle ?? "Crew thread";
      }}
      onChangeIndex={setActiveIndex}
      onToggleFold={() => setFolded((prev) => !prev)}
      onFold={() => setFolded(true)}
      onRetry={() => void reload()}
      onOpenCrew={(crewThreadId) => navigate.toThread(crewThreadId, { split: true })}
      onResolveApproval={(item, decision) =>
        void handleResolve(item, { kind: "approval", decision })
      }
      onResolveQuestion={(item, resolution) => void handleResolve(item, resolution)}
    />
  );
}
