import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  renderFeatureStateDelta,
  renderFeatureStateDigest,
} from "../lib/domain/feature-context-card.ts";
import { EMPTY_BRIEF, type FeatureMeta } from "../lib/domain/feature-meta.ts";
import type {
  FeatureEvent,
  FeatureNote,
  FeatureQuestion,
  FeatureTask,
  FeatureThreadIntent,
} from "../lib/domain/feature-state.ts";

const meta: FeatureMeta = {
  brief: {
    ...EMPTY_BRIEF,
    goal: "Hold p95 latency under 200 ms",
    acceptance: "p95 < 200ms in staging",
  },
  refs: [],
  decisions: [
    {
      id: "d_1",
      featureId: "f_1",
      seq: 4,
      title: "Cache at the edge",
      choice: "Use the CDN",
      rationale: "App-level cache is slower",
      alternativesRejected: [],
      impact: "",
      status: "confirmed",
      author: "human",
      threadId: null,
      supersedes: null,
      supersededBy: null,
      createdAt: 1,
    },
    {
      id: "d_2",
      featureId: "f_1",
      seq: 5,
      title: "Drop old endpoint?",
      choice: "Wait a release",
      rationale: "",
      alternativesRejected: [],
      impact: "",
      status: "draft",
      author: "agent",
      threadId: "thr_1",
      supersedes: null,
      supersededBy: null,
      createdAt: 2,
    },
  ],
};

const note = (seq: number, body: string): FeatureNote => ({
  id: `nt_${seq}`,
  featureId: "f_1",
  seq,
  threadId: "thr_1",
  directory: "web",
  kind: "progress",
  body,
  createdAt: seq,
});

const question = (seq: number, status: FeatureQuestion["status"]): FeatureQuestion => ({
  id: `q_${seq}`,
  featureId: "f_1",
  seq,
  threadId: "thr_1",
  directory: "web",
  question: "Cache per user or per tenant?",
  context: "",
  status,
  answer: status === "answered" ? "Per tenant" : "",
  answeredBy: status === "answered" ? "human" : null,
  answeredAt: status === "answered" ? 3 : null,
  createdAt: 3,
});

const task = (status: FeatureTask["status"]): FeatureTask => ({
  id: "t_1",
  featureId: "f_1",
  seq: 1,
  title: "Profile endpoints",
  prompt: "Profile the quote endpoints",
  directory: "api",
  providerId: null,
  model: null,
  reasoningLevel: null,
  status,
  threadId: null,
  createdAt: 1,
  updatedAt: 1,
});

const intent: FeatureThreadIntent = {
  threadId: "thr_1",
  featureId: "f_1",
  taskId: "t_1",
  title: "Add response caching",
  prompt: "Add response caching to /quotes",
  directory: "web",
  createdAt: 1,
};

describe("the feature state digest", () => {
  it("is empty when there is nothing to say", () => {
    assert.equal(
      renderFeatureStateDigest({
        meta: { brief: EMPTY_BRIEF, refs: [], decisions: [] },
        notes: [],
        questions: [],
        tasks: [],
        intent: null,
        stateVersion: 0,
        directory: null,
      }),
      "",
    );
  });

  it("carries the thread's task, goal, questions, decisions, notes and suggested tasks", () => {
    const digest = renderFeatureStateDigest({
      meta,
      notes: [note(1, "Profiling shows quote calc is 70%")],
      questions: [question(2, "open"), question(1, "answered")],
      tasks: [task("suggested"), task("dispatched")],
      intent,
      stateVersion: 7,
      directory: "web",
    });
    assert.match(digest, /Feature state \(v7\)/u);
    assert.match(digest, /\*\*Your task\.\*\* Add response caching/u);
    assert.match(digest, /\*\*Goal\.\*\* Hold p95 latency under 200 ms/u);
    assert.match(digest, /\*\*Acceptance\.\*\* p95 < 200ms in staging/u);
    assert.match(digest, /Q2 \(open\) \[web\]: Cache per user or per tenant\?/u);
    assert.match(digest, /Q1 \(answered\) \[web\].*→ Per tenant/u);
    assert.match(digest, /do not answer them silently/u);
    assert.match(digest, /#4 Cache at the edge — Use the CDN/u);
    assert.match(digest, /\[web\] progress: Profiling shows quote calc is 70%/u);
    assert.match(digest, /Suggested tasks \(awaiting a person's go-ahead\):/u);
    assert.match(digest, /Profile endpoints \(api\)/u);
    assert.match(digest, /1 draft decision awaiting a person's confirmation/u);
    assert.doesNotMatch(digest, /#5 Drop old endpoint/u);
  });

  it("renders a delta since a version", () => {
    const events: FeatureEvent[] = [
      {
        seq: 8,
        featureId: "f_1",
        kind: "question_opened",
        actor: "agent",
        threadId: "thr_2",
        summary: "Q3: Do we cache 404s?",
        createdAt: 1,
      },
      {
        seq: 9,
        featureId: "f_1",
        kind: "decision_confirmed",
        actor: "human",
        threadId: null,
        summary: "#5 Drop old endpoint",
        createdAt: 2,
      },
    ];
    const delta = renderFeatureStateDelta(events, 7);
    assert.match(delta, /Changed since v7 \(2 events\)/u);
    assert.match(delta, /v8 question_opened by agent: Q3: Do we cache 404s\?/u);
    assert.match(delta, /v9 decision_confirmed by human: #5 Drop old endpoint/u);
    assert.equal(renderFeatureStateDelta([], 7), "");
  });
});

describe("the per-thread feature context card", () => {
  it("prepends the state digest to the base instructions when state is given", async () => {
    const { featureInstructions } = await import("../lib/agent/feature-formatters.ts");
    const rendered = featureInstructions(
      {
        feature: {
          id: "f_1",
          name: "Payments p95",
          slug: "payments-p95",
          state: "active",
          position: 0,
          rootPath: "/home/u/HarborFeatures/payments-p95",
          hostId: "host_a",
        },
        members: [],
        inRoot: true,
      },
      {
        tier: "full",
        state: {
          meta,
          notes: [note(1, "Profiling shows quote calc is 70%")],
          questions: [question(2, "open")],
          tasks: [task("suggested")],
          intent,
          stateVersion: 7,
          directory: null,
        },
      },
    );
    assert.match(rendered, /Feature state \(v7\)/u);
    assert.match(rendered, /\*\*Your task\.\*\* Add response caching/u);
    assert.match(rendered, /Q2 \(open\)/u);
    assert.match(rendered, /With since_version=7 it returns what changed/u);
    assert.match(rendered, /<workspace_folders>/u);
  });
});
