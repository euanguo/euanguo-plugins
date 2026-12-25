import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  experimental_PluginRpcRefusal,
  type JsonValue,
  type PluginInteractionRequest,
  type PluginInteractionResult,
} from "@get-bb/plugin-sdk";
import { classifyItemGroup, groupStewardItems } from "../lib/domain/items.ts";
import { journalMonthPath } from "../lib/domain/memory.ts";
import { STEWARD_IDLE_REAP_MS, STEWARD_STALE_MS } from "../lib/domain/types.ts";
import {
  createStewardStore,
  type SqlDatabaseLike,
  STEWARD_MIGRATIONS,
} from "../server/db.ts";
import { createStewardItemService } from "../server/items/item-service.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
import { createStewardWorkPort } from "../server/work/work-port.ts";

function createTestDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const sql of STEWARD_MIGRATIONS) {
    raw.exec(sql);
  }
  const db: SqlDatabaseLike = {
    prepare(sql: string) {
      const stmt = raw.prepare(sql);
      return {
        get: (...params: unknown[]) => stmt.get(...(params as never[])),
        all: (...params: unknown[]) => stmt.all(...(params as never[])),
        run: (...params: unknown[]) => stmt.run(...(params as never[])),
      };
    },
    exec(sql: string) {
      raw.exec(sql);
    },
  };
  return { raw, db };
}

function createHarness(options?: {
  readonly initialNow?: number;
  readonly requestInput?: (
    req: PluginInteractionRequest,
    opts?: { signal?: AbortSignal },
  ) => Promise<PluginInteractionResult>;
  readonly disposeSignal?: AbortSignal;
}) {
  let clock = options?.initialNow ?? Date.UTC(2026, 11, 25, 12, 0, 0);
  const { raw, db } = createTestDb();
  const store = createStewardStore(db, () => clock);
  const filePort = createInMemoryFilePort();
  const readdGuard = new MemoryReaddGuard(() => clock, {
    load: (id) => store.getForgottenMemories(id),
    save: (id, entries) => store.setForgottenMemories(id, entries),
  });
  const homeService = createStewardHomeService({
    projects: { list: async () => [] as never },
    environments: { experimental_create: async () => { throw new Error("unused"); } },
    filePort,
    readdGuard,
  });

  const invalidations: string[][] = [];
  const wakeCalls: Array<{ stewardId: string; chatId: string; text: string; askedBy?: string | null }> = [];
  const warnings: string[] = [];

  const sessionService = {
    ensureHomeChat: (steward: { id: string; name: string; projectId: string | null }) =>
      store.getHomeChat(steward.id) ??
      store.insertChat({
        stewardId: steward.id,
        kind: "home",
        title: `${steward.name} Home`,
        projectId: steward.projectId,
      }),
    sendChatMessage: async (args: {
      stewardId: string;
      chatId: string;
      text: string;
      askedBy?: string | null;
    }) => {
      wakeCalls.push(args);
      return { delivery: "sent" };
    },
  };

  const itemService = createStewardItemService({
    store,
    homeService,
    ui: options?.requestInput ? { requestInput: options.requestInput } : undefined,
    sessionService,
    invalidate: (tags) => invalidations.push([...tags]),
    warn: (msg) => warnings.push(msg),
    disposeSignal: options?.disposeSignal,
    now: () => clock,
  });

  const stewardA = store.insertSteward({
    slug: "alpha",
    name: "Alpha",
    homeEnvironmentId: "env_primary",
    homePath: "/Users/example/stewards/alpha",
    projectId: "proj_sample0001",
    providerId: "pi",
    model: "model-alpha",
  });
  const stewardB = store.insertSteward({
    slug: "beta",
    name: "Beta",
    homeEnvironmentId: "env_checkout",
    homePath: "/Users/example/stewards/beta",
    projectId: "proj_sample0001",
    providerId: "pi",
    model: "model-beta",
  });
  const homeChatA = sessionService.ensureHomeChat(stewardA);

  return {
    raw,
    store,
    filePort,
    homeService,
    itemService,
    stewardA,
    stewardB,
    homeChatA,
    invalidations,
    wakeCalls,
    warnings,
    getClock: () => clock,
    advanceClock: (ms: number) => {
      clock += ms;
    },
  };
}

describe("Steward 6-state item engine & dual-surface blocking ask", () => {
  it("groups items in Orca order with snooze auto-unsnooze, stale aging, and accurate summarizeNow counts", async () => {
    const h = createHarness();
    const t0 = h.getClock();

    const planned = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Planned task",
      state: "planned",
    });
    const waiting = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Waiting CI",
      state: "waiting",
      waitReason: "CI pending",
    });
    const working = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Active patch",
      state: "working",
    });
    const needsYou = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Approve rollout",
      state: "needs_you",
    });
    const snoozed = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Snoozed waiting",
      state: "waiting",
    });
    h.itemService.snoozeItem({
      uid: snoozed.uid,
      expectedVersion: snoozed.version,
      snoozedUntil: t0 + 3_600_000,
    });
    const staleOld = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Untouched backlog",
      state: "planned",
    });
    // Backdate staleOld directly in SQLite to simulate 8 days without updates.
    h.raw
      .prepare("UPDATE steward_items SET updated_at = ? WHERE uid = ?")
      .run(t0 - STEWARD_STALE_MS - 60_000, staleOld.uid);
    // Backdate needsYou as well to prove needs_you never ages into stale.
    h.raw
      .prepare("UPDATE steward_items SET updated_at = ? WHERE uid = ?")
      .run(t0 - STEWARD_STALE_MS - 60_000, needsYou.uid);

    const closed = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Shipped patch",
      state: "done",
    });

    const summary = h.store.summarizeNow(h.stewardA.id);
    assert.equal(summary.needsYouCount, 1);
    assert.equal(summary.workingCount, 1);
    assert.equal(summary.waitingCount, 1, "snoozed waiting item must be excluded from active waitingCount");
    assert.equal(summary.plannedCount, 2);

    const grouped = groupStewardItems(h.itemService.listItems(h.stewardA.id), t0);
    assert.deepEqual(
      grouped.map((g) => g.group),
      ["needs_you", "working", "waiting", "planned", "snoozed", "stale", "closed"],
    );
    assert.equal(grouped[0]?.items[0]?.uid, needsYou.uid);
    assert.equal(grouped[1]?.items[0]?.uid, working.uid);
    assert.equal(grouped[2]?.items[0]?.uid, waiting.uid);
    assert.equal(grouped[3]?.items[0]?.uid, planned.uid);
    assert.equal(grouped[4]?.items[0]?.uid, snoozed.uid);
    assert.equal(grouped[5]?.items[0]?.uid, staleOld.uid);
    assert.equal(grouped[6]?.items[0]?.uid, closed.uid);

    // Advance past snooze window: item auto-unsnoozes back to waiting.
    assert.equal(
      classifyItemGroup(h.itemService.getItem(snoozed.uid).item, t0 + 3_600_000),
      "waiting",
    );
    h.advanceClock(3_600_000);
    assert.equal(h.store.summarizeNow(h.stewardA.id).waitingCount, 2);

    h.raw.close();
  });

  it("enforces optimistic expectedVersion CAS and appends deterministic journal on done/canceled", async () => {
    const h = createHarness();
    const item = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Refactor checkout flow",
      state: "working",
      links: [{ kind: "pr", label: "#42", target: "https://github.com/example/acme-app/pull/42" }],
      askedBy: "alpha",
    });
    assert.equal(item.version, 1);

    const updated = await h.itemService.updateItem({
      uid: item.uid,
      expectedVersion: 1,
      statusNote: "Tests green",
    });
    assert.equal(updated.version, 2);

    await assert.rejects(
      () =>
        h.itemService.updateItem({
          uid: item.uid,
          expectedVersion: 1,
          statusNote: "Stale write",
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "conflict",
    );

    await assert.rejects(
      () =>
        h.itemService.updateItem({
          uid: "itm_missing0000",
          expectedVersion: 1,
          state: "done",
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
    );

    h.invalidations.length = 0;
    const done = await h.itemService.updateItem({
      uid: item.uid,
      expectedVersion: 2,
      state: "done",
    });
    assert.ok(done.closedAt !== null);

    const expectedJournal = journalMonthPath(done.closedAt);
    const file = await h.filePort.read({
      hostId: h.stewardA.hostId,
      rootPath: h.stewardA.homePath as string,
      relPath: expectedJournal,
    });
    assert.ok(file !== null, "Journal file must be created when closing an item");
    assert.ok(file.content.includes("[done] Refactor checkout flow"));
    assert.ok(file.content.includes("pr: #42"));
    assert.ok(
      h.invalidations.some((tags) => tags.includes(`steward:${h.stewardA.id}:home`)),
      "Home tag must be invalidated when journal is appended",
    );

    h.raw.close();
  });

  it("reassigns items across stewards, migrates event stewardship, clears originChatId, invalidates both, and wakes target", async () => {
    const h = createHarness();
    const item = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Audit release notes",
      state: "working",
      originChatId: h.homeChatA.id,
    });

    // Reassign to owner moves working -> needs_you.
    const toOwner = await h.itemService.reassignItem({
      uid: item.uid,
      expectedVersion: item.version,
      target: { kind: "owner" },
      actor: "alpha",
    });
    assert.equal(toOwner.item.assigneeKind, "owner");
    assert.equal(toOwner.item.state, "needs_you");

    h.invalidations.length = 0;
    const toBeta = await h.itemService.reassignItem({
      uid: item.uid,
      expectedVersion: toOwner.item.version,
      target: { kind: "steward", targetStewardId: h.stewardB.id },
      actor: "owner",
    });
    assert.equal(toBeta.item.stewardId, h.stewardB.id);
    assert.equal(toBeta.item.assigneeKind, "steward");
    assert.equal(toBeta.item.assigneeStewardId, h.stewardB.id);
    assert.equal(toBeta.item.originChatId, null);
    assert.equal(toBeta.wokeTarget, true);

    const events = h.store.listItemEvents(item.uid);
    assert.ok(events.length >= 3);
    assert.ok(events.every((ev) => ev.stewardId === h.stewardB.id));
    assert.ok(events.some((ev) => ev.kind === "reassigned"));

    const flatTags = h.invalidations.flat();
    assert.ok(flatTags.includes(`steward:${h.stewardA.id}:items`));
    assert.ok(flatTags.includes(`steward:${h.stewardB.id}:items`));
    assert.equal(h.wakeCalls.length, 1);
    assert.equal(h.wakeCalls[0]?.stewardId, h.stewardB.id);
    assert.ok(h.wakeCalls[0]?.text.includes("Audit release notes"));

    h.raw.close();
  });

  it("unifies composer submit, RPC answer during pending requestInput, restart wake, and dispose survival", async () => {
    // (a) Answered via composer requestInput submission.
    {
      let describedTitle: string | undefined;
      const h = createHarness({
        requestInput: async (req) => {
          const submission: JsonValue = {
            answers: [{ decisionId: "dec_1", value: "Ship Friday" }],
            comment: "After QA finishes",
          };
          const desc = await req.describeSubmission?.(submission);
          describedTitle = desc?.title;
          return { outcome: "submitted", value: submission };
        },
      });
      const res = await h.itemService.askOwner({
        steward: h.stewardA,
        threadId: "thr_sample0001",
        callId: "call_1",
        originChatId: h.homeChatA.id,
        title: "Choose release window",
        decisions: [
          {
            id: "dec_1",
            prompt: "When should we cut the release?",
            options: [{ label: "Ship Friday", recommended: true }, { label: "Wait Monday" }],
          },
        ],
      });
      assert.equal(res.outcome, "answered");
      assert.equal(res.source, "composer");
      assert.equal(res.item.state, "working");
      assert.equal(res.item.decisions[0]?.resolvedValue, "Ship Friday");
      assert.equal(res.item.pendingInteractionId, null);
      assert.equal(describedTitle, "Answered Choose release window");
      assert.equal(h.wakeCalls.length, 0);
      h.raw.close();
    }

    // (b) Answered via RPC while requestInput is pending -> aborts composer and returns RPC answer cleanly.
    {
      let capturedSignal: AbortSignal | undefined;
      let askStarted!: () => void;
      const startedPromise = new Promise<void>((resolve) => {
        askStarted = resolve;
      });
      const h = createHarness({
        requestInput: async (_req, opts) => {
          capturedSignal = opts?.signal;
          askStarted();
          return await new Promise<PluginInteractionResult>((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => resolve({ outcome: "cancelled", reason: "request-aborted" }),
              { once: true },
            );
          });
        },
      });

      const askPromise = h.itemService.askOwner({
        steward: h.stewardA,
        threadId: "thr_sample0002",
        callId: "call_2",
        originChatId: h.homeChatA.id,
        title: "Pick migration mode",
        decisions: [
          {
            id: "dec_1",
            prompt: "Run dry-run first?",
            options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }],
          },
        ],
      });
      await startedPromise;

      const pendingItem = h.itemService.listItems(h.stewardA.id)[0];
      assert.ok(pendingItem);
      assert.equal(pendingItem.state, "needs_you");

      const rpcAnswer = await h.itemService.answerItem({
        uid: pendingItem.uid,
        expectedVersion: pendingItem.version,
        answers: [{ decisionId: "dec_1", value: "yes" }],
        comment: "Always dry-run",
      });
      assert.equal(rpcAnswer.wokeSteward, false, "live pending ask must not emit duplicate wake");
      assert.equal(capturedSignal?.aborted, true, "pending composer signal must abort immediately");

      const askResult = await askPromise;
      assert.equal(askResult.outcome, "answered");
      assert.equal(askResult.source, "rpc");
      assert.equal(askResult.item.state, "working");
      assert.ok(askResult.summary.includes("yes"));
      assert.equal(h.wakeCalls.length, 0);
      h.raw.close();
    }

    // (c) Answered via RPC after simulated restart (no live pendingAsks handle) -> wakes Steward.
    {
      const h = createHarness();
      const item = await h.itemService.createItem({
        stewardId: h.stewardA.id,
        title: "Confirm webhook secret rotation",
        state: "needs_you",
        originChatId: h.homeChatA.id,
        decisions: [
          {
            id: "dec_1",
            prompt: "Proceed with rotation?",
            options: [{ label: "Proceed", value: "proceed" }],
          },
        ],
      });
      const answered = await h.itemService.answerItem({
        uid: item.uid,
        expectedVersion: item.version,
        answers: [{ decisionId: "dec_1", value: "proceed" }],
      });
      assert.equal(answered.item.state, "working");
      assert.equal(answered.wokeSteward, true);
      assert.equal(h.wakeCalls.length, 1);
      assert.ok(h.wakeCalls[0]?.text.includes("[Item answered: Confirm webhook secret rotation]"));
      h.raw.close();
    }

    // (d) Plugin disposeSignal aborts in-memory handle WITHOUT mutating SQLite needs_you row.
    {
      const disposeController = new AbortController();
      let askStarted!: () => void;
      const startedPromise = new Promise<void>((resolve) => {
        askStarted = resolve;
      });
      const h = createHarness({
        disposeSignal: disposeController.signal,
        requestInput: async (_req, opts) => {
          askStarted();
          return await new Promise<PluginInteractionResult>((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => resolve({ outcome: "cancelled", reason: "plugin-disposed" }),
              { once: true },
            );
          });
        },
      });
      const askPromise = h.itemService.askOwner({
        steward: h.stewardA,
        threadId: "thr_sample0003",
        callId: "call_3",
        title: "Reload survival check",
        decisions: [{ id: "dec_1", prompt: "Keep?", options: [{ label: "Keep" }] }],
      });
      await startedPromise;
      const before = h.itemService.listItems(h.stewardA.id)[0];
      assert.ok(before);
      disposeController.abort(new Error("reload"));
      const disposedOutcome = await askPromise;
      assert.equal(disposedOutcome.outcome, "disposed");
      const after = h.itemService.getItem(before.uid).item;
      assert.equal(after.state, "needs_you");
      assert.equal(after.version, before.version);
      assert.equal(after.pendingInteractionId, before.pendingInteractionId);
      h.raw.close();
    }
  });

  it("P0/P1: skips idle reaping while pendingAsk is live, refuses cross-provider switch, and cancels asks on deleteSteward", async () => {
    let clock = Date.UTC(2026, 11, 25, 12, 0, 0);
    const { raw, db } = createTestDb();
    const store = createStewardStore(db, () => clock);
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => clock, {
      load: (id) => store.getForgottenMemories(id),
      save: (id, entries) => store.setForgottenMemories(id, entries),
    });
    const homeService = createStewardHomeService({
      projects: { list: async () => [] as never },
      environments: {
        experimental_create: async () => {
          throw new Error("unused");
        },
        delete: async () => ({ ok: true, progress: "complete" }),
      },
      filePort,
      readdGuard,
    });
    const stopCalls: string[] = [];
    const archiveCalls: string[] = [];
    const sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      threads: {
        spawn: async () => ({ id: "thr_sample7001" }) as never,
        send: async () => ({ ok: true, delivery: "sent", messageSequence: 1 }) as never,
        update: async ({ threadId }) => ({ id: threadId }) as never,
        stop: async ({ threadId }) => {
          stopCalls.push(threadId);
          return { ok: true, status: "idle" } as never;
        },
        archive: async ({ threadId }) => {
          archiveCalls.push(threadId);
          return { ok: true } as never;
        },
        output: async () => ({ output: "summary" }),
      },
      now: () => clock,
    });

    let askStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      askStarted = resolve;
    });
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      ui: {
        requestInput: async (_req, opts) => {
          askStarted();
          return await new Promise<PluginInteractionResult>((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => resolve({ outcome: "cancelled", reason: "request-aborted" }),
              { once: true },
            );
          });
        },
      },
      now: () => clock,
    });
    sessionService.setAskGuard(itemService);

    const steward = store.insertSteward({
      slug: "reaper-guard",
      name: "Reaper Guard",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/reaper-guard",
      projectId: "proj_sample0001",
      providerId: "pi",
      model: "model-alpha",
    });
    const homeChat = sessionService.ensureHomeChat(steward);
    store.updateChat(homeChat.id, {
      threadId: "thr_sample7001",
      status: "idle",
      lastActiveAt: clock,
    });

    const askPromise = itemService.askOwner({
      steward,
      threadId: "thr_sample7001",
      callId: "call_reap",
      originChatId: homeChat.id,
      title: "Keep alive during 30m idle",
      decisions: [{ id: "dec_1", prompt: "Proceed?", options: [{ label: "Yes" }] }],
    });
    await startedPromise;

    // 30 minutes later: chat is idle, but live pendingAsk MUST prevent reaping.
    clock += STEWARD_IDLE_REAP_MS + 5 * 60_000;
    assert.deepEqual(await sessionService.reapIdleHiddenThreads(clock), []);
    assert.equal(stopCalls.length, 0);

    // Cross-provider switch MUST refuse with conflict while ask is live.
    await assert.rejects(
      () =>
        sessionService.switchStewardRuntime({
          stewardId: steward.id,
          providerId: "codex",
          model: "model-beta",
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "conflict",
    );
    assert.equal(store.getSteward(steward.id)?.providerId, "pi");
    assert.equal(itemService.hasPendingAskForSteward(steward.id), true);

    // deleteSteward MUST cancel live ask cleanly BEFORE deleting steward/threads.
    assert.equal(await sessionService.deleteSteward(steward.id), true);
    const outcome = await askPromise;
    assert.equal(outcome.outcome, "interrupted");
    assert.equal(outcome.source, "system");
    assert.equal(store.getSteward(steward.id), null);
    assert.deepEqual(stopCalls, ["thr_sample7001"]);
    assert.deepEqual(archiveCalls, ["thr_sample7001"]);
    raw.close();
  });

  it("P1: clears needs_you deadlock on cross-steward & same-steward reassignment and clears stale schedule item_uid", async () => {
    let askStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      askStarted = resolve;
    });
    let abortCount = 0;
    const h = createHarness({
      requestInput: async (_req, opts) => {
        askStarted();
        return await new Promise<PluginInteractionResult>((resolve) => {
          opts?.signal?.addEventListener(
            "abort",
            () => {
              abortCount += 1;
              resolve({ outcome: "cancelled", reason: "request-aborted" });
            },
            { once: true },
          );
        });
      },
    });

    // Cross-steward reassignment of needs_you item with unresolved decisions and linked schedule.
    const askItem = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Cross-steward handoff",
      state: "needs_you",
      assigneeKind: "owner",
      decisions: [{ id: "dec_1", prompt: "Which region?", options: [{ label: "us-east" }] }],
    });
    const schedule = h.itemService.createSchedule({
      stewardId: h.stewardA.id,
      kind: "cron",
      name: "Reminder",
      cronExpr: "0 9 * * *",
      itemUid: askItem.uid,
    });
    const reassigned = await h.itemService.reassignItem({
      uid: askItem.uid,
      expectedVersion: askItem.version,
      target: { kind: "steward", targetStewardId: h.stewardB.id },
      actor: "owner",
    });
    assert.equal(reassigned.item.state, "working");
    assert.equal(reassigned.item.decisions.length, 0);
    assert.equal(reassigned.item.stewardId, h.stewardB.id);
    assert.equal(h.store.getSchedule(schedule.id)?.itemUid, null);
    assert.equal(reassigned.wokeTarget, true);

    // Same-steward owner -> steward reassignment aborts live composer ask, flips to working, and wakes Steward A.
    const askPromise = h.itemService.askOwner({
      steward: h.stewardA,
      threadId: "thr_sample7002",
      callId: "call_same",
      originChatId: h.homeChatA.id,
      title: "Back to Steward A",
      decisions: [{ id: "dec_1", prompt: "Handle it?", options: [{ label: "Yes" }] }],
    });
    await startedPromise;
    const liveItem = h.itemService.listItems(h.stewardA.id)[0];
    assert.ok(liveItem);
    h.wakeCalls.length = 0;

    const toSelf = await h.itemService.reassignItem({
      uid: liveItem.uid,
      expectedVersion: liveItem.version,
      target: { kind: "steward", targetStewardId: h.stewardA.id },
      actor: "owner",
    });
    assert.equal(toSelf.item.state, "working");
    assert.equal(toSelf.item.pendingInteractionId, null);
    assert.equal(toSelf.wokeTarget, true);
    assert.equal(abortCount, 1);
    const settled = await askPromise;
    assert.equal(settled.outcome, "reassigned");
    assert.equal(h.wakeCalls.length, 1);
    assert.equal(h.wakeCalls[0]?.stewardId, h.stewardA.id);
    h.raw.close();
  });

  it("P1: enforces duplicate ask guard, owner update abort, SDK length caps, throw cleanup, and system cancel distinction", async () => {
    let seenTitle = "";
    let seenPending = "";
    let seenCompleted = "";
    let mode: "system" | "user" | "throw" | "hang" = "system";
    let askStarted!: () => void;
    const startedPromise = () =>
      new Promise<void>((resolve) => {
        askStarted = resolve;
      });
    const h = createHarness({
      requestInput: async (req, opts) => {
        seenTitle = req.title;
        seenPending = req.presentation?.label?.pending ?? "";
        seenCompleted = req.presentation?.label?.completed ?? "";
        if (mode === "throw") throw new Error("host unreachable");
        if (mode === "system") return { outcome: "cancelled", reason: "thread-stopped" };
        if (mode === "user") return { outcome: "cancelled", reason: "user" };
        askStarted();
        return await new Promise<PluginInteractionResult>((resolve) => {
          opts?.signal?.addEventListener(
            "abort",
            () => resolve({ outcome: "cancelled", reason: "request-aborted" }),
            { once: true },
          );
        });
      },
    });

    // Host length caps + system cancel reason (NOT "Owner dismissed").
    const longTitle = `Long question ${"x".repeat(220)}`;
    const sysRes = await h.itemService.askOwner({
      steward: h.stewardA,
      threadId: "thr_sample7003",
      callId: "call_sys",
      title: longTitle,
      decisions: [{ id: "dec_1", prompt: "Ok?", options: [{ label: "Yes" }] }],
    });
    assert.ok(seenTitle.length <= 160);
    assert.ok(seenPending.length <= 80);
    assert.ok(seenCompleted.length <= 80);
    assert.equal(sysRes.outcome, "interrupted");
    assert.equal(sysRes.source, "system");
    assert.equal(sysRes.summary.includes("Owner dismissed"), false);
    assert.equal(sysRes.item.pendingInteractionId, null);

    // Duplicate askOwner on unresolved needs_you item throws conflict.
    await assert.rejects(
      () =>
        h.itemService.askOwner({
          steward: h.stewardA,
          threadId: "thr_sample7003",
          callId: "call_dup",
          uid: sysRes.item.uid,
          title: "Duplicate ask",
          decisions: [{ id: "dec_1", prompt: "Again?", options: [{ label: "Yes" }] }],
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "conflict",
    );

    // User cancel returns outcome="cancelled", source="cancel".
    mode = "user";
    const userRes = await h.itemService.askOwner({
      steward: h.stewardA,
      threadId: "thr_sample7004",
      callId: "call_user",
      title: "User dismissed test",
      decisions: [{ id: "dec_1", prompt: "Ok?", options: [{ label: "Yes" }] }],
    });
    assert.equal(userRes.outcome, "cancelled");
    assert.equal(userRes.source, "cancel");
    assert.equal(userRes.item.pendingInteractionId, null);

    // requestInput rejection clears pendingInteractionId before rethrowing.
    mode = "throw";
    await assert.rejects(
      () =>
        h.itemService.askOwner({
          steward: h.stewardA,
          threadId: "thr_sample7005",
          callId: "call_throw",
          title: "Throw cleanup test",
          decisions: [{ id: "dec_1", prompt: "Ok?", options: [{ label: "Yes" }] }],
        }),
      /host unreachable/,
    );
    const thrownItem = h.itemService.listItems(h.stewardA.id).find((i) => i.title === "Throw cleanup test");
    assert.equal(thrownItem?.pendingInteractionId, null);

    // Owner updateItem exiting needs_you aborts live ask and clears pendingInteractionId.
    mode = "hang";
    const waitStart = startedPromise();
    const hangPromise = h.itemService.askOwner({
      steward: h.stewardA,
      threadId: "thr_sample7006",
      callId: "call_owner_update",
      title: "Owner closes ask",
      decisions: [{ id: "dec_1", prompt: "Ok?", options: [{ label: "Yes" }] }],
    });
    await waitStart;
    const hangingItem = h.itemService.listItems(h.stewardA.id).find((i) => i.title === "Owner closes ask");
    assert.ok(hangingItem);
    const moved = await h.itemService.updateItem({
      uid: hangingItem.uid,
      expectedVersion: hangingItem.version,
      state: "working",
    });
    assert.equal(moved.pendingInteractionId, null);
    const hangOutcome = await hangPromise;
    assert.equal(hangOutcome.outcome, "interrupted");
    assert.equal(hangOutcome.source, "owner-update");

    h.raw.close();
  });

  it("P1: validates itemUid/watch_pr ownership, avoids partial watchPr mutation, marks worker error on spawn failure, and preserves updated_at on markItemsSeen", async () => {
    const h = createHarness();
    const foreignItem = await h.itemService.createItem({
      stewardId: h.stewardB.id,
      title: "Foreign item",
      state: "planned",
    });

    assert.throws(
      () =>
        h.itemService.createSchedule({
          stewardId: h.stewardA.id,
          kind: "cron",
          name: "Bad FK",
          cronExpr: "0 9 * * *",
          itemUid: foreignItem.uid,
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
    );
    assert.throws(
      () =>
        h.itemService.createSchedule({
          stewardId: h.stewardA.id,
          kind: "watch_pr",
          name: "Missing PR URL",
          eventSpec: {},
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );

    const workPort = createStewardWorkPort({
      store: h.store,
      runner: {
        spawnWorker: async () => {
          throw new Error("worktree failed");
        },
      },
      now: () => h.getClock(),
    });
    await assert.rejects(
      () =>
        workPort.spawnWorker({
          steward: h.stewardA,
          title: "Failing worker",
          prompt: "Do work",
        }),
      /worktree failed/,
    );
    const worker = workPort.listWorkers(h.stewardA.id)[0];
    assert.equal(worker?.status, "error");

    assert.throws(
      () =>
        workPort.watchPr({
          steward: h.stewardA,
          prUrl: "https://github.com/example/acme-app/pull/99",
          workerChatId: worker?.id,
          itemUid: foreignItem.uid,
        }),
      (err: unknown) =>
        err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
    );
    assert.equal(h.store.getChat(worker?.id ?? "")?.prUrl, null);

    // Unseen indicator + markItemsSeen preserving updated_at.
    const seenItem = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Unseen check",
      state: "planned",
    });
    const oldTs = h.getClock() - 3 * 24 * 60 * 60_000;
    h.raw.prepare("UPDATE steward_items SET updated_at = ? WHERE uid = ?").run(oldTs, seenItem.uid);
    const before = h.itemService.getItem(seenItem.uid).item;
    assert.equal(before.hasUnseen, true);
    assert.ok(before.latestEventId !== null);
    assert.ok(h.store.summarizeNow(h.stewardA.id).unseenCount >= 1);

    assert.equal(h.itemService.markItemsSeen(h.stewardA.id, [seenItem.uid]), 1);
    const after = h.itemService.getItem(seenItem.uid).item;
    assert.equal(after.hasUnseen, false);
    assert.equal(after.seenEventId, after.latestEventId);
    assert.equal(after.updatedAt, oldTs, "markItemsSeen MUST NOT modify updated_at");

    // QA P2-1 & P2-2: askOwner with existing uid preserves original title when omitted,
    // and answerItem hands assigneeKind back from owner -> steward.
    const origItem = await h.itemService.createItem({
      stewardId: h.stewardA.id,
      title: "Preserve original title",
      state: "working",
    });
    const askRes = await h.itemService.askOwner({
      steward: h.stewardA,
      threadId: "thr_sample0009",
      callId: "call_preserve_title",
      originChatId: h.homeChatA.id,
      uid: origItem.uid,
      decisions: [
        {
          id: "d1",
          prompt: "Ship now?",
          options: [{ label: "Yes", value: "yes", recommended: true }],
        },
      ],
    });
    assert.equal(askRes.item.title, "Preserve original title");
    assert.equal(askRes.item.assigneeKind, "owner");

    const answered = await h.itemService.answerItem({
      uid: origItem.uid,
      answers: [{ decisionId: "d1", value: "yes" }],
      actor: "owner",
      wakeTarget: false,
    });
    assert.equal(answered.item.state, "working");
    assert.equal(answered.item.assigneeKind, "steward");
    assert.equal(answered.item.assigneeStewardId, h.stewardA.id);

    h.raw.close();
  });
});
