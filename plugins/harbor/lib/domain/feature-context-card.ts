/**
 * The live half of a feature's context, rendered as a compact digest.
 *
 * `feature-context.ts` renders what a feature *decided* (the managed block in
 * `AGENTS.md`). This module renders what is happening *now* — the task this
 * thread was dispatched for, the goal, the open questions, the decisions that
 * stand, recent notes — and the delta since a version a thread last saw.
 *
 * Pure TypeScript: no React, no SDK, no filesystem. Both the server-side
 * instruction injection and the agent tool read from these functions so a
 * thread and its tool output can never disagree.
 */

import { activeDecisions, type FeatureMeta } from "./feature-meta.ts";
import type {
  FeatureEvent,
  FeatureNote,
  FeatureQuestion,
  FeatureTask,
  FeatureThreadIntent,
} from "./feature-state.ts";

export interface FeatureContextStateInput {
  readonly meta: FeatureMeta;
  readonly notes: readonly FeatureNote[];
  readonly questions: readonly FeatureQuestion[];
  readonly tasks: readonly FeatureTask[];
  readonly intent: FeatureThreadIntent | null;
  readonly stateVersion: number;
  /** The repository folder this thread runs in, when it is one of the members. */
  readonly directory: string | null;
}

const DIGEST_GOAL_LIMIT = 240;
const DIGEST_ACCEPTANCE_LIMIT = 200;
const DIGEST_PROMPT_LIMIT = 260;
const DIGEST_NOTE_LIMIT = 200;
const DIGEST_QUESTION_LIMIT = 5;
const DIGEST_DECISION_LIMIT = 5;
const DIGEST_NOTE_COUNT = 3;
const DIGEST_TASK_LIMIT = 4;

function oneLine(value: string, limit: number): string {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  return collapsed.length > limit ? `${collapsed.slice(0, limit - 1)}…` : collapsed;
}

/** "Open question Q2: …" lines, open ones first, then the newest answered. */
export function describeOpenQuestions(
  questions: readonly FeatureQuestion[],
  limit: number = DIGEST_QUESTION_LIMIT,
): string[] {
  const open = questions.filter((question) => question.status === "open");
  const answered = questions
    .filter((question) => question.status === "answered")
    .slice(-2);
  return [...open, ...answered]
    .slice(0, limit)
    .map((question) => {
      const id = `Q${question.seq}`;
      const where = question.directory === null ? "" : ` [${question.directory}]`;
      if (question.status === "answered") {
        return `- ${id} (answered)${where}: ${oneLine(question.question, 160)} → ${oneLine(question.answer, 160)}`;
      }
      return `- ${id} (open)${where}: ${oneLine(question.question, 180)}`;
    });
}

/**
 * The compact state digest injected at thread start, or prepended to the tool
 * read. Returns an empty string when there is nothing to say yet.
 */
export function renderFeatureStateDigest(input: FeatureContextStateInput): string {
  const sections: string[] = [];

  const intent = input.intent;
  if (intent !== null && (intent.title.length > 0 || intent.prompt.length > 0)) {
    const heading =
      intent.title.length > 0 ? intent.title : oneLine(intent.prompt, 120);
    const detail =
      intent.prompt.trim().length > 0 && intent.prompt.trim() !== heading
        ? ` — ${oneLine(intent.prompt, DIGEST_PROMPT_LIMIT)}`
        : "";
    sections.push(`**Your task.** ${oneLine(heading, 160)}${detail}`);
  }

  const requirement: string[] = [];
  const goal = oneLine(input.meta.brief.goal, DIGEST_GOAL_LIMIT);
  if (goal.length > 0) requirement.push(`**Goal.** ${goal}`);
  const acceptance = oneLine(input.meta.brief.acceptance, DIGEST_ACCEPTANCE_LIMIT);
  if (acceptance.length > 0) requirement.push(`**Acceptance.** ${acceptance}`);
  if (requirement.length > 0) sections.push(requirement.join("\n"));

  const questions = describeOpenQuestions(input.questions);
  if (questions.length > 0) {
    const openCount = input.questions.filter((q) => q.status === "open").length;
    const heading =
      openCount > 0
        ? `**Questions for a person** (${openCount} open; do not answer them silently):`
        : "**Questions settled:**";
    sections.push(`${heading}\n${questions.join("\n")}`);
  }

  const decisions = [...activeDecisions(input.meta.decisions)]
    .reverse()
    .slice(0, DIGEST_DECISION_LIMIT);
  if (decisions.length > 0) {
    sections.push(
      `**Decisions that stand:**\n${decisions
        .map(
          (decision) =>
            `- #${decision.seq} ${oneLine(decision.title, 120)} — ${oneLine(decision.choice, 160)}`,
        )
        .join("\n")}`,
    );
  }

  const notes = [...input.notes].reverse().slice(0, DIGEST_NOTE_COUNT);
  if (notes.length > 0) {
    sections.push(
      `**Recent notes:**\n${notes
        .map((note) => {
          const where = note.directory === null ? "" : `[${note.directory}] `;
          return `- ${where}${note.kind}: ${oneLine(note.body, DIGEST_NOTE_LIMIT)}`;
        })
        .join("\n")}`,
    );
  }

  const suggested = input.tasks.filter((task) => task.status === "suggested");
  if (suggested.length > 0) {
    const shown = suggested.slice(0, DIGEST_TASK_LIMIT).map(
      (task) => `- ${oneLine(task.title, 100)}${task.directory === null ? "" : ` (${task.directory})`}`,
    );
    const more = suggested.length > DIGEST_TASK_LIMIT ? `\n- … ${suggested.length - DIGEST_TASK_LIMIT} more` : "";
    sections.push(`**Suggested tasks (awaiting a person's go-ahead):**\n${shown.join("\n")}${more}`);
  }

  const drafts = input.meta.decisions.filter((decision) => decision.status === "draft").length;
  if (drafts > 0) {
    sections.push(
      `_${drafts} draft decision${drafts === 1 ? "" : "s"} awaiting a person's confirmation._`,
    );
  }

  if (sections.length === 0) return "";
  return `## Feature state (v${input.stateVersion})\n\n${sections.join("\n\n")}`;
}

/** One line per event that happened after the version the thread last saw. */
export function renderFeatureStateDelta(
  events: readonly FeatureEvent[],
  sinceVersion: number,
): string {
  if (events.length === 0) return "";
  const lines = events.map((event) => {
    const actor = event.actor === "system" ? "" : ` by ${event.actor}`;
    const summary = event.summary.trim().length > 0 ? `: ${oneLine(event.summary, 160)}` : "";
    return `- v${event.seq} ${event.kind}${actor}${summary}`;
  });
  const head =
    sinceVersion <= 0
      ? `Events (${events.length}):`
      : `Changed since v${sinceVersion} (${events.length} event${events.length === 1 ? "" : "s"}):`;
  return `${head}\n${lines.join("\n")}`;
}

/** A one-line count summary used by lists and inboxes. */
export function featureStateCounts(input: {
  readonly notes: readonly FeatureNote[];
  readonly questions: readonly FeatureQuestion[];
  readonly tasks: readonly FeatureTask[];
}): { readonly notes: number; readonly openQuestions: number; readonly suggestedTasks: number } {
  return {
    notes: input.notes.length,
    openQuestions: input.questions.filter((question) => question.status === "open").length,
    suggestedTasks: input.tasks.filter((task) => task.status === "suggested").length,
  };
}
