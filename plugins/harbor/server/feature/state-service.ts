/**
 * Writes and reads on a feature's live state: notes, questions, planned tasks,
 * thread intents and the event journal.
 *
 * Mirrors `meta-service.ts`: validate, write the store, record one event (which
 * advances the feature's state version), then invalidate the feature's RPC
 * caches. `AGENTS.md` is not rewritten here — live state stays out of the
 * managed block so notes never churn the file.
 */

import type {
  FeatureEvent,
  FeatureNote,
  FeatureQuestion,
  FeatureTask,
  FeatureThreadIntent,
  NoteInput,
  QuestionInput,
  ThreadIntentInput,
} from "../../lib/domain/feature-state.ts";
import type { FeatureMetaStore } from "../../lib/stores/feature-meta-store.ts";
import type { FeatureStateStore } from "../../lib/stores/feature-state-store.ts";
import type { FeatureContextStateInput } from "../../lib/domain/feature-context-card.ts";

export class FeatureStateError extends Error {}

export interface FeatureStateServiceDeps {
  readonly stateStore: FeatureStateStore;
  readonly metaStore: FeatureMetaStore;
  readonly findFeature: (featureId: string) => { readonly id: string; readonly name: string } | undefined;
  readonly publish: () => void;
  readonly invalidate: (tags: readonly string[]) => void;
}

export function createFeatureStateService(deps: FeatureStateServiceDeps) {
  const { stateStore, metaStore, findFeature, publish, invalidate } = deps;

  const requireFeature = (featureId: string) => {
    const feature = findFeature(featureId);
    if (feature === undefined) throw new FeatureStateError("That feature no longer exists.");
    return feature;
  };

  const afterWrite = (featureId: string): void => {
    invalidate(["features", `feature:${featureId}`]);
    publish();
  };

  const recordEvent = (input: {
    readonly featureId: string;
    readonly kind: string;
    readonly actor?: "human" | "agent" | "system";
    readonly threadId?: string | null;
    readonly summary?: string;
  }): number => {
    const seq = stateStore.recordEvent(input);
    invalidate(["features", `feature:${input.featureId}`]);
    return seq;
  };

  const notes = (featureId: string, limit?: number): readonly FeatureNote[] =>
    stateStore.notes(featureId, limit);

  const addNote = (input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly note: NoteInput;
    readonly actor?: "human" | "agent";
  }): FeatureNote => {
    requireFeature(input.featureId);
    const note = stateStore.addNote(input);
    if (note === null) {
      throw new FeatureStateError("That note could not be saved: it is empty or the note log is full.");
    }
    recordEvent({
      featureId: input.featureId,
      kind: "note_added",
      actor: input.actor ?? "agent",
      threadId: input.threadId,
      summary: `[${note.directory ?? "feature"}] ${note.kind}: ${note.body.slice(0, 140)}`,
    });
    afterWrite(input.featureId);
    return note;
  };

  const questions = (featureId: string): readonly FeatureQuestion[] =>
    stateStore.questions(featureId);

  const askQuestion = (input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly question: QuestionInput;
    readonly actor?: "human" | "agent";
  }): FeatureQuestion => {
    requireFeature(input.featureId);
    const asked = stateStore.askQuestion(input);
    if (asked === null) {
      throw new FeatureStateError("That question could not be saved: it is empty or the list is full.");
    }
    recordEvent({
      featureId: input.featureId,
      kind: "question_opened",
      actor: input.actor ?? "agent",
      threadId: input.threadId,
      summary: `Q${asked.seq}: ${asked.question.slice(0, 160)}`,
    });
    afterWrite(input.featureId);
    return asked;
  };

  const answerQuestion = (input: {
    readonly featureId: string;
    readonly questionId: string;
    readonly answer: unknown;
    readonly answeredBy: "human" | "agent";
  }): FeatureQuestion => {
    requireFeature(input.featureId);
    const answered = stateStore.answerQuestion(input);
    if (answered === null) {
      throw new FeatureStateError(
        "That question could not be answered: it is missing, already answered, or the answer is empty.",
      );
    }
    recordEvent({
      featureId: input.featureId,
      kind: "question_answered",
      actor: input.answeredBy,
      summary: `Q${answered.seq} answered: ${answered.answer.slice(0, 140)}`,
    });
    afterWrite(input.featureId);
    return answered;
  };

  const tasks = (featureId: string): readonly FeatureTask[] => stateStore.tasks(featureId);

  const proposePlan = (
    featureId: string,
    input: unknown,
    actor: "human" | "agent" = "agent",
  ): readonly FeatureTask[] => {
    requireFeature(featureId);
    const saved = stateStore.proposePlan(featureId, input);
    if (saved === null || saved.length === 0) {
      throw new FeatureStateError("A plan needs at least one task with a title and prompt, and room in the task list.");
    }
    recordEvent({
      featureId,
      kind: "plan_proposed",
      actor,
      summary: `${saved.length} task${saved.length === 1 ? "" : "s"}: ${saved
        .map((task) => task.title)
        .join(", ")
        .slice(0, 160)}`,
    });
    afterWrite(featureId);
    return saved;
  };

  const setTaskStatus = (input: {
    readonly featureId: string;
    readonly taskId: string;
    readonly status: string;
    readonly threadId?: string | null;
  }): FeatureTask => {
    requireFeature(input.featureId);
    const updated = stateStore.setTaskStatus(input);
    if (updated === null) throw new FeatureStateError("That task could not be updated.");
    recordEvent({
      featureId: input.featureId,
      kind: "task_updated",
      actor: "system",
      threadId: input.threadId ?? updated.threadId,
      summary: `${updated.title} → ${updated.status}`,
    });
    afterWrite(input.featureId);
    return updated;
  };

  const stateVersion = (featureId: string): number => stateStore.stateVersion(featureId);

  const eventsSince = (featureId: string, sinceVersion: number): readonly FeatureEvent[] =>
    stateStore.eventsSince(featureId, sinceVersion);

  const intentOf = (threadId: string): FeatureThreadIntent | null =>
    stateStore.intentOf(threadId);

  const recordIntent = (input: ThreadIntentInput): void => {
    stateStore.recordIntent(input);
  };

  const contextState = (
    featureId: string,
    input: { readonly threadId?: string | null; readonly directory?: string | null } = {},
  ): FeatureContextStateInput => ({
    meta: metaStore.meta(featureId),
    notes: stateStore.notes(featureId, 10),
    questions: stateStore.questions(featureId),
    tasks: stateStore.tasks(featureId),
    intent: input.threadId ? stateStore.intentOf(input.threadId) : null,
    stateVersion: stateStore.stateVersion(featureId),
    directory: input.directory ?? null,
  });

  const deleteForFeature = (featureId: string): void => {
    stateStore.deleteForFeature(featureId);
  };

  return {
    recordEvent,
    notes,
    addNote,
    questions,
    askQuestion,
    answerQuestion,
    tasks,
    proposePlan,
    setTaskStatus,
    stateVersion,
    eventsSince,
    intentOf,
    recordIntent,
    contextState,
    deleteForFeature,
  };
}

export type FeatureStateService = ReturnType<typeof createFeatureStateService>;
