import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { describe, it } from "node:test";

import { createFeatureMetaStore, FEATURE_META_MIGRATIONS } from "../lib/stores/feature-meta-store.ts";
import {
  createFeatureStateStore,
  FEATURE_STATE_MIGRATIONS,
} from "../lib/stores/feature-state-store.ts";
import { createFeatureStateService } from "../server/feature/state-service.ts";
import { featureHandlers } from "../server/rpc/features.ts";
import type { FeatureService } from "../server/feature/service.ts";

const FEATURE = { id: "f_1", name: "Payments p95" } as const;

function handlers() {
  const db = new Database(":memory:");
  for (const statement of FEATURE_META_MIGRATIONS) db.exec(statement);
  for (const statement of FEATURE_STATE_MIGRATIONS) db.exec(statement);
  const metaStore = createFeatureMetaStore(db);
  const stateStore = createFeatureStateStore(db);
  const state = createFeatureStateService({
    stateStore,
    metaStore,
    findFeature: (featureId) => (featureId === FEATURE.id ? FEATURE : undefined),
    publish: () => undefined,
    invalidate: () => undefined,
  });
  const dispatches: unknown[] = [];
  const service = {
    ...state,
    dispatchThread: async (args: unknown) => {
      dispatches.push(args);
      return { threadId: "thr_new", targetPath: "/features/f_1" };
    },
  } as unknown as FeatureService;
  const rpc = featureHandlers({
    bb: {} as never,
    service,
    presets: {} as never,
  });
  return { db, rpc, dispatches };
}

describe("featureMeta RPC live-state actions", () => {
  it("adds a note, asks and answers a question, and returns state", async () => {
    const { db, rpc } = handlers();
    try {
      const meta = rpc.featureMeta;
      await meta({ action: "addNote", featureId: "f_1", kind: "progress", body: "Profiling done" });
      const asked = (await meta({
        action: "askQuestion",
        featureId: "f_1",
        question: "Which region first?",
        context: "Latency differs",
      })) as { question: { id: string; seq: number; status: string } };
      assert.equal(asked.question.seq, 1);
      assert.equal(asked.question.status, "open");
      const answered = (await meta({
        action: "answerQuestion",
        featureId: "f_1",
        questionId: asked.question.id,
        answer: "eu-west",
      })) as { question: { status: string; answer: string; answeredBy: string } };
      assert.equal(answered.question.status, "answered");
      assert.equal(answered.question.answer, "eu-west");
      assert.equal(answered.question.answeredBy, "human");
      const state = (await meta({ action: "getState", featureId: "f_1" })) as {
        state: { notes: unknown[]; questions: unknown[]; tasks: unknown[]; stateVersion: number };
      };
      assert.equal(state.state.notes.length, 1);
      assert.equal(state.state.questions.length, 1);
      assert.ok(state.state.stateVersion >= 3);
    } finally {
      db.close();
    }
  });

  it("sets a plan and dispatches a suggested task with its intent", async () => {
    const { db, rpc, dispatches } = handlers();
    try {
      const meta = rpc.featureMeta;
      const planned = (await meta({
        action: "setPlan",
        featureId: "f_1",
        tasks: [{ title: "Profile", prompt: "Profile endpoints", directory: "api" }],
      })) as unknown as { tasks: { id: string; status: string }[] };
      assert.equal(planned.tasks.length, 1);
      assert.equal(planned.tasks[0]?.status, "suggested");
      const firstTask = planned.tasks[0];
      assert.ok(firstTask !== undefined);
      const taskId = firstTask.id;
      const dispatched = (await meta({ action: "dispatchTask", featureId: "f_1", taskId })) as {
        threadId: string;
      };
      assert.equal(dispatched.threadId, "thr_new");
      assert.equal(dispatches.length, 1);
      assert.equal((dispatches[0] as { taskId: string }).taskId, taskId);
      assert.equal((dispatches[0] as { directory: string }).directory, "api");
      const after = (await meta({ action: "getState", featureId: "f_1" })) as unknown as {
        state: { tasks: { status: string }[] };
      };
      assert.equal(after.state.tasks[0]?.status, "suggested");
      await assert.rejects(
        async () => {
          await meta({ action: "dispatchTask", featureId: "f_1", taskId: "t_missing" } as never);
        },
        /no longer exists/u,
      );
    } finally {
      db.close();
    }
  });
});
