import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { describe, it } from "node:test";
import type { z } from "zod";

import type { Feature, FeatureMember } from "../lib/domain/features.ts";
import {
  createFeatureStateStore,
  FEATURE_STATE_MIGRATIONS,
} from "../lib/stores/feature-state-store.ts";
import { createFeatureStateService } from "../server/feature/state-service.ts";
import { createFeatureMetaStore, FEATURE_META_MIGRATIONS } from "../lib/stores/feature-meta-store.ts";
import {
  registerFeatureTools,
  type FeatureAgentPort,
  type FeatureStatePort,
} from "../lib/agent/tools-features.ts";
import { createAgentToolRegistry } from "../lib/agent/toolkit.ts";

const FEATURE: Feature = {
  id: "f_ai",
  name: "AI 助手",
  slug: "ai-voice",
  state: "active",
  position: 0,
  rootPath: "/home/u/HarborFeatures/ai-voice",
  hostId: "host_1",
};

const MEMBER: FeatureMember = {
  featureId: "f_ai",
  directory: "acme-web",
  path: "/home/u/HarborFeatures/ai-voice/acme-web",
  repository: "acme-web",
  repositoryPath: "/code/acme-web",
  branch: "feat/ai-voice",
  hostId: "host_1",
};

const CONTEXT = { threadId: "thr_1", projectId: "proj_1" };

interface Registration {
  name: string;
  parameters: z.ZodObject<z.ZodRawShape>;
  execute: (params: unknown, context: { threadId: string; projectId: string }) => Promise<string>;
}

function harness() {
  const db = new Database(":memory:");
  for (const statement of FEATURE_META_MIGRATIONS) db.exec(statement);
  for (const statement of FEATURE_STATE_MIGRATIONS) db.exec(statement);
  const metaStore = createFeatureMetaStore(db);
  const stateStore = createFeatureStateStore(db);
  const stateService = createFeatureStateService({
    stateStore,
    metaStore,
    findFeature: (featureId) => (featureId === FEATURE.id ? FEATURE : undefined),
    publish: () => undefined,
    invalidate: () => undefined,
  });
  const state: FeatureStatePort = {
    notes: (featureId, limit) => stateService.notes(featureId, limit),
    addNote: (input) => stateService.addNote({ ...input, actor: "agent" }),
    questions: (featureId) => stateService.questions(featureId),
    askQuestion: (input) => stateService.askQuestion({ ...input, actor: "agent" }),
    tasks: (featureId) => stateService.tasks(featureId),
    proposePlan: (featureId, tasks) => {
      try {
        return stateService.proposePlan(featureId, tasks, "agent");
      } catch {
        return null;
      }
    },
    stateVersion: (featureId) => stateService.stateVersion(featureId),
    eventsSince: (featureId, sinceVersion) => stateService.eventsSince(featureId, sinceVersion),
    intentOf: (threadId) => stateService.intentOf(threadId),
    inbox: async () => [
      {
        featureId: FEATURE.id,
        name: FEATURE.name,
        state: "active",
        needsYou: 0,
        failed: 0,
        working: 1,
        draftDecisions: 0,
        openQuestions: stateService.questions(FEATURE.id).filter((q) => q.status === "open").length,
        suggestedTasks: stateService.tasks(FEATURE.id).filter((t) => t.status === "suggested").length,
        blockers: 0,
        wakeAt: null,
      },
    ],
  };
  const port = {
    locate: () => ({ feature: FEATURE, members: [MEMBER], inRoot: true }),
    locateForThread: () => ({ feature: FEATURE, members: [MEMBER], inRoot: false }),
    features: () => [FEATURE],
    membersOf: () => [MEMBER],
    refLinks: () => [],
    threadLocation: async () => ({ path: MEMBER.path, environmentId: "env_1" }),
    projects: async () => [],
    refresh: async () => undefined,
    meta: () => metaStore.meta(FEATURE.id),
    state,
  } as unknown as FeatureAgentPort;

  const registrations: Registration[] = [];
  const registry = createAgentToolRegistry({
    bb: {
      agents: {
        registerTool(registration: Registration) {
          registrations.push(registration);
        },
      },
    } as never,
    getTier: () => "full",
  });
  registerFeatureTools(registry, port);
  const tool = (name: string): Registration => {
    const found = registrations.find((registration) => registration.name === name);
    assert.ok(found, `${name} is registered`);
    return found;
  };
  return { db, metaStore, stateStore, tool };
}

describe("live feature-state tools", () => {
  it("records a note and advances the state version", async () => {
    const { db, tool } = harness();
    try {
      const note = tool("harbor_feature_note");
      const out = await note.execute(
        { kind: "handoff", body: "Cache layer still missing" },
        CONTEXT,
      );
      assert.match(out, /Recorded note #1 \(handoff\) on "AI 助手"\. State version: v1\./u);
      const empty = await note.execute({ body: "   " }, CONTEXT);
      assert.match(empty, /non-empty body/u);
    } finally {
      db.close();
    }
  });

  it("asks a question, shows it in the brief, and keeps an answer visible", async () => {
    const { db, stateStore, tool } = harness();
    try {
      const asked = await tool("harbor_feature_ask").execute(
        { question: "Cache per user or per tenant?", context: "Affects key design" },
        CONTEXT,
      );
      assert.match(asked, /Asked Q1: "Cache per user or per tenant\?"/u);
      const brief = await tool("harbor_feature_brief").execute(
        { sections: ["questions"] },
        CONTEXT,
      );
      assert.match(brief, /Q1 \[open, acme-web\] Cache per user or per tenant\? \(context: Affects key design\)/u);
      assert.match(brief, /State version: v1/u);

      const question = stateStore.questions(FEATURE.id)[0];
      assert.ok(question !== undefined);
      stateStore.answerQuestion({
        featureId: FEATURE.id,
        questionId: question.id,
        answer: "Per tenant",
        answeredBy: "human",
      });
      const after = await tool("harbor_feature_brief").execute(
        { sections: ["questions"] },
        CONTEXT,
      );
      assert.match(after, /Q1 \[answered, acme-web\] Cache per user or per tenant\? → Per tenant/u);
    } finally {
      db.close();
    }
  });

  it("proposes a plan, replaces it, and surfaces it in the inbox", async () => {
    const { db, tool } = harness();
    try {
      const plan = tool("harbor_feature_plan");
      const first = await plan.execute(
        {
          tasks: [
            { title: "Profile", prompt: "Profile the endpoints", directory: "acme-web" },
            { title: "Cache", prompt: "Add caching" },
          ],
        },
        CONTEXT,
      );
      assert.match(first, /Proposed 2 tasks for "AI 助手"/u);
      assert.match(first, /"Profile" in acme-web\//u);
      const second = await plan.execute({ tasks: [{ title: "Ship", prompt: "Open PR" }] }, CONTEXT);
      assert.match(second, /Proposed 1 task/u);
      const brief = await tool("harbor_feature_brief").execute({ sections: ["tasks"] }, CONTEXT);
      assert.match(brief, /Tasks \(1\)/u);
      assert.match(brief, /\[suggested\] "Ship"/u);
      assert.doesNotMatch(brief, /"Profile"/u);
      const inbox = await tool("harbor_inbox").execute({}, CONTEXT);
      assert.match(inbox, /Needs attention \(1\)/u);
      assert.match(inbox, /"AI 助手" \(f_ai\) \[active\] 1 working, 1 suggested task/u);
    } finally {
      db.close();
    }
  });

  it("returns what changed when the caller passes the version it last saw", async () => {
    const { db, tool } = harness();
    try {
      const note = await tool("harbor_feature_note").execute({ body: "First" }, CONTEXT);
      const version = Number(/State version: v(\d+)/u.exec(note)?.[1]);
      assert.ok(version > 0);
      await tool("harbor_feature_ask").execute({ question: "Which region?" }, CONTEXT);
      const brief = await tool("harbor_feature_brief").execute(
        { sections: ["questions"], since_version: version },
        CONTEXT,
      );
      assert.match(brief, /Changed since v1 \(1 event\)/u);
      assert.match(brief, /question_opened by agent: Q1: Which region\?/u);
      assert.match(brief, /State version: v2/u);
    } finally {
      db.close();
    }
  });
});
