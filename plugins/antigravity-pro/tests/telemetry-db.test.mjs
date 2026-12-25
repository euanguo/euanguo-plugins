import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../server.ts";
import { createTelemetryService } from "../lib/telemetry-db.ts";
import { emptyLocalThreadTelemetry, isNativeSubagentActive } from "../lib/telemetry-contract.ts";

function makeEvent(seq, type, data, extra = {}) {
  return {
    id: `evt_${seq}`,
    scope: { kind: "turn", turnId: extra.turnId ?? "turn_1" },
    threadId: extra.threadId ?? "thr_main",
    seq,
    createdAt: extra.createdAt ?? 1_700_000_000_000 + seq * 1000,
    type,
    data,
  };
}

test("TelemetryService folds BB events incrementally, clears pending feedback on follow-up input, matches timers, and builds badges", async () => {
  const eventsByThread = new Map([
    [
      "thr_main",
      [
        makeEvent(1, "thread/identity", {
          providerThreadId: "11111111-2222-3333-4444-555555555555",
        }),
        makeEvent(2, "item/completed", {
          item: {
            id: "i2",
            type: "toolCall",
            tool: "enter_plan_mode",
            status: "completed",
            arguments: { reason: "Architectural design needed" },
          },
        }),
        makeEvent(3, "item/completed", {
          item: {
            id: "i3",
            type: "toolCall",
            tool: "update_steps",
            status: "completed",
            arguments: {
              steps: JSON.stringify([
                { title: "Read backend", status: "done" },
                { title: "Implement UI", status: "in_progress" },
                { title: "Optional polish", status: "skipped" },
              ]),
            },
          },
        }),
        makeEvent(4, "item/completed", {
          item: {
            id: "i4",
            type: "toolCall",
            tool: "exit_plan_mode",
            status: "completed",
            arguments: { plan: "# Implementation Plan\nStep details" },
          },
        }),
        makeEvent(5, "item/completed", {
          item: {
            id: "i5",
            type: "fileRead",
            path: "/Users/example/.gemini/antigravity-cli/skills/research/SKILL.md",
          },
        }),
        makeEvent(6, "item/completed", {
          item: {
            id: "i6",
            type: "toolCall",
            tool: "schedule",
            status: "completed",
            arguments: { DurationSeconds: 30, Prompt: "Wake up after build" },
            result: "Started task-42",
          },
        }),
        makeEvent(7, "item/completed", {
          item: {
            id: "i7",
            type: "toolCall",
            tool: "bbtools_thread_spawn",
            status: "completed",
            arguments: { toolSummary: "Spawn verifier", prompt: "Verify module" },
            result: JSON.stringify({ threadId: "thr_child_1" }),
          },
        }),
        makeEvent(8, "item/completed", {
          item: {
            id: "i8",
            type: "toolCall",
            tool: "bbtools_thread_wait",
            status: "completed",
            arguments: { threadId: "thr_child_1" },
            result: "Timed out waiting for thr_child_1 after 120000ms",
          },
        }),
        makeEvent(9, "item/completed", {
          item: {
            id: "i9",
            type: "toolCall",
            tool: "write_file",
            status: "completed",
            arguments: {
              Path: "/Users/example/brain/11111111-2222-3333-4444-555555555555/walkthrough.md",
              ArtifactMetadata: {
                Summary: "Final summary",
                UserFacing: true,
                RequestFeedback: true,
              },
              Content: "# Walkthrough",
            },
          },
        }),
      ],
    ],
  ]);

  const fakeThreads = new Map([
    [
      "thr_main",
      {
        id: "thr_main",
        providerId: "antigravity-pro",
        providerThreadId: "11111111-2222-3333-4444-555555555555",
        environmentId: "env_local",
        status: "active",
        updatedAt: 1_700_000_010_000,
        title: "Main Thread",
      },
    ],
    [
      "thr_child_1",
      {
        id: "thr_child_1",
        providerId: "antigravity-pro",
        providerThreadId: "22222222-2222-3333-4444-555555555555",
        environmentId: "env_local",
        status: "active",
        title: "Verifier Child",
      },
    ],
  ]);

  const fakeBb = {
    sdk: {
      threads: {
        async get({ threadId }) {
          const thread = fakeThreads.get(threadId);
          return thread ? { thread, environment: { id: "env_local", hostId: "host_1" } } : null;
        },
        events: {
          async list({ threadId, afterSeq, order, limit }) {
            const lim = typeof limit === "string" ? Number(limit) : (limit ?? 50);
            if (lim > 100) {
              throw new Error("HTTP 400: Thread event limit cannot exceed 100");
            }
            const all = eventsByThread.get(threadId) ?? [];
            if (order === "desc") {
              return [...all].reverse().slice(0, lim);
            }
            const afterNum = afterSeq ? Number(afterSeq) : 0;
            const filtered = all.filter((e) => e.seq > afterNum);
            return filtered.slice(0, lim);
          },
        },
      },
      environments: {
        async get({ environmentId }) {
          return environmentId === "env_local"
            ? { environment: { id: environmentId, hostId: "host_1" } }
            : null;
        },
      },
    },
  };

  const localSnapshot = emptyLocalThreadTelemetry("11111111-2222-3333-4444-555555555555");
  localSnapshot.exists = true;
  localSnapshot.usage.model = "gemini-3.5-pro";
  localSnapshot.artifacts = [
    {
      id: "walkthrough.md",
      kind: "markdown",
      name: "walkthrough.md",
      relativePath: "walkthrough.md",
      hostPath: "/Users/example/brain/11111111-2222-3333-4444-555555555555/walkthrough.md",
      summary: "Final summary",
      userFacing: true,
      requestFeedback: true,
      updatedAt: new Date(1_700_000_009_000).toISOString(),
      sizeBytes: 512,
      inlineText: null,
      seq: 9,
    },
  ];
  localSnapshot.messages = [
    {
      id: "m1",
      sender: "scheduler/task-42",
      title: "Timer",
      preview: "Timer fired for task-42",
      timestamp: null,
      priority: null,
    },
  ];

  const service = createTelemetryService({
    bb: fakeBb,
    providerId: "antigravity-pro",
    hostBridge: {
      async readThreadLocalTelemetry() {
        return localSnapshot;
      },
      async readThreadArtifactPreview() {
        return {
          ok: true,
          mode: "text",
          relativePath: "walkthrough.md",
          hostPath: null,
          content: "# Walkthrough",
          mimeType: "text/markdown",
          truncated: false,
          error: null,
        };
      },
    },
  });

  const first = await service.getThreadTelemetry("thr_main");
  assert.equal(first.plan.total, 3);
  assert.equal(first.plan.doneCount, 1);
  assert.equal(first.plan.inProgressCount, 1);
  assert.equal(first.plan.skippedCount, 1);
  assert.equal(first.plan.activeStepTitle, "Implement UI");
  assert.equal(first.plan.modeReason, "Architectural design needed");
  assert.equal(first.plan.planSummary, "Implementation Plan");
  assert.equal(first.skills.length, 1);
  assert.equal(first.skills[0].name, "research");
  assert.equal(first.timers.length, 1);
  assert.equal(first.timers[0].status, "completed");
  assert.equal(first.childThreads.length, 1);
  assert.equal(first.childThreads[0].waitTimeoutCount, 1);
  assert.equal(first.childThreads[0].title, "Verifier Child");
  assert.equal(first.pendingFeedback?.name, "walkthrough.md");
  assert.equal(first.turnModels.turn_1, "gemini-3.5-pro");

  const badges = await service.listThreadsBadgeTelemetry(["thr_main"]);
  assert.equal(badges.thr_main.planDone, 2);
  assert.equal(badges.thr_main.planTotal, 3);
  assert.equal(badges.thr_main.pendingFeedback, true);

  // Append user turn/input/accepted AFTER seq 9 & timestamp -> pendingFeedback clears!
  eventsByThread.get("thr_main").push(
    makeEvent(10, "turn/input/accepted", { text: "Looks good!" }, { createdAt: 1_700_000_015_000 }),
  );
  const second = await service.getThreadTelemetry("thr_main");
  assert.equal(second.pendingFeedback, null);

  // Also prove multi-page pagination (>100 events) succeeds within BB's 100-event page cap
  const pagedEvents = Array.from({ length: 120 }, (_, i) =>
    makeEvent(i + 1, "item/completed", {
      item: { id: `pad_${i}`, type: "fileRead", path: `/repo/src/f${i}.ts` },
    }, { threadId: "thr_paged" }),
  );
  pagedEvents.push(
    makeEvent(125, "item/completed", {
      item: {
        id: "step_tail",
        type: "toolCall",
        tool: "update_steps",
        status: "completed",
        arguments: { steps: [{ title: "Paginated plan step", status: "in_progress" }] },
      },
    }, { threadId: "thr_paged" }),
  );
  eventsByThread.set("thr_paged", pagedEvents);
  fakeThreads.set("thr_paged", {
    id: "thr_paged",
    providerId: "antigravity-pro",
    providerThreadId: null,
    environmentId: null,
    status: "active",
    updatedAt: 1_700_000_200_000,
    title: "Paged Thread",
  });
  const paged = await service.getThreadTelemetry("thr_paged");
  assert.equal(paged.plan.total, 1);
  assert.equal(paged.plan.activeStepTitle, "Paginated plan step");

  // Newer transcript steps override older BB event steps (e.g. final all-done update_steps omitted from ACP stream)
  localSnapshot.planFallback = {
    steps: [
      { title: "Read backend", status: "done" },
      { title: "Implement UI", status: "done" },
      { title: "Optional polish", status: "done" },
    ],
    stepsUpdatedAt: 1_700_000_050_000,
    modeReason: null,
    planMarkdown: null,
    planUpdatedAt: null,
  };
  service.invalidateThread("thr_main");
  const overridden = await service.getThreadTelemetry("thr_main");
  assert.equal(overridden.plan.doneCount, 3);
  assert.equal(overridden.plan.inProgressCount, 0);
  assert.equal(overridden.plan.source, "transcript");

  // Settled parent thread settles stale JSON SUBAGENT_STATE_ALIVE when notFullyIdle is false
  localSnapshot.subagents = [
    {
      conversationId: "sub_stale",
      typeName: "self",
      role: "Stale Standby",
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 10,
      title: null,
      stepCount: null,
      workspaceUris: [],
      notFullyIdle: false,
      killed: false,
    },
  ];
  fakeThreads.set("thr_main", { ...fakeThreads.get("thr_main"), status: "idle" });
  service.invalidateThread("thr_main");
  const settledSnapshot = await service.getThreadTelemetry("thr_main");
  assert.equal(settledSnapshot.subagents[0]?.state, "IDLE");
  assert.equal(isNativeSubagentActive(settledSnapshot.subagents[0]), false);
  const settledBadges = await service.listThreadsBadgeTelemetry(["thr_main"]);
  assert.equal(settledBadges.thr_main.activeBgCount, 1);
});

test("server.ts registers telemetry RPCs, new settings defaults, and invalidates tags on thread events", async () => {
  let settingDescriptors = null;
  let registeredRpc = null;
  const eventHandlers = new Map();
  const invalidatedTags = [];
  const disposeHooks = [];

  const bb = {
    settings: {
      define(descriptors) {
        settingDescriptors = descriptors;
        return {
          async get() {
            return {};
          },
          onChange() {},
        };
      },
    },
    providers: {
      register() {
        return { dispose() {} };
      },
    },
    rpc: {
      register(contract, handlers) {
        registeredRpc = { contract, handlers };
      },
      experimental_invalidate(tags) {
        invalidatedTags.push(tags);
      },
    },
    events: {
      on(name, handler) {
        eventHandlers.set(name, handler);
        return () => {};
      },
    },
    sdk: {
      threads: {
        async get({ threadId }) {
          return {
            thread: {
              id: threadId,
              providerId: "antigravity-pro",
              providerThreadId: null,
              environmentId: null,
              status: "idle",
              updatedAt: Date.now(),
              title: "Server Test Thread",
            },
            environment: null,
          };
        },
        events: {
          async list() {
            return [];
          },
        },
      },
      environments: {
        async get() {
          return null;
        },
      },
    },
    hosts: {
      experimental_client() {
        return {
          async call() {
            throw new Error("Host offline in unit test");
          },
        };
      },
    },
    onDispose(fn) {
      disposeHooks.push(fn);
    },
  };

  await plugin(bb);

  assert.ok(settingDescriptors);
  assert.equal(settingDescriptors.showPlanProgressCard.default, true);
  assert.equal(settingDescriptors.showSidebarTelemetryBadges.default, true);
  assert.equal(settingDescriptors.enrichNativeBridgeDeltas.default, false);
  assert.ok(registeredRpc?.handlers?.getThreadTelemetry);
  assert.ok(registeredRpc?.handlers?.listThreadsBadgeTelemetry);
  assert.ok(registeredRpc?.handlers?.getArtifactPreview);

  const ctx = { experimental_signal: new AbortController().signal };
  const snapshot = await registeredRpc.handlers.getThreadTelemetry({ threadId: "thr_srv" }, ctx);
  assert.equal(snapshot.threadId, "thr_srv");
  assert.equal(snapshot.providerId, "antigravity-pro");

  const badgeMap = await registeredRpc.handlers.listThreadsBadgeTelemetry(
    { keys: ["thr_srv"] },
    ctx,
  );
  assert.equal(badgeMap.thr_srv.planTotal, 0);

  const idleHandler = eventHandlers.get("thread.idle");
  assert.equal(typeof idleHandler, "function");
  idleHandler({ thread: { id: "thr_srv", providerId: "antigravity-pro" } });
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(invalidatedTags.some((tags) => Array.isArray(tags) && tags.includes("telemetry:thr_srv")));

  for (const fn of disposeHooks) fn();
});

function makeLoopbackResetError() {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect ECONNRESET 127.0.0.1:38886"), {
      code: "ECONNRESET",
    }),
  });
}

function makeTelemetryFixture({ eventsList, readLocal }) {
  const debugLogs = [];
  const warnLogs = [];
  const bb = {
    log: {
      debug: (msg) => debugLogs.push(String(msg)),
      warn: (msg) => warnLogs.push(String(msg)),
    },
    sdk: {
      threads: {
        async get({ threadId }) {
          return {
            thread: {
              id: threadId,
              providerId: "antigravity-pro",
              environmentId: "env_primary",
              status: "active",
              updatedAt: 1_700_000_010_000,
              title: "Sample Thread",
            },
            environment: { id: "env_primary", hostId: "host_sample01" },
          };
        },
        events: {
          list: eventsList,
        },
      },
      environments: {
        async get({ environmentId }) {
          return { environment: { id: environmentId, hostId: "host_sample01" } };
        },
      },
    },
  };
  const service = createTelemetryService({
    bb,
    providerId: "antigravity-pro",
    retryDelaysMs: [1, 2],
    hostBridge: {
      readThreadLocalTelemetry:
        readLocal ?? (async () => emptyLocalThreadTelemetry("11111111-2222-3333-4444-555555555555")),
      async readThreadArtifactPreview({ relativePath, mode }) {
        return {
          ok: true,
          mode,
          relativePath,
          hostPath: null,
          content: "preview body",
          mimeType: "text/plain",
          truncated: false,
          error: null,
        };
      },
    },
  });
  return { service, debugLogs, warnLogs };
}

test("TelemetryService degrades gracefully on bare disconnect strings, AbortError, and ECONNRESET (retry + exhaust)", async () => {
  // 1. Bare string from @hono/node-server
  const bare = makeTelemetryFixture({
    eventsList: async () => {
      throw "Client connection prematurely closed.";
    },
  });
  const bareSnap = await bare.service.getThreadTelemetry("thr_sample0001");
  assert.equal(bareSnap.threadId, "thr_sample0001");
  assert.equal(bareSnap.providerId, "antigravity-pro");
  assert.equal(bare.warnLogs.length, 0);
  assert.ok(bare.debugLogs.length >= 1);
  const barePreview = await bare.service.getArtifactPreview({
    threadId: "thr_sample0001",
    relativePath: "plan.md",
    mode: "text",
  });
  assert.equal(barePreview.ok, false);
  assert.equal(barePreview.error, "Thread events temporarily unavailable.");

  // 2. AbortError
  const aborted = makeTelemetryFixture({
    eventsList: async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    },
  });
  const abortSnap = await aborted.service.getThreadTelemetry("thr_sample0002");
  assert.equal(abortSnap.threadId, "thr_sample0002");
  assert.equal(aborted.warnLogs.length, 0);
  const abortPreview = await aborted.service.getArtifactPreview({
    threadId: "thr_sample0002",
    relativePath: "plan.md",
    mode: "text",
  });
  assert.equal(abortPreview.ok, false);

  // 3. ECONNRESET recovers on retry
  let retryCalls = 0;
  const recovering = makeTelemetryFixture({
    eventsList: async () => {
      retryCalls += 1;
      if (retryCalls === 1) throw makeLoopbackResetError();
      return [
        makeEvent(1, "thread/identity", {
          providerThreadId: "11111111-2222-3333-4444-555555555555",
        }, { threadId: "thr_sample0003" }),
      ];
    },
  });
  const recoveredSnap = await recovering.service.getThreadTelemetry("thr_sample0003");
  assert.equal(retryCalls, 2);
  assert.equal(recoveredSnap.providerThreadId, "11111111-2222-3333-4444-555555555555");
  assert.equal(recovering.warnLogs.length, 0);

  // 4. ECONNRESET exhausts retries, degrades cleanly, and emits a 60s rate-limited warn per key.
  let exhaustedCalls = 0;
  const exhausted = makeTelemetryFixture({
    eventsList: async () => {
      exhaustedCalls += 1;
      throw makeLoopbackResetError();
    },
  });
  const exhaustedSnap = await exhausted.service.getThreadTelemetry("thr_sample0004");
  assert.equal(exhaustedCalls, 3);
  assert.equal(exhaustedSnap.threadId, "thr_sample0004");
  assert.equal(exhausted.warnLogs.length, 1);
  // Repeating within the 60s window does not spam duplicate warns for the same key.
  await exhausted.service.getThreadTelemetry("thr_sample0004");
  assert.equal(exhausted.warnLogs.length, 1);
  const exhaustedPreview = await exhausted.service.getArtifactPreview({
    threadId: "thr_sample0004",
    relativePath: "notes.md",
    mode: "text",
  });
  assert.equal(exhaustedPreview.ok, false);
  assert.equal(exhaustedPreview.error, "Thread events temporarily unavailable.");
  assert.equal(exhausted.warnLogs.length, 2);
});

test("TelemetryService preserves page 1 cursor lastSeq on page 2 disconnect and resumes without rescanning", async () => {
  const page1 = Array.from({ length: 100 }, (_, i) =>
    makeEvent(i + 1, "item/completed", {
      item: { id: `p1_${i}`, type: "fileRead", path: `/Users/example/src/f${i}.ts` },
    }, { threadId: "thr_sample0005" }),
  );
  const page2 = [
    makeEvent(101, "item/completed", {
      item: {
        id: "step_p2",
        type: "toolCall",
        tool: "update_steps",
        status: "completed",
        arguments: { steps: [{ title: "Resumed from page 2", status: "in_progress" }] },
      },
    }, { threadId: "thr_sample0005" }),
  ];
  const seenAfterSeqs = [];
  let failPage2 = true;
  const { service } = makeTelemetryFixture({
    eventsList: async ({ afterSeq }) => {
      seenAfterSeqs.push(afterSeq ?? null);
      if (!afterSeq) return page1;
      if (afterSeq === "100" && failPage2) {
        failPage2 = false;
        throw "Client connection prematurely closed.";
      }
      if (afterSeq === "100") return page2;
      return [];
    },
  });

  const partial = await service.getThreadTelemetry("thr_sample0005");
  assert.equal(partial.plan.total, 0);
  assert.deepEqual(seenAfterSeqs, [null, "100"]);

  const resumed = await service.getThreadTelemetry("thr_sample0005");
  assert.deepEqual(seenAfterSeqs, [null, "100", "100"]);
  assert.equal(resumed.plan.total, 1);
  assert.equal(resumed.plan.activeStepTitle, "Resumed from page 2");
});

test("TelemetryService rethrows genuine programming errors without swallowing them", async () => {
  const { service } = makeTelemetryFixture({
    eventsList: async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'seq')");
    },
  });
  await assert.rejects(
    () => service.getThreadTelemetry("thr_sample0006"),
    (err) => err instanceof TypeError && /Cannot read properties of undefined/.test(err.message),
  );
});

test("TelemetryService single-flights 5 concurrent calls and isolates a single caller abort", async () => {
  let eventsListCalls = 0;
  let localReadCalls = 0;
  let releaseEvents;
  const eventsGate = new Promise((resolve) => {
    releaseEvents = resolve;
  });
  const { service } = makeTelemetryFixture({
    eventsList: async () => {
      eventsListCalls += 1;
      await eventsGate;
      return [
        makeEvent(1, "thread/identity", {
          providerThreadId: "11111111-2222-3333-4444-555555555555",
        }, { threadId: "thr_sample0007" }),
        makeEvent(2, "item/completed", {
          item: {
            id: "step_sf",
            type: "toolCall",
            tool: "update_steps",
            status: "completed",
            arguments: { steps: [{ title: "Coalesced step", status: "done" }] },
          },
        }, { threadId: "thr_sample0007" }),
      ];
    },
    readLocal: async () => {
      localReadCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      const snap = emptyLocalThreadTelemetry("11111111-2222-3333-4444-555555555555");
      snap.exists = true;
      snap.usage.model = "gemini-test";
      return snap;
    },
  });

  const abortController = new AbortController();
  const calls = [
    service.getThreadTelemetry("thr_sample0007", abortController.signal),
    service.getThreadTelemetry("thr_sample0007", new AbortController().signal),
    service.getThreadTelemetry("thr_sample0007", new AbortController().signal),
    service.getThreadTelemetry("thr_sample0007", new AbortController().signal),
    service.getThreadTelemetry("thr_sample0007", new AbortController().signal),
  ];

  // Wait a tick so all 5 callers enter the shared single-flight fold before aborting caller 0.
  await new Promise((resolve) => setTimeout(resolve, 10));
  abortController.abort("Client connection prematurely closed.");
  const abortedResult = await calls[0];
  assert.equal(abortedResult.threadId, "thr_sample0007");

  releaseEvents();
  const remaining = await Promise.all(calls.slice(1));
  assert.equal(eventsListCalls, 1);
  assert.equal(localReadCalls, 1);
  for (const snap of remaining) {
    assert.equal(snap.plan.total, 1);
    assert.equal(snap.plan.doneCount, 1);
    assert.equal(snap.usage.model, "gemini-test");
  }
});

test("TelemetryService retries dual-stack AggregateError, does not retry ENOTFOUND, and resumes after hitting maxEventPages", async () => {
  // 1. AggregateError dual-stack loopback error retries and recovers with 0 warns.
  let aggCalls = 0;
  const agg = makeTelemetryFixture({
    eventsList: async () => {
      aggCalls += 1;
      if (aggCalls === 1) {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: new AggregateError(
            [
              Object.assign(new Error("connect ECONNREFUSED ::1:38886"), { code: "ECONNREFUSED" }),
              Object.assign(new Error("read ECONNRESET 127.0.0.1:38886"), { code: "ECONNRESET" }),
            ],
            "dual-stack failure",
          ),
        });
      }
      return [
        makeEvent(1, "thread/identity", {
          providerThreadId: "11111111-2222-3333-4444-555555555555",
        }, { threadId: "thr_sample0008" }),
      ];
    },
  });
  const aggSnap = await agg.service.getThreadTelemetry("thr_sample0008");
  assert.equal(aggCalls, 2);
  assert.equal(aggSnap.providerThreadId, "11111111-2222-3333-4444-555555555555");
  assert.equal(agg.warnLogs.length, 0);

  // 2. Non-transient DNS ENOTFOUND inside fetch failed is neither retried nor swallowed.
  let dnsCalls = 0;
  const dns = makeTelemetryFixture({
    eventsList: async () => {
      dnsCalls += 1;
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND bad.example"), { code: "ENOTFOUND" }),
      });
    },
  });
  await assert.rejects(
    () => dns.service.getThreadTelemetry("thr_sample0009"),
    (err) => err instanceof TypeError && err.message === "fetch failed",
  );
  assert.equal(dnsCalls, 1);

  // 3. Reaching maxEventPages keeps fullyScanned=false so the next call resumes forward.
  const page1 = Array.from({ length: 100 }, (_, i) =>
    makeEvent(i + 1, "item/completed", {
      item: { id: `cap_${i}`, type: "fileRead", path: `/Users/example/src/f${i}.ts` },
    }, { threadId: "thr_sample0010" }),
  );
  const page2 = [
    makeEvent(101, "item/completed", {
      item: {
        id: "step_cap_tail",
        type: "toolCall",
        tool: "update_steps",
        status: "completed",
        arguments: { steps: [{ title: "Beyond page cap", status: "in_progress" }] },
      },
    }, { threadId: "thr_sample0010" }),
  ];
  const afterSeqSeen = [];
  const bbCap = {
    log: { debug() {}, warn() {} },
    sdk: {
      threads: {
        async get({ threadId }) {
          return {
            thread: {
              id: threadId,
              providerId: "antigravity-pro",
              environmentId: "env_primary",
              status: "active",
              updatedAt: 1_700_000_010_000,
              title: "Capped Thread",
            },
            environment: { id: "env_primary", hostId: "host_sample01" },
          };
        },
        events: {
          async list({ afterSeq }) {
            afterSeqSeen.push(afterSeq ?? null);
            if (!afterSeq) return page1;
            if (afterSeq === "100") return page2;
            return [];
          },
        },
      },
      environments: {
        async get({ environmentId }) {
          return { environment: { id: environmentId, hostId: "host_sample01" } };
        },
      },
    },
  };
  const cappedService = createTelemetryService({
    bb: bbCap,
    providerId: "antigravity-pro",
    hostBridge: null,
    retryDelaysMs: [1, 2],
    maxEventPages: 1,
  });
  const firstCap = await cappedService.getThreadTelemetry("thr_sample0010");
  assert.equal(firstCap.plan.total, 0);
  assert.deepEqual(afterSeqSeen, [null]);

  const secondCap = await cappedService.getThreadTelemetry("thr_sample0010");
  assert.deepEqual(afterSeqSeen, [null, "100"]);
  assert.equal(secondCap.plan.total, 1);
  assert.equal(secondCap.plan.activeStepTitle, "Beyond page cap");
});
