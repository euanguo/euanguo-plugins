import { useState, type ChangeEvent } from "react";
import { toast } from "sonner";

import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Textarea } from "@bb-ui/textarea";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import type { FeatureDecision, FeatureMeta } from "@/lib/domain/feature-meta";
import type { FeatureThreadBoardModel } from "@/lib/domain/feature-thread-board";
import type { Feature } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import type { FeatureLiveState } from "@/lib/schemas/feature";
import { cn } from "@/lib/ui/utils";

/**
 * The Feature Hub `Now` tab: the one action-oriented view.
 *
 * Gathers what needs a person (draft decisions, open questions, waiting
 * threads), the proposed plan (suggested tasks to dispatch), what is running,
 * and recent notes. `Threads`, `Delivery` and `Brief` stay as drill-downs.
 */
export function FeatureHubNow({
  feature,
  meta,
  state,
  board,
  api,
  onOpenThread,
  onOpenBrief,
  onOpenThreads,
  onOpenDelivery,
  onReload,
}: {
  readonly feature: Feature;
  readonly meta: FeatureMeta | null;
  readonly state: FeatureLiveState | null;
  readonly board: FeatureThreadBoardModel | null;
  readonly api: FeaturesApi;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenBrief: () => void;
  readonly onOpenThreads: () => void;
  readonly onOpenDelivery: () => void;
  readonly onReload: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});

  const decisions = meta?.decisions ?? [];
  const drafts = decisions.filter((decision) => decision.status === "draft");
  const questions = state?.questions ?? [];
  const openQuestions = questions.filter((question) => question.status === "open");
  const tasks = state?.tasks ?? [];
  const suggested = tasks.filter((task) => task.status === "suggested");
  const notes = [...(state?.notes ?? [])].reverse().slice(0, 5);
  const needsYouThreads = (board?.items ?? []).filter(
    (item) => item.status === "needs-you" || item.status === "failed",
  );
  const workingThreads = (board?.items ?? []).filter((item) => item.status === "working");
  const goal = meta?.brief.goal.trim() ?? "";
  const acceptance = meta?.brief.acceptance.trim() ?? "";
  const disabled = feature.state === "archived";

  const act = async (
    id: string,
    action: () => Promise<unknown>,
    success: string,
    fallback: string,
  ) => {
    if (busyId !== null) return;
    setBusyId(id);
    try {
      await action();
      toast.success(success);
      onReload();
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : fallback);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDecision = (decision: FeatureDecision) =>
    act(
      `confirm-${decision.id}`,
      () => api.confirmDecision(feature.id, decision.id),
      "Decision confirmed.",
      "Could not confirm decision.",
    );

  const discardDecision = (decision: FeatureDecision) =>
    act(
      `discard-${decision.id}`,
      () => api.deleteDraft(feature.id, decision.id),
      "Draft discarded.",
      "Could not discard draft.",
    );

  const answerQuestion = (questionId: string) => {
    const answer = (answers[questionId] ?? "").trim();
    if (answer.length === 0) return;
    void act(
      `answer-${questionId}`,
      () => api.answerQuestion(feature.id, questionId, answer),
      "Answer saved.",
      "Could not save the answer.",
    ).then(() => {
      setAnswers((prev) => ({ ...prev, [questionId]: "" }));
    });
  };

  const dispatchTask = (taskId: string) =>
    act(
      `dispatch-${taskId}`,
      () => api.dispatchTask(feature.id, taskId),
      "Task dispatched.",
      "Could not dispatch the task.",
    );

  const dropTask = (taskId: string) =>
    act(
      `drop-${taskId}`,
      () => api.setTaskStatus(feature.id, taskId, "dropped"),
      "Task dismissed.",
      "Could not dismiss the task.",
    );

  const nothingWaiting =
    drafts.length === 0 && openQuestions.length === 0 && needsYouThreads.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-2.5 text-xs">
      <div className="flex flex-col gap-3">
        {/* Goal */}
        <section className="rounded-md border border-border p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Goal
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-2xs"
              onClick={onOpenBrief}
            >
              Edit
            </Button>
          </div>
          {goal.length > 0 ? (
            <p className="mt-1 whitespace-pre-wrap text-foreground">{goal}</p>
          ) : (
            <p className="mt-1 text-muted-foreground">
              No goal yet. Set one in Brief so every thread starts knowing it.
            </p>
          )}
          {acceptance.length > 0 ? (
            <p className="mt-1 text-muted-foreground">
              <span className="font-medium text-foreground">Acceptance:</span> {acceptance}
            </p>
          ) : null}
        </section>

        {/* Needs you */}
        <section className="rounded-md border border-border p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <Icon name="AlertTriangle" className="harbor-text-warning size-3.5" aria-hidden />
            <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Needs you
            </span>
          </div>
          {nothingWaiting ? (
            <p className="text-muted-foreground">Nothing waiting on you.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {needsYouThreads.map((item) => (
                <button
                  key={item.thread.id}
                  type="button"
                  onClick={() => onOpenThread(item.thread.id)}
                  className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1 text-left hover:bg-state-hover"
                >
                  <span className="min-w-0 truncate">
                    <span className="font-medium">{threadDisplayTitle(item.thread)}</span>
                    <span className="ml-1 text-muted-foreground">
                      {item.status === "failed" ? "failed" : "waiting for you"}
                    </span>
                  </span>
                  <Icon name="ArrowRight" className="size-3 shrink-0" aria-hidden />
                </button>
              ))}
              {drafts.map((decision) => (
                <div
                  key={decision.id}
                  className="rounded bg-muted/40 px-2 py-1.5"
                >
                  <p className="font-medium">
                    Draft decision #{decision.seq}: {decision.title}
                  </p>
                  <p className="text-muted-foreground">{decision.choice}</p>
                  <div className="mt-1 flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      className="h-6 px-2 text-2xs"
                      disabled={busyId !== null || disabled}
                      onClick={() => void confirmDecision(decision)}
                    >
                      Confirm
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-2xs"
                      disabled={busyId !== null || disabled}
                      onClick={() => void discardDecision(decision)}
                    >
                      Discard
                    </Button>
                  </div>
                </div>
              ))}
              {openQuestions.map((question) => (
                <div key={question.id} className="rounded bg-muted/40 px-2 py-1.5">
                  <p className="font-medium">
                    Q{question.seq}: {question.question}
                  </p>
                  {question.context.length > 0 ? (
                    <p className="text-muted-foreground">{question.context}</p>
                  ) : null}
                  <div className="mt-1 flex items-end gap-1.5">
                    <Textarea
                      value={answers[question.id] ?? ""}
                      onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                        setAnswers((prev) => ({
                          ...prev,
                          [question.id]: event.target.value,
                        }))
                      }
                      placeholder="Answer…"
                      rows={2}
                      className="min-h-14 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-6 px-2 text-2xs"
                      disabled={
                        busyId !== null ||
                        disabled ||
                        (answers[question.id] ?? "").trim().length === 0
                      }
                      onClick={() => answerQuestion(question.id)}
                    >
                      Answer
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Proposed plan */}
        {suggested.length > 0 ? (
          <section className="rounded-md border border-border p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                Proposed plan ({suggested.length})
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              {suggested.map((task) => (
                <div
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{task.title}</span>
                    <span className="block truncate text-muted-foreground">
                      {task.directory === null ? "Feature root" : `${task.directory}/`}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      className="h-6 px-2 text-2xs"
                      disabled={busyId !== null || disabled}
                      onClick={() => void dispatchTask(task.id)}
                    >
                      Dispatch
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-2xs"
                      disabled={busyId !== null || disabled}
                      onClick={() => void dropTask(task.id)}
                    >
                      Dismiss
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* Running */}
        <section className="rounded-md border border-border p-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Running ({workingThreads.length})
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-2xs"
              onClick={onOpenThreads}
            >
              All threads
            </Button>
          </div>
          {workingThreads.length === 0 ? (
            <p className="text-muted-foreground">No thread is working right now.</p>
          ) : (
            <div className="flex flex-col gap-1">
              {workingThreads.map((item) => (
                <button
                  key={item.thread.id}
                  type="button"
                  onClick={() => onOpenThread(item.thread.id)}
                  className="flex items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-state-hover"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon name="Loading" className="size-3 shrink-0 animate-spin text-primary" aria-hidden />
                    <span className="truncate font-medium">
                      {threadDisplayTitle(item.thread)}
                    </span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {item.locationLabel}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Recent notes */}
        <section className="rounded-md border border-border p-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
              Recent notes
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-2xs"
              onClick={onOpenBrief}
            >
              All notes
            </Button>
          </div>
          {notes.length === 0 ? (
            <p className="text-muted-foreground">
              Threads record progress and handoffs here as they work.
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {notes.map((note) => (
                <li key={note.id} className="rounded bg-muted/40 px-2 py-1">
                  <span
                    className={cn(
                      "mr-1 text-[10px] font-medium uppercase",
                      note.kind === "blocker"
                        ? "text-destructive"
                        : note.kind === "handoff"
                          ? "text-primary"
                          : "text-muted-foreground",
                    )}
                  >
                    {note.kind}
                  </span>
                  {note.directory !== null ? (
                    <span className="mr-1 font-mono text-[10px] text-muted-foreground">
                      {note.directory}/
                    </span>
                  ) : null}
                  <span className="whitespace-pre-wrap text-foreground">{note.body}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex items-center justify-between gap-2 pb-1 text-2xs text-muted-foreground">
          <span>
            {board?.counts.active ?? 0} active · {board?.counts.working ?? 0} working
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-2xs"
            onClick={onOpenDelivery}
          >
            Delivery
          </Button>
        </div>
      </div>
    </div>
  );
}
