/**
 * Where a feature's live state is stored: notes, questions, planned tasks,
 * thread intents and the append-only event journal.
 *
 * The event journal doubles as the feature's state version: its autoincrement
 * `id` is a global monotonic sequence, and `stateVersion(featureId)` is the
 * newest event id for that feature. A thread that remembers the version it last
 * saw can ask for `eventsSince` and learn exactly what changed.
 *
 * Every read validates what it gets back: a row written by an older build, or
 * edited by hand, degrades to an empty value instead of reaching the UI or an
 * agent as something that cannot be rendered.
 */

import type Database from "better-sqlite3";

import {
  MAX_NOTES,
  MAX_QUESTIONS,
  MAX_TASKS,
} from "../domain/constants.ts";
import {
  readAnswerInput,
  readIntentTitle,
  readNoteInput,
  readPlanInput,
  readQuestionInput,
  validNoteKind,
  validQuestionStatus,
  validTaskStatus,
  type FeatureEvent,
  type FeatureNote,
  type FeatureQuestion,
  type FeatureTask,
  type FeatureThreadIntent,
  type NoteInput,
  type QuestionInput,
  type ThreadIntentInput,
} from "../domain/feature-state.ts";

export const FEATURE_NOTES_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_notes (
  id         TEXT PRIMARY KEY,
  feature_id TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  thread_id  TEXT,
  directory  TEXT,
  kind       TEXT NOT NULL DEFAULT 'progress',
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (feature_id, seq)
)`;

export const FEATURE_QUESTIONS_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_questions (
  id           TEXT PRIMARY KEY,
  feature_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  thread_id    TEXT,
  directory    TEXT,
  question     TEXT NOT NULL,
  context      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'open',
  answer       TEXT NOT NULL DEFAULT '',
  answered_by  TEXT,
  answered_at  INTEGER,
  created_at   INTEGER NOT NULL,
  UNIQUE (feature_id, seq)
)`;

export const FEATURE_TASKS_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_tasks (
  id              TEXT PRIMARY KEY,
  feature_id      TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  title           TEXT NOT NULL,
  prompt          TEXT NOT NULL,
  directory       TEXT,
  provider_id     TEXT,
  model           TEXT,
  reasoning_level TEXT,
  status          TEXT NOT NULL DEFAULT 'suggested',
  thread_id       TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (feature_id, seq)
)`;

export const FEATURE_EVENTS_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  actor      TEXT NOT NULL DEFAULT 'system',
  thread_id  TEXT,
  summary    TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
)`;

export const FEATURE_EVENTS_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS feature_events_feature_idx
  ON feature_events (feature_id, id)`;

export const FEATURE_THREAD_INTENTS_MIGRATION = `CREATE TABLE IF NOT EXISTS feature_thread_intents (
  thread_id  TEXT PRIMARY KEY,
  feature_id TEXT NOT NULL,
  task_id    TEXT,
  title      TEXT NOT NULL DEFAULT '',
  prompt     TEXT NOT NULL DEFAULT '',
  directory  TEXT,
  created_at INTEGER NOT NULL
)`;

export const FEATURE_STATE_TABLES = [
  "feature_notes",
  "feature_questions",
  "feature_tasks",
  "feature_events",
  "feature_thread_intents",
] as const;

/** Appended to the feature journal; never inserted above an applied statement. */
export const FEATURE_STATE_MIGRATIONS = [
  FEATURE_NOTES_MIGRATION,
  FEATURE_QUESTIONS_MIGRATION,
  FEATURE_TASKS_MIGRATION,
  FEATURE_EVENTS_MIGRATION,
  FEATURE_EVENTS_INDEX_MIGRATION,
  FEATURE_THREAD_INTENTS_MIGRATION,
] as const;

export interface FeatureStateStore {
  notes(featureId: string, limit?: number): FeatureNote[];
  addNote(input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly note: NoteInput;
  }): FeatureNote | null;

  questions(featureId: string): FeatureQuestion[];
  askQuestion(input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly question: QuestionInput;
  }): FeatureQuestion | null;
  answerQuestion(input: {
    readonly featureId: string;
    readonly questionId: string;
    readonly answer: unknown;
    readonly answeredBy: "human" | "agent";
  }): FeatureQuestion | null;

  tasks(featureId: string): FeatureTask[];
  proposePlan(
    featureId: string,
    tasks: unknown,
  ): readonly FeatureTask[] | null;
  setTaskStatus(input: {
    readonly featureId: string;
    readonly taskId: string;
    readonly status: string;
    readonly threadId?: string | null;
  }): FeatureTask | null;

  recordEvent(input: {
    readonly featureId: string;
    readonly kind: string;
    readonly actor?: "human" | "agent" | "system";
    readonly threadId?: string | null;
    readonly summary?: string;
  }): number;
  eventsSince(featureId: string, sinceVersion: number, limit?: number): FeatureEvent[];
  stateVersion(featureId: string): number;

  intentOf(threadId: string): FeatureThreadIntent | null;
  recordIntent(input: ThreadIntentInput): void;

  deleteForFeature(featureId: string): void;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function newId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
}

export function createFeatureStateStore(db: Database.Database): FeatureStateStore {
  const nextSeq = (table: string, featureId: string): number => {
    const row = db
      .prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM ${table} WHERE feature_id = ?`)
      .get(featureId) as { next?: unknown } | undefined;
    return numberOf(row?.next) || 1;
  };

  const countFor = (table: string, featureId: string): number => {
    const row = db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE feature_id = ?`)
      .get(featureId) as { n?: unknown } | undefined;
    return numberOf(row?.n);
  };

  const notes: FeatureStateStore["notes"] = (featureId, limit) => {
    const rows = (
      limit === undefined
        ? db
            .prepare(
              `SELECT id, feature_id, seq, thread_id, directory, kind, body, created_at
                 FROM feature_notes WHERE feature_id = ? ORDER BY seq DESC`,
            )
            .all(featureId)
        : db
            .prepare(
              `SELECT id, feature_id, seq, thread_id, directory, kind, body, created_at
                 FROM feature_notes WHERE feature_id = ? ORDER BY seq DESC LIMIT ?`,
            )
            .all(featureId, limit)
    ) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: textOf(row.id),
      featureId: textOf(row.feature_id),
      seq: numberOf(row.seq),
      threadId: nullableText(row.thread_id),
      directory: nullableText(row.directory),
      kind: validNoteKind(row.kind) ? row.kind : "progress",
      body: textOf(row.body),
      createdAt: numberOf(row.created_at),
    }));
  };

  const addNote: FeatureStateStore["addNote"] = ({ featureId, threadId, directory, note }) => {
    const parsed = readNoteInput(note);
    if (parsed === null) return null;
    if (countFor("feature_notes", featureId) >= MAX_NOTES) return null;
    const seq = nextSeq("feature_notes", featureId);
    const id = newId("nt");
    const createdAt = Date.now();
    db.prepare(
      `INSERT INTO feature_notes (id, feature_id, seq, thread_id, directory, kind, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, featureId, seq, threadId, directory, parsed.kind, parsed.body, createdAt);
    return { id, featureId, seq, threadId, directory, kind: parsed.kind, body: parsed.body, createdAt };
  };

  const questionFrom = (row: Record<string, unknown>): FeatureQuestion => ({
    id: textOf(row.id),
    featureId: textOf(row.feature_id),
    seq: numberOf(row.seq),
    threadId: nullableText(row.thread_id),
    directory: nullableText(row.directory),
    question: textOf(row.question),
    context: textOf(row.context),
    status: validQuestionStatus(row.status) ? row.status : "open",
    answer: textOf(row.answer),
    answeredBy:
      row.answered_by === "human" || row.answered_by === "agent" ? row.answered_by : null,
    answeredAt: row.answered_at === null || row.answered_at === undefined ? null : numberOf(row.answered_at),
    createdAt: numberOf(row.created_at),
  });

  const questions: FeatureStateStore["questions"] = (featureId) => {
    const rows = db
      .prepare(
        `SELECT id, feature_id, seq, thread_id, directory, question, context, status,
                answer, answered_by, answered_at, created_at
           FROM feature_questions WHERE feature_id = ? ORDER BY seq ASC`,
      )
      .all(featureId) as Record<string, unknown>[];
    return rows.map(questionFrom);
  };

  const askQuestion: FeatureStateStore["askQuestion"] = ({
    featureId,
    threadId,
    directory,
    question,
  }) => {
    const parsed = readQuestionInput(question);
    if (parsed === null) return null;
    if (countFor("feature_questions", featureId) >= MAX_QUESTIONS) return null;
    const seq = nextSeq("feature_questions", featureId);
    const id = newId("q");
    const createdAt = Date.now();
    db.prepare(
      `INSERT INTO feature_questions
         (id, feature_id, seq, thread_id, directory, question, context, status, answer, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', '', ?)`,
    ).run(id, featureId, seq, threadId, directory, parsed.question, parsed.context, createdAt);
    return {
      id,
      featureId,
      seq,
      threadId,
      directory,
      question: parsed.question,
      context: parsed.context,
      status: "open",
      answer: "",
      answeredBy: null,
      answeredAt: null,
      createdAt,
    };
  };

  const answerQuestion: FeatureStateStore["answerQuestion"] = ({
    featureId,
    questionId,
    answer,
    answeredBy,
  }) => {
    const clean = readAnswerInput(answer);
    if (clean.length === 0) return null;
    const now = Date.now();
    const result = db
      .prepare(
        `UPDATE feature_questions
            SET status = 'answered', answer = ?, answered_by = ?, answered_at = ?
          WHERE feature_id = ? AND id = ? AND status = 'open'`,
      )
      .run(clean, answeredBy, now, featureId, questionId);
    if (result.changes === 0) return null;
    const row = db
      .prepare(
        `SELECT id, feature_id, seq, thread_id, directory, question, context, status,
                answer, answered_by, answered_at, created_at
           FROM feature_questions WHERE feature_id = ? AND id = ?`,
      )
      .get(featureId, questionId) as Record<string, unknown> | undefined;
    return row === undefined ? null : questionFrom(row);
  };

  const taskFrom = (row: Record<string, unknown>): FeatureTask => ({
    id: textOf(row.id),
    featureId: textOf(row.feature_id),
    seq: numberOf(row.seq),
    title: textOf(row.title),
    prompt: textOf(row.prompt),
    directory: nullableText(row.directory),
    providerId: nullableText(row.provider_id),
    model: nullableText(row.model),
    reasoningLevel: nullableText(row.reasoning_level),
    status: validTaskStatus(row.status) ? row.status : "suggested",
    threadId: nullableText(row.thread_id),
    createdAt: numberOf(row.created_at),
    updatedAt: numberOf(row.updated_at),
  });

  const tasks: FeatureStateStore["tasks"] = (featureId) => {
    const rows = db
      .prepare(
        `SELECT id, feature_id, seq, title, prompt, directory, provider_id, model,
                reasoning_level, status, thread_id, created_at, updated_at
           FROM feature_tasks WHERE feature_id = ? ORDER BY seq ASC`,
      )
      .all(featureId) as Record<string, unknown>[];
    return rows.map(taskFrom);
  };

  const proposePlan: FeatureStateStore["proposePlan"] = (featureId, input) => {
    const parsed = readPlanInput(input);
    if (parsed.length === 0) return null;
    const suggested = db
      .prepare(`SELECT COUNT(*) AS n FROM feature_tasks WHERE feature_id = ? AND status = 'suggested'`)
      .get(featureId) as { n?: unknown } | undefined;
    const kept = countFor("feature_tasks", featureId) - numberOf(suggested?.n);
    if (kept + parsed.length > MAX_TASKS) return null;
    const now = Date.now();
    db.prepare(`DELETE FROM feature_tasks WHERE feature_id = ? AND status = 'suggested'`).run(
      featureId,
    );
    let seq = nextSeq("feature_tasks", featureId);
    const created: FeatureTask[] = [];
    for (const task of parsed) {
      const id = newId("t");
      db.prepare(
        `INSERT INTO feature_tasks
           (id, feature_id, seq, title, prompt, directory, provider_id, model,
            reasoning_level, status, thread_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?, ?)`,
      ).run(
        id,
        featureId,
        seq,
        task.title,
        task.prompt,
        task.directory,
        task.providerId,
        task.model,
        task.reasoningLevel,
        now,
        now,
      );
      created.push({
        id,
        featureId,
        seq,
        title: task.title,
        prompt: task.prompt,
        directory: task.directory,
        providerId: task.providerId,
        model: task.model,
        reasoningLevel: task.reasoningLevel,
        status: "suggested",
        threadId: null,
        createdAt: now,
        updatedAt: now,
      });
      seq += 1;
    }
    return created;
  };

  const setTaskStatus: FeatureStateStore["setTaskStatus"] = ({
    featureId,
    taskId,
    status,
    threadId,
  }) => {
    if (!validTaskStatus(status)) return null;
    const now = Date.now();
    const result = db
      .prepare(
        `UPDATE feature_tasks
            SET status = ?, thread_id = COALESCE(?, thread_id), updated_at = ?
          WHERE feature_id = ? AND id = ?`,
      )
      .run(status, threadId ?? null, now, featureId, taskId);
    if (result.changes === 0) return null;
    const row = db
      .prepare(
        `SELECT id, feature_id, seq, title, prompt, directory, provider_id, model,
                reasoning_level, status, thread_id, created_at, updated_at
           FROM feature_tasks WHERE feature_id = ? AND id = ?`,
      )
      .get(featureId, taskId) as Record<string, unknown> | undefined;
    return row === undefined ? null : taskFrom(row);
  };

  const recordEvent: FeatureStateStore["recordEvent"] = ({
    featureId,
    kind,
    actor,
    threadId,
    summary,
  }) => {
    const result = db
      .prepare(
        `INSERT INTO feature_events (feature_id, kind, actor, thread_id, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(featureId, kind, actor ?? "system", threadId ?? null, summary ?? "", Date.now());
    return Number(result.lastInsertRowid);
  };

  const eventsSince: FeatureStateStore["eventsSince"] = (featureId, sinceVersion, limit = 50) => {
    const rows = db
      .prepare(
        `SELECT id, feature_id, kind, actor, thread_id, summary, created_at
           FROM feature_events
          WHERE feature_id = ? AND id > ?
          ORDER BY id ASC LIMIT ?`,
      )
      .all(featureId, sinceVersion, limit) as Record<string, unknown>[];
    return rows.map((row) => ({
      seq: numberOf(row.id),
      featureId: textOf(row.feature_id),
      kind: textOf(row.kind),
      actor:
        row.actor === "human" || row.actor === "agent" || row.actor === "system"
          ? row.actor
          : "system",
      threadId: nullableText(row.thread_id),
      summary: textOf(row.summary),
      createdAt: numberOf(row.created_at),
    }));
  };

  const stateVersion: FeatureStateStore["stateVersion"] = (featureId) => {
    const row = db
      .prepare(`SELECT COALESCE(MAX(id), 0) AS v FROM feature_events WHERE feature_id = ?`)
      .get(featureId) as { v?: unknown } | undefined;
    return numberOf(row?.v);
  };

  const intentOf: FeatureStateStore["intentOf"] = (threadId) => {
    const row = db
      .prepare(
        `SELECT thread_id, feature_id, task_id, title, prompt, directory, created_at
           FROM feature_thread_intents WHERE thread_id = ?`,
      )
      .get(threadId) as Record<string, unknown> | undefined;
    if (row === undefined) return null;
    return {
      threadId: textOf(row.thread_id),
      featureId: textOf(row.feature_id),
      taskId: nullableText(row.task_id),
      title: textOf(row.title),
      prompt: textOf(row.prompt),
      directory: nullableText(row.directory),
      createdAt: numberOf(row.created_at),
    };
  };

  const recordIntent: FeatureStateStore["recordIntent"] = (input) => {
    db.prepare(
      `INSERT INTO feature_thread_intents (thread_id, feature_id, task_id, title, prompt, directory, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         feature_id = excluded.feature_id,
         task_id    = excluded.task_id,
         title      = excluded.title,
         prompt     = excluded.prompt,
         directory  = excluded.directory,
         created_at = excluded.created_at`,
    ).run(
      input.threadId,
      input.featureId,
      input.taskId ?? null,
      readIntentTitle(input.title),
      input.prompt ?? "",
      input.directory ?? null,
      Date.now(),
    );
  };

  const deleteForFeature: FeatureStateStore["deleteForFeature"] = (featureId) => {
    for (const table of FEATURE_STATE_TABLES) {
      if (table === "feature_thread_intents") {
        db.prepare(`DELETE FROM feature_thread_intents WHERE feature_id = ?`).run(featureId);
      } else {
        db.prepare(`DELETE FROM ${table} WHERE feature_id = ?`).run(featureId);
      }
    }
  };

  return {
    notes,
    addNote,
    questions,
    askQuestion,
    answerQuestion,
    tasks,
    proposePlan,
    setTaskStatus,
    recordEvent,
    eventsSince,
    stateVersion,
    intentOf,
    recordIntent,
    deleteForFeature,
  };
}
