import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { describe, it } from "node:test";

import {
  createFeatureStateStore,
  FEATURE_STATE_MIGRATIONS,
} from "../lib/stores/feature-state-store.ts";

function createStore() {
  const db = new Database(":memory:");
  for (const statement of FEATURE_STATE_MIGRATIONS) db.exec(statement);
  return { db, store: createFeatureStateStore(db) };
}

describe("the feature state store", () => {
  it("appends notes with monotonic seq and newest-first reads", () => {
    const { db, store } = createStore();
    try {
      assert.equal(store.addNote({ featureId: "f_1", threadId: "t1", directory: null, note: { body: "   " } }), null);
      const first = store.addNote({
        featureId: "f_1",
        threadId: "t1",
        directory: "web",
        note: { kind: "progress", body: "Profiling done" },
      });
      const second = store.addNote({
        featureId: "f_1",
        threadId: "t2",
        directory: null,
        note: { kind: "handoff", body: "Next: cache layer" },
      });
      assert.ok(first !== null && second !== null);
      assert.equal(first.seq, 1);
      assert.equal(second.seq, 2);
      assert.equal(second.kind, "handoff");
      const notes = store.notes("f_1");
      assert.deepEqual(notes.map((note) => note.body), ["Next: cache layer", "Profiling done"]);
      assert.equal(store.notes("f_1", 1).length, 1);
      assert.equal(store.notes("f_other").length, 0);
    } finally {
      db.close();
    }
  });

  it("asks and answers a question exactly once", () => {
    const { db, store } = createStore();
    try {
      const asked = store.askQuestion({
        featureId: "f_1",
        threadId: "t1",
        directory: "web",
        question: { question: "Cache per user or per tenant?", context: "Affects key design" },
      });
      assert.ok(asked !== null);
      assert.equal(asked.status, "open");
      assert.equal(asked.seq, 1);
      const answered = store.answerQuestion({
        featureId: "f_1",
        questionId: asked.id,
        answer: "Per tenant",
        answeredBy: "human",
      });
      assert.ok(answered !== null);
      assert.equal(answered.status, "answered");
      assert.equal(answered.answer, "Per tenant");
      assert.equal(answered.answeredBy, "human");
      assert.equal(
        store.answerQuestion({
          featureId: "f_1",
          questionId: asked.id,
          answer: "Again",
          answeredBy: "human",
        }),
        null,
      );
    } finally {
      db.close();
    }
  });

  it("replaces suggested tasks while keeping dispatched ones", () => {
    const { db, store } = createStore();
    try {
      const first = store.proposePlan("f_1", [
        { title: "Profile", prompt: "Profile endpoints", directory: "api" },
        { title: "Cache", prompt: "Add cache", directory: "web" },
      ]);
      assert.equal(first?.length, 2);
      const firstTask = first?.[0];
      assert.ok(firstTask !== undefined);
      const dispatched = store.setTaskStatus({
        featureId: "f_1",
        taskId: firstTask.id,
        status: "dispatched",
        threadId: "thr_9",
      });
      assert.equal(dispatched?.status, "dispatched");
      const second = store.proposePlan("f_1", [{ title: "Ship", prompt: "Open PR" }]);
      assert.equal(second?.length, 1);
      const all = store.tasks("f_1");
      assert.equal(all.length, 2);
      assert.equal(all.filter((task) => task.status === "suggested").length, 1);
      assert.equal(all.filter((task) => task.status === "dispatched").length, 1);
      assert.equal(store.proposePlan("f_1", []), null);
    } finally {
      db.close();
    }
  });

  it("advances the state version with every event and returns deltas", () => {
    const { db, store } = createStore();
    try {
      assert.equal(store.stateVersion("f_1"), 0);
      const v1 = store.recordEvent({ featureId: "f_1", kind: "note_added", summary: "one" });
      const v2 = store.recordEvent({ featureId: "f_1", kind: "question_opened", actor: "agent", summary: "two" });
      assert.ok(v2 > v1);
      assert.equal(store.stateVersion("f_1"), v2);
      const delta = store.eventsSince("f_1", v1);
      assert.equal(delta.length, 1);
      assert.equal(delta[0]?.kind, "question_opened");
      assert.equal(delta[0]?.actor, "agent");
      assert.equal(store.eventsSince("f_1", v2).length, 0);
      assert.equal(store.stateVersion("f_other"), 0);
    } finally {
      db.close();
    }
  });

  it("records a thread intent and deletes all state for a feature", () => {
    const { db, store } = createStore();
    try {
      store.recordIntent({
        threadId: "thr_1",
        featureId: "f_1",
        title: "Add cache",
        prompt: "Add response caching to /quotes",
        directory: "web",
      });
      const intent = store.intentOf("thr_1");
      assert.equal(intent?.title, "Add cache");
      assert.equal(intent?.directory, "web");
      assert.equal(store.intentOf("thr_missing"), null);
      store.addNote({ featureId: "f_1", threadId: "thr_1", directory: null, note: { body: "x" } });
      store.recordEvent({ featureId: "f_1", kind: "note_added" });
      store.deleteForFeature("f_1");
      assert.equal(store.notes("f_1").length, 0);
      assert.equal(store.stateVersion("f_1"), 0);
      assert.equal(store.intentOf("thr_1"), null);
    } finally {
      db.close();
    }
  });
});
