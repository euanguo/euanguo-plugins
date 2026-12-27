/**
 * The live half of a feature's context: notes, open questions, planned tasks,
 * thread intents and the append-only event journal.
 *
 * `feature-meta.ts` owns what a feature *decided* (brief, refs, decisions).
 * This module owns what is happening *now*: what a thread learned, what it
 * needs a person to answer, what work is proposed next, and what changed since
 * a given version.
 *
 * Every input is read through a normalizer here, never trusted from the wire.
 */

import {
  MAX_ANSWER_LENGTH,
  MAX_NOTE_BODY_LENGTH,
  MAX_PLAN_TASKS,
  MAX_QUESTION_CONTEXT_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_TASK_PROMPT_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  NOTE_KINDS,
  QUESTION_STATUSES,
  TASK_STATUSES,
  type NoteKind,
  type QuestionStatus,
  type TaskStatus,
} from "./constants.ts";

export {
  NOTE_KINDS,
  QUESTION_STATUSES,
  TASK_STATUSES,
  type NoteKind,
  type QuestionStatus,
  type TaskStatus,
};

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]+/gu;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(CONTROL_CHARACTERS, " ")
    .replace(/\r\n?/gu, "\n")
    .trim()
    .slice(0, max);
}

function oneLine(value: unknown, max: number): string {
  return cleanText(value, max).replace(/\s+/gu, " ").trim();
}

export interface FeatureNote {
  readonly id: string;
  readonly featureId: string;
  readonly seq: number;
  readonly threadId: string | null;
  readonly directory: string | null;
  readonly kind: NoteKind;
  readonly body: string;
  readonly createdAt: number;
}

export interface FeatureQuestion {
  readonly id: string;
  readonly featureId: string;
  readonly seq: number;
  readonly threadId: string | null;
  readonly directory: string | null;
  readonly question: string;
  readonly context: string;
  readonly status: QuestionStatus;
  readonly answer: string;
  readonly answeredBy: "human" | "agent" | null;
  readonly answeredAt: number | null;
  readonly createdAt: number;
}

export interface FeatureTask {
  readonly id: string;
  readonly featureId: string;
  readonly seq: number;
  readonly title: string;
  readonly prompt: string;
  readonly directory: string | null;
  readonly providerId: string | null;
  readonly model: string | null;
  readonly reasoningLevel: string | null;
  readonly status: TaskStatus;
  readonly threadId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface FeatureEvent {
  readonly seq: number;
  readonly featureId: string;
  readonly kind: string;
  readonly actor: "human" | "agent" | "system";
  readonly threadId: string | null;
  readonly summary: string;
  readonly createdAt: number;
}

/** One line of the cross-feature inbox: a feature and what needs a person. */
export interface FeatureInboxEntry {
  readonly featureId: string;
  readonly name: string;
  readonly state: string;
  readonly needsYou: number;
  readonly failed: number;
  readonly working: number;
  readonly draftDecisions: number;
  readonly openQuestions: number;
  readonly suggestedTasks: number;
  readonly blockers: number;
  readonly wakeAt: number | null;
}

export interface FeatureThreadIntent {
  readonly threadId: string;
  readonly featureId: string;
  readonly taskId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly directory: string | null;
  readonly createdAt: number;
}

export interface NoteInput {
  readonly kind?: unknown;
  readonly body?: unknown;
}

export interface QuestionInput {
  readonly question?: unknown;
  readonly context?: unknown;
  readonly directory?: unknown;
}

export interface PlanTaskInput {
  readonly title?: unknown;
  readonly prompt?: unknown;
  readonly directory?: unknown;
  readonly providerId?: unknown;
  readonly model?: unknown;
  readonly reasoningLevel?: unknown;
}

export interface ThreadIntentInput {
  readonly threadId: string;
  readonly featureId: string;
  readonly taskId?: string | null;
  readonly title?: string | null;
  readonly prompt?: string;
  readonly directory?: string | null;
}

export function validNoteKind(value: unknown): value is NoteKind {
  return typeof value === "string" && (NOTE_KINDS as readonly string[]).includes(value);
}

export function validQuestionStatus(value: unknown): value is QuestionStatus {
  return (
    typeof value === "string" && (QUESTION_STATUSES as readonly string[]).includes(value)
  );
}

export function validTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function readNoteInput(input: NoteInput): {
  readonly kind: NoteKind;
  readonly body: string;
} | null {
  const body = cleanText(input.body, MAX_NOTE_BODY_LENGTH);
  if (body.length === 0) return null;
  return {
    kind: validNoteKind(input.kind) ? input.kind : "progress",
    body,
  };
}

export function readQuestionInput(input: QuestionInput): {
  readonly question: string;
  readonly context: string;
} | null {
  const question = oneLine(input.question, MAX_QUESTION_LENGTH);
  if (question.length === 0) return null;
  return {
    question,
    context: cleanText(input.context, MAX_QUESTION_CONTEXT_LENGTH),
  };
}

export function readAnswerInput(value: unknown): string {
  return cleanText(value, MAX_ANSWER_LENGTH);
}

export function readPlanInput(
  input: unknown,
): readonly {
  readonly title: string;
  readonly prompt: string;
  readonly directory: string | null;
  readonly providerId: string | null;
  readonly model: string | null;
  readonly reasoningLevel: string | null;
}[] {
  const raw = Array.isArray(input) ? input : [];
  const out: {
    readonly title: string;
    readonly prompt: string;
    readonly directory: string | null;
    readonly providerId: string | null;
    readonly model: string | null;
    readonly reasoningLevel: string | null;
  }[] = [];
  for (const entry of raw.slice(0, MAX_PLAN_TASKS)) {
    if (typeof entry !== "object" || entry === null) continue;
    const task = entry as PlanTaskInput;
    const title = oneLine(task.title, MAX_TASK_TITLE_LENGTH);
    const prompt = cleanText(task.prompt, MAX_TASK_PROMPT_LENGTH);
    if (title.length === 0 || prompt.length === 0) continue;
    const directory = oneLine(task.directory, 200);
    out.push({
      title,
      prompt,
      directory: directory.length === 0 ? null : directory,
      providerId: oneLine(task.providerId, 120) || null,
      model: oneLine(task.model, 200) || null,
      reasoningLevel: oneLine(task.reasoningLevel, 60) || null,
    });
  }
  return out;
}

export function readIntentTitle(value: unknown): string {
  return oneLine(value, MAX_TASK_TITLE_LENGTH);
}

/** The version a thread compares against to learn what changed. */
export function versionOf(events: readonly FeatureEvent[]): number {
  return events.reduce((max, event) => Math.max(max, event.seq), 0);
}
