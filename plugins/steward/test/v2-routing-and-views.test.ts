import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  LAST_VISITED_ROUTE_STORAGE_KEY,
  MAX_NAV_SOURCE_DEPTH,
  clearLastVisitedRoute,
  clearNavSources,
  getActiveStewardRoute,
  peekNavSource,
  popNavSource,
  pushNavSource,
  readLastVisitedRoute,
  recordLastVisitedRoute,
  resetNavHistoryForTests,
  setActiveStewardRoute,
} from "../lib/ui/nav-history.ts";
import {
  STEWARD_RESERVED_SEGMENTS,
  buildStewardRoute,
  buildStewardSubPath,
  isRootSubPath,
  isStewardSecondaryRoute,
  isStewardTopLevelRoute,
  parseStewardRoute,
  parseStewardSubPath,
  stewardRoutesEqual,
  type StewardAppRoute,
} from "../lib/ui/route.ts";
import {
  clearPendingPanelDeepLink,
  consumePendingInspectorIntentForSteward,
  peekPendingInspectorIntent,
  peekPendingPanelDeepLink,
  resetPendingDeepLinksForTests,
  setPendingInspectorIntent,
  setPendingPanelDeepLink,
  subscribePendingPanelDeepLink,
} from "../lib/ui/panel-tabs.ts";
import {
  buildInboxAnswerPayload,
  decisionAllowsFreeText,
} from "../lib/ui/inbox-answer.ts";
import {
  STEWARD_MAX_FORWARD_QUOTE_CHARS,
  truncateForwardQuote,
} from "../lib/ui/format.ts";
import type { StewardItemDecision } from "../lib/domain/types.ts";
import {
  buildMonthGridDays,
  expandScheduleOccurrencesInRange,
  formatLocalDayKey,
  formatTimeHHMM,
  type CalendarScheduleInput,
} from "../lib/ui/schedule-calendar.ts";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");
const CHUNKS_DIR = path.join(DIST_DIR, "chunks");

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function makeSchedule(
  overrides: Partial<CalendarScheduleInput> & { id: string },
): CalendarScheduleInput {
  return {
    kind: "cron",
    name: overrides.id,
    cronExpr: null,
    timezone: null,
    runAt: null,
    nextRunAt: null,
    enabled: true,
    ...overrides,
  };
}

function collectJsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

describe("Unified Steward v2 workbench routes", () => {
  it("parses and builds every canonical global view route", () => {
    assert.deepEqual(parseStewardRoute(""), { view: "root" });
    assert.deepEqual(parseStewardRoute("/"), { view: "root" });
    assert.deepEqual(parseStewardRoute("chats"), { view: "chats" });
    assert.deepEqual(parseStewardRoute("inbox"), {
      view: "inbox",
      tab: "needs_you",
    });
    assert.deepEqual(parseStewardRoute("inbox/needs_you"), {
      view: "inbox",
      tab: "needs_you",
    });
    assert.deepEqual(parseStewardRoute("inbox/active"), {
      view: "inbox",
      tab: "active",
    });
    assert.deepEqual(parseStewardRoute("inbox/closed"), {
      view: "inbox",
      tab: "closed",
    });
    assert.deepEqual(parseStewardRoute("routines"), {
      view: "routines",
      mode: "list",
    });
    assert.deepEqual(parseStewardRoute("routines/list"), {
      view: "routines",
      mode: "list",
    });
    assert.deepEqual(parseStewardRoute("routines/calendar"), {
      view: "routines",
      mode: "calendar",
    });
    assert.deepEqual(parseStewardRoute("console"), { view: "console" });

    assert.equal(buildStewardRoute({ view: "root" }), undefined);
    assert.equal(buildStewardRoute({ view: "chats" }), "chats");
    assert.equal(
      buildStewardRoute({ view: "inbox", tab: "needs_you" }),
      "inbox",
    );
    assert.equal(
      buildStewardRoute({ view: "inbox", tab: "active" }),
      "inbox/active",
    );
    assert.equal(
      buildStewardRoute({ view: "inbox", tab: "closed" }),
      "inbox/closed",
    );
    assert.equal(
      buildStewardRoute({ view: "routines", mode: "list" }),
      "routines",
    );
    assert.equal(
      buildStewardRoute({ view: "routines", mode: "calendar" }),
      "routines/calendar",
    );
    assert.equal(buildStewardRoute({ view: "console" }), "console");
  });

  it("parses and builds canonical steward, nested chat, and channel routes", () => {
    assert.deepEqual(parseStewardRoute("steward/alpha"), {
      view: "steward",
      slug: "alpha",
      chatId: null,
      legacy: false,
    });
    assert.deepEqual(parseStewardRoute("steward/alpha/chat/c%201"), {
      view: "steward",
      slug: "alpha",
      chatId: "c 1",
      legacy: false,
    });
    assert.deepEqual(parseStewardRoute("steward/alpha/chat"), {
      view: "steward",
      slug: "alpha",
      chatId: null,
      legacy: false,
    });
    assert.deepEqual(parseStewardRoute("steward"), {
      view: "steward",
      slug: null,
      chatId: null,
      legacy: false,
    });
    assert.equal(
      buildStewardRoute({
        view: "steward",
        slug: "alpha",
        chatId: null,
        legacy: false,
      }),
      "steward/alpha",
    );
    assert.equal(
      buildStewardRoute({
        view: "steward",
        slug: "alpha",
        chatId: "c 1",
        legacy: false,
      }),
      "steward/alpha/chat/c 1",
    );
    assert.equal(
      buildStewardRoute({
        view: "steward",
        slug: null,
        chatId: null,
        legacy: false,
      }),
      undefined,
    );
    assert.deepEqual(parseStewardRoute("channel/ch_123"), {
      view: "channel",
      channelId: "ch_123",
    });
    assert.equal(
      buildStewardRoute({ view: "channel", channelId: "ch_123" }),
      "channel/ch_123",
    );
    assert.equal(
      buildStewardRoute({ view: "channel", channelId: "  " }),
      undefined,
    );
  });

  it("keeps legacy /<slug> links readable while protecting reserved segments", () => {
    assert.deepEqual(parseStewardRoute("pr-shepherd"), {
      view: "steward",
      slug: "pr-shepherd",
      chatId: null,
      legacy: true,
    });
    assert.deepEqual(parseStewardRoute("pr-shepherd/chat/c%2042"), {
      view: "steward",
      slug: "pr-shepherd",
      chatId: "c 42",
      legacy: true,
    });
    assert.deepEqual(parseStewardRoute("%E0%A4%A/chat/%ZZ"), {
      view: "steward",
      slug: "%E0%A4%A",
      chatId: "%ZZ",
      legacy: true,
    });

    assert.equal(STEWARD_RESERVED_SEGMENTS.includes("inbox"), true);
    for (const segment of ["chats", "inbox", "routines", "console", "channel"]) {
      const route = parseStewardRoute(segment);
      assert.notEqual(route.view, "steward", `${segment} must not parse as legacy steward`);
    }
    assert.deepEqual(parseStewardRoute("inbox"), {
      view: "inbox",
      tab: "needs_you",
    });
    assert.deepEqual(parseStewardRoute("channel"), { view: "chats" });
    // Canonical steward slugs may still intentionally equal a reserved word.
    assert.deepEqual(parseStewardRoute("steward/inbox"), {
      view: "steward",
      slug: "inbox",
      chatId: null,
      legacy: false,
    });
    assert.deepEqual(parseStewardRoute("inbox/unknown"), {
      view: "inbox",
      tab: "needs_you",
    });
    assert.deepEqual(parseStewardRoute("routines/unknown"), {
      view: "routines",
      mode: "list",
    });
  });

  it("round-trips canonical routes and classifies top-level vs secondary views", () => {
    const routes: StewardAppRoute[] = [
      { view: "chats" },
      { view: "inbox", tab: "active" },
      { view: "routines", mode: "calendar" },
      { view: "console" },
      {
        view: "steward",
        slug: "release warden",
        chatId: "chat 42",
        legacy: false,
      },
      { view: "channel", channelId: "ch_9" },
    ];
    for (const route of routes) {
      const subPath = buildStewardRoute(route);
      assert.ok(subPath);
      assert.deepEqual(parseStewardRoute(subPath), route);
    }
    assert.equal(isStewardTopLevelRoute({ view: "chats" }), true);
    assert.equal(isStewardTopLevelRoute({ view: "inbox", tab: "closed" }), true);
    assert.equal(isStewardTopLevelRoute({ view: "routines", mode: "list" }), true);
    assert.equal(isStewardTopLevelRoute({ view: "console" }), true);
    assert.equal(
      isStewardTopLevelRoute({
        view: "steward",
        slug: "alpha",
        chatId: null,
        legacy: false,
      }),
      false,
    );
    assert.equal(
      isStewardSecondaryRoute({ view: "channel", channelId: "ch_1" }),
      true,
    );
    assert.equal(isRootSubPath(""), true);
    assert.equal(isRootSubPath("   "), true);
    assert.equal(isRootSubPath("/"), true);
    assert.equal(isRootSubPath("chats"), false);
    assert.equal(
      stewardRoutesEqual(
        { view: "inbox", tab: "active" },
        { view: "inbox", tab: "active" },
      ),
      true,
    );
    assert.equal(
      stewardRoutesEqual(
        { view: "inbox", tab: "active" },
        { view: "inbox", tab: "closed" },
      ),
      false,
    );
  });

  it("keeps legacy parseStewardSubPath readable while buildStewardSubPath always emits canonical URLs", () => {
    assert.deepEqual(parseStewardSubPath(""), { slug: null, chatId: null });
    assert.deepEqual(parseStewardSubPath("pr-shepherd"), {
      slug: "pr-shepherd",
      chatId: null,
    });
    assert.deepEqual(parseStewardSubPath("release%20warden/chat/chat%2042"), {
      slug: "release warden",
      chatId: "chat 42",
    });
    assert.deepEqual(parseStewardSubPath("steward/alpha/chat/c1"), {
      slug: "alpha",
      chatId: "c1",
    });
    assert.deepEqual(parseStewardSubPath("steward/steward/chat/cht_1"), {
      slug: "steward",
      chatId: "cht_1",
    });
    assert.deepEqual(parseStewardSubPath("inbox/active"), {
      slug: null,
      chatId: null,
    });
    assert.equal(buildStewardSubPath({ slug: null }), undefined);
    assert.equal(
      buildStewardSubPath({ slug: "release warden" }),
      "steward/release warden",
    );
    assert.equal(
      buildStewardSubPath({ slug: "release warden", chatId: "chat 42" }),
      "steward/release warden/chat/chat 42",
    );
  });

  it("prevents reserved-route collisions for slug 'steward' home and topic chat URLs", () => {
    const homePath = buildStewardSubPath({ slug: "steward" });
    assert.equal(homePath, "steward/steward");
    assert.deepEqual(parseStewardRoute(homePath), {
      view: "steward",
      slug: "steward",
      chatId: null,
      legacy: false,
    });
    assert.deepEqual(parseStewardSubPath(homePath), {
      slug: "steward",
      chatId: null,
    });
    assert.equal(isRootSubPath(homePath), false);

    const topicPath = buildStewardSubPath({
      slug: "steward",
      chatId: "cht_topic_1",
    });
    assert.equal(topicPath, "steward/steward/chat/cht_topic_1");
    assert.deepEqual(parseStewardRoute(topicPath), {
      view: "steward",
      slug: "steward",
      chatId: "cht_topic_1",
      legacy: false,
    });
    assert.deepEqual(parseStewardSubPath(topicPath), {
      slug: "steward",
      chatId: "cht_topic_1",
    });
    assert.equal(
      buildStewardRoute({
        view: "steward",
        slug: "steward",
        chatId: null,
        legacy: false,
      }),
      "steward/steward",
    );

    for (const slug of [
      "steward",
      "inbox",
      "chats",
      "routines",
      "console",
      "channel",
      "chat",
    ]) {
      const builtHome = buildStewardSubPath({ slug });
      assert.equal(builtHome, `steward/${slug}`);
      assert.deepEqual(parseStewardRoute(builtHome), {
        view: "steward",
        slug,
        chatId: null,
        legacy: false,
      });
      const builtTopic = buildStewardSubPath({ slug, chatId: "c1" });
      assert.equal(builtTopic, `steward/${slug}/chat/c1`);
      assert.deepEqual(parseStewardRoute(builtTopic), {
        view: "steward",
        slug,
        chatId: "c1",
        legacy: false,
      });
    }
  });
});

describe("LIFO navigation source history & last visited restoration", () => {
  beforeEach(() => {
    resetNavHistoryForTests();
  });

  it("pushes only top-level sources, dedupes adjacent entries, and pops LIFO", () => {
    pushNavSource({
      view: "steward",
      slug: "alpha",
      chatId: null,
      legacy: false,
    });
    pushNavSource({ view: "channel", channelId: "ch_1" });
    assert.equal(peekNavSource(), null);

    pushNavSource({ view: "chats" });
    pushNavSource({ view: "chats" });
    assert.equal(peekNavSource()?.view, "chats");
    pushNavSource({ view: "inbox", tab: "active" });
    pushNavSource({ view: "routines", mode: "calendar" });
    pushNavSource({ view: "console" });

    assert.deepEqual(popNavSource(), { view: "console" });
    assert.deepEqual(popNavSource(), {
      view: "routines",
      mode: "calendar",
    });
    assert.deepEqual(popNavSource(), { view: "inbox", tab: "active" });
    assert.deepEqual(popNavSource(), { view: "chats" });
    assert.deepEqual(popNavSource({ view: "inbox", tab: "needs_you" }), {
      view: "inbox",
      tab: "needs_you",
    });
    assert.equal(peekNavSource(), null);
  });

  it("caps the LIFO stack depth and tracks the active route", () => {
    for (let i = 0; i < MAX_NAV_SOURCE_DEPTH + 5; i += 1) {
      const route: StewardAppRoute =
        i % 2 === 0
          ? { view: "inbox", tab: "active" }
          : { view: "routines", mode: "list" };
      pushNavSource(route);
    }
    let popped = 0;
    while (peekNavSource() !== null) {
      popNavSource();
      popped += 1;
    }
    assert.equal(popped, MAX_NAV_SOURCE_DEPTH);

    setActiveStewardRoute({ view: "inbox", tab: "closed" });
    assert.deepEqual(getActiveStewardRoute(), {
      view: "inbox",
      tab: "closed",
    });
    clearNavSources();
    assert.equal(peekNavSource(), null);
  });

  it("persists and restores only steward/channel last visited routes safely", () => {
    const storage = new MemoryStorage();
    recordLastVisitedRoute({ view: "chats" }, storage);
    assert.equal(storage.getItem(LAST_VISITED_ROUTE_STORAGE_KEY), null);
    assert.equal(readLastVisitedRoute(storage), null);

    recordLastVisitedRoute(
      {
        view: "steward",
        slug: "alpha",
        chatId: "c1",
        legacy: false,
      },
      storage,
    );
    assert.deepEqual(readLastVisitedRoute(storage), {
      view: "steward",
      slug: "alpha",
      chatId: "c1",
      legacy: false,
    });

    recordLastVisitedRoute(
      { view: "channel", channelId: "ch_42" },
      storage,
    );
    assert.deepEqual(readLastVisitedRoute(storage), {
      view: "channel",
      channelId: "ch_42",
    });

    clearLastVisitedRoute(storage);
    assert.equal(readLastVisitedRoute(storage), null);
    assert.equal(readLastVisitedRoute(null), null);

    storage.setItem(LAST_VISITED_ROUTE_STORAGE_KEY, "{not-json");
    assert.equal(readLastVisitedRoute(storage), null);
    storage.setItem(
      LAST_VISITED_ROUTE_STORAGE_KEY,
      JSON.stringify({ subPath: "inbox/active" }),
    );
    assert.equal(readLastVisitedRoute(storage), null);
    storage.setItem(
      LAST_VISITED_ROUTE_STORAGE_KEY,
      JSON.stringify({ subPath: "steward/alpha" }),
    );
    assert.deepEqual(readLastVisitedRoute(storage), {
      view: "steward",
      slug: "alpha",
      chatId: null,
      legacy: false,
    });
  });
});

function makeDecision(
  overrides: Partial<StewardItemDecision> & { id: string },
): StewardItemDecision {
  return {
    prompt: overrides.prompt ?? `Prompt ${overrides.id}`,
    resolvedValue: null,
    resolvedBy: null,
    resolvedAt: null,
    options: [],
    ...overrides,
  };
}

describe("Inbox decision answer builder", () => {
  it("never accepts free text for option-only allowFreeText:false decisions", () => {
    const decision = makeDecision({
      id: "d1",
      allowFreeText: false,
      options: [
        { id: "o1", label: "Yes", value: "yes", recommended: true },
        { id: "o2", label: "No", value: "no" },
      ],
    });
    assert.equal(decisionAllowsFreeText(decision), false);

    const ignoredTyped = buildInboxAnswerPayload([decision], {
      freeText: { d1: "typed gibberish" },
    });
    assert.deepEqual(ignoredTyped, {
      ok: true,
      answers: [{ decisionId: "d1", value: "yes" }],
    });

    const picked = buildInboxAnswerPayload([decision], {
      selected: { d1: "no" },
      freeText: { d1: "typed gibberish" },
    });
    assert.deepEqual(picked, {
      ok: true,
      answers: [{ decisionId: "d1", value: "no" }],
    });

    const optionless = makeDecision({ id: "d2", allowFreeText: false });
    assert.equal(decisionAllowsFreeText(optionless), true);
    assert.deepEqual(
      buildInboxAnswerPayload([optionless], { freeText: { d2: "typed" } }),
      { ok: true, answers: [{ decisionId: "d2", value: "typed" }] },
    );
    assert.deepEqual(buildInboxAnswerPayload([optionless], {}), {
      ok: false,
      missingDecisionId: "d2",
    });
  });

  it("accepts typed free text when allowFreeText is true or unset", () => {
    const decision = makeDecision({
      id: "d1",
      allowFreeText: true,
      options: [
        { id: "o1", label: "Ship", value: "ship", recommended: true },
        { id: "o2", label: "Hold", value: "hold" },
      ],
    });
    assert.equal(decisionAllowsFreeText(decision), true);
    assert.deepEqual(
      buildInboxAnswerPayload([decision], { freeText: { d1: "ship after QA" } }),
      {
        ok: true,
        answers: [{ decisionId: "d1", value: "ship after QA" }],
      },
    );
    assert.deepEqual(
      buildInboxAnswerPayload([decision], {
        selected: { d1: "hold" },
        freeText: { d1: "   " },
      }),
      {
        ok: true,
        answers: [{ decisionId: "d1", value: "hold" }],
      },
    );
    const undefinedFlag = makeDecision({ id: "d3", options: [] });
    assert.equal(decisionAllowsFreeText(undefinedFlag), true);
    assert.deepEqual(
      buildInboxAnswerPayload([undefinedFlag], { freeText: { d3: "custom" } }),
      { ok: true, answers: [{ decisionId: "d3", value: "custom" }] },
    );
    assert.deepEqual(buildInboxAnswerPayload([undefinedFlag], {}), {
      ok: false,
      missingDecisionId: "d3",
    });
  });

  it("resolves every question independently for multi-question items without dropping typed input", () => {
    const d1 = makeDecision({
      id: "d1",
      allowFreeText: false,
      options: [
        { id: "o1", label: "Staging", value: "staging" },
        { id: "o2", label: "Prod", value: "prod", recommended: true },
      ],
    });
    const d2 = makeDecision({
      id: "d2",
      allowFreeText: true,
      options: [{ id: "o3", label: "Standard", value: "standard" }],
    });
    const d3 = makeDecision({ id: "d3", allowFreeText: true });
    assert.deepEqual(
      buildInboxAnswerPayload([d1, d2, d3], {
        selected: { d1: "staging", d2: "standard" },
        freeText: { d1: "ignored text", d2: "canary first", d3: "after lunch" },
      }),
      {
        ok: true,
        answers: [
          { decisionId: "d1", value: "staging" },
          { decisionId: "d2", value: "canary first" },
          { decisionId: "d3", value: "after lunch" },
        ],
      },
    );
    assert.deepEqual(
      buildInboxAnswerPayload([d1, d3], {
        selected: { d1: "prod" },
      }),
      { ok: false, missingDecisionId: "d3" },
    );
  });

  it("requires a comment for decision-less items", () => {
    assert.deepEqual(buildInboxAnswerPayload([], { comment: "  " }), {
      ok: false,
      missingDecisionId: null,
    });
    assert.deepEqual(buildInboxAnswerPayload([], { comment: "  handled via email " }), {
      ok: true,
      answers: [],
      comment: "handled via email",
    });
  });
});

describe("ScheduleCalendar month grid and occurrence projection", () => {
  it("builds 42-cell Sunday-first grids with leap-year and boundary correctness", () => {
    const febLeap = buildMonthGridDays(2024, 1);
    assert.equal(febLeap.length, 42);
    assert.equal(new Set(febLeap.map((cell) => cell.dayKey)).size, 42);
    assert.equal(febLeap[0]?.dayKey, "2024-01-28");
    assert.equal(febLeap[0]?.inCurrentMonth, false);
    assert.equal(
      febLeap.filter((cell) => cell.inCurrentMonth).length,
      29,
      "leap-year February has 29 in-month cells",
    );
    assert.equal(
      febLeap.some(
        (cell) => cell.dayKey === "2024-02-29" && cell.inCurrentMonth,
      ),
      true,
    );
    assert.equal(
      febLeap.some((cell) => cell.dayKey === "2024-03-01" && !cell.inCurrentMonth),
      true,
    );

    const febNonLeap = buildMonthGridDays(2025, 1);
    assert.equal(
      febNonLeap.filter((cell) => cell.inCurrentMonth).length,
      28,
    );
    assert.equal(
      febNonLeap.some((cell) => cell.dayKey === "2025-02-29"),
      false,
    );

    const dec2026 = buildMonthGridDays(2026, 11);
    assert.equal(dec2026.length, 42);
    assert.equal(dec2026[0]?.dayKey, "2026-11-29");
    assert.equal(dec2026[41]?.dayKey, "2027-01-09");
    assert.equal(
      dec2026.filter((cell) => cell.inCurrentMonth).length,
      31,
    );
    assert.equal(
      dec2026.some((cell) => cell.dayKey === "2026-12-31" && cell.inCurrentMonth),
      true,
    );
  });

  it("projects cron, once, event-wait / PR-watch runs onto local calendar days", () => {
    const rangeStart = new Date(2026, 2, 1, 0, 0, 0, 0).getTime();
    const rangeEnd = new Date(2026, 2, 31, 23, 59, 59, 999).getTime();
    const onceMs = new Date(2026, 2, 15, 14, 30, 0, 0).getTime();
    const prCheckMs = new Date(2026, 2, 10, 8, 15, 0, 0).getTime();
    const outOfRangeMs = new Date(2026, 3, 2, 9, 0, 0, 0).getTime();

    const schedules = [
      makeSchedule({
        id: "cron-daily",
        kind: "cron",
        cronExpr: "0 9 * * *",
      }),
      makeSchedule({
        id: "once-in-range",
        kind: "once",
        runAt: onceMs,
      }),
      makeSchedule({
        id: "once-disabled",
        kind: "once",
        runAt: onceMs,
        enabled: false,
      }),
      makeSchedule({
        id: "once-outside",
        kind: "once",
        runAt: outOfRangeMs,
      }),
      makeSchedule({
        id: "watch-pr",
        kind: "watch_pr",
        nextRunAt: prCheckMs,
      }),
      makeSchedule({
        id: "malformed-cron",
        kind: "cron",
        cronExpr: "not a cron",
      }),
    ];

    const occurrences = expandScheduleOccurrencesInRange(
      schedules,
      rangeStart,
      rangeEnd,
    );

    const cronOccurrences = occurrences.filter(
      (occ) => occ.schedule.id === "cron-daily",
    );
    assert.equal(cronOccurrences.length, 31);
    assert.equal(cronOccurrences[0]?.dayKey, "2026-03-01");
    assert.equal(cronOccurrences[0]?.timeLabel, "09:00");
    assert.equal(cronOccurrences[30]?.dayKey, "2026-03-31");

    const onceOccurrences = occurrences.filter(
      (occ) => occ.schedule.id === "once-in-range",
    );
    assert.equal(onceOccurrences.length, 1);
    assert.equal(onceOccurrences[0]?.dayKey, formatLocalDayKey(onceMs));
    assert.equal(onceOccurrences[0]?.timeLabel, formatTimeHHMM(onceMs));
    assert.equal(onceOccurrences[0]?.timeLabel, "14:30");

    assert.equal(
      occurrences.some((occ) => occ.schedule.id === "once-disabled"),
      false,
    );
    assert.equal(
      occurrences.some((occ) => occ.schedule.id === "once-outside"),
      false,
    );
    assert.equal(
      occurrences.some((occ) => occ.schedule.id === "malformed-cron"),
      false,
    );

    const watchOccurrences = occurrences.filter(
      (occ) => occ.schedule.id === "watch-pr",
    );
    assert.equal(watchOccurrences.length, 1);
    assert.equal(watchOccurrences[0]?.dayKey, formatLocalDayKey(prCheckMs));

    for (let i = 1; i < occurrences.length; i += 1) {
      assert.ok(
        (occurrences[i - 1]?.timestamp ?? 0) <=
          (occurrences[i]?.timestamp ?? 0),
        "occurrences must be sorted ascending",
      );
    }
  });

  it("bounds high-frequency cron expansion per schedule", () => {
    const rangeStart = new Date(2026, 2, 1, 0, 0, 0, 0).getTime();
    const rangeEnd = new Date(2026, 2, 31, 23, 59, 59, 999).getTime();
    const occurrences = expandScheduleOccurrencesInRange(
      [
        makeSchedule({
          id: "every-minute",
          kind: "cron",
          cronExpr: "* * * * *",
        }),
      ],
      rangeStart,
      rangeEnd,
      5,
    );
    assert.equal(occurrences.length, 5);
    assert.equal(
      occurrences.every((occ) => occ.schedule.id === "every-minute"),
      true,
    );
  });
});

describe("Wave C deep-link queue, quote truncation, and dialog guards", () => {
  beforeEach(() => {
    resetPendingDeepLinksForTests();
  });

  it("keeps StewardCard inspector intents isolated from Inbox deep links", () => {
    const inboxEvents: Array<string | undefined> = [];
    const unsubscribe = subscribePendingPanelDeepLink(() => {
      inboxEvents.push(peekPendingPanelDeepLink()?.stewardId);
    });
    setPendingPanelDeepLink({
      stewardId: "stw_inbox",
      focusSection: "needs-you",
    });
    setPendingInspectorIntent({
      stewardId: "stw_card",
      stewardSlug: "alpha",
      itemUid: "item_1",
    });
    assert.deepEqual(peekPendingPanelDeepLink(), {
      stewardId: "stw_inbox",
      focusSection: "needs-you",
    });
    assert.deepEqual(peekPendingInspectorIntent(), {
      stewardId: "stw_card",
      stewardSlug: "alpha",
      itemUid: "item_1",
    });
    assert.deepEqual(
      consumePendingInspectorIntentForSteward({ id: "stw_other", slug: "beta" }),
      null,
    );
    assert.notEqual(peekPendingInspectorIntent(), null);
    assert.deepEqual(
      consumePendingInspectorIntentForSteward({ id: "stw_card", slug: "alpha" }),
      {
        stewardId: "stw_card",
        stewardSlug: "alpha",
        itemUid: "item_1",
      },
    );
    assert.equal(peekPendingInspectorIntent(), null);
    assert.equal(peekPendingPanelDeepLink()?.stewardId, "stw_inbox");
    assert.deepEqual(inboxEvents, ["stw_inbox"]);

    clearPendingPanelDeepLink();
    unsubscribe();
    assert.deepEqual(inboxEvents, ["stw_inbox", undefined]);
  });

  it("truncates forwarded quotes below the 20k RPC limit with an ellipsis", () => {
    const short = truncateForwardQuote("  hello world  ");
    assert.equal(short, "hello world");
    const long = "a".repeat(25_000);
    const truncated = truncateForwardQuote(long);
    assert.equal(truncated.length, STEWARD_MAX_FORWARD_QUOTE_CHARS);
    assert.equal(truncated.endsWith("…"), true);
    assert.equal(
      truncated.slice(0, STEWARD_MAX_FORWARD_QUOTE_CHARS - 1),
      "a".repeat(STEWARD_MAX_FORWARD_QUOTE_CHARS - 1),
    );
  });

  it("guards every new Wave C dialog/drawer with attachWindowEscapeGuard", () => {
    for (const rel of [
      "components/mobile/QuickSwitchDrawer.tsx",
      "components/views/NewRoutineDialog.tsx",
      "components/views/ForwardToChannelDialog.tsx",
    ]) {
      const source = readFileSync(path.join(PLUGIN_ROOT, rel), "utf8");
      assert.equal(
        source.includes("attachWindowEscapeGuard"),
        true,
        `${rel} must attach attachWindowEscapeGuard`,
      );
      assert.equal(
        source.includes("() => dialogContentRef.current"),
        true,
        `${rel} must resolve dialog content lazily`,
      );
    }
  });
});

describe("Wave C host surface & bundle hygiene", () => {
  it("app.tsx drops headerContent and appPanel tabs, and installs experimental_usePageTitle", () => {
    const appSource = readFileSync(path.join(PLUGIN_ROOT, "app.tsx"), "utf8");
    assert.equal(appSource.includes("experimental_tab"), false);
    assert.equal(appSource.includes("headerContent"), false);
    assert.equal(appSource.includes("StewardHeaderTitle"), false);
    assert.equal(appSource.includes("experimental_usePageTitle"), true);
    assert.equal(appSource.includes("experimental_useBadge"), true);
    assert.equal(appSource.includes("experimental_sidebar"), true);
    assert.equal(appSource.includes("Steward · "), true);

    const cardSource = readFileSync(
      path.join(PLUGIN_ROOT, "components", "chat", "StewardCard.tsx"),
      "utf8",
    );
    assert.equal(cardSource.includes("experimental_useAppPanel"), false);
    assert.equal(cardSource.includes("HOME_OPEN_TAB_REF"), false);
    assert.equal(cardSource.includes("appPanel.openTab"), false);
    assert.equal(cardSource.includes("setPendingInspectorIntent"), true);
    assert.equal(cardSource.includes("useStewardNavigate"), true);
  });

  it("keeps dist/app.js under 80 KB with zero runtime Zod across every browser chunk", (t) => {
    const appBundlePath = path.join(DIST_DIR, "app.js");
    if (!existsSync(appBundlePath)) {
      t.skip("dist/app.js not built (run `bb plugin build .` locally)");
      return;
    }
    const appStat = readFileSync(appBundlePath);
    assert.ok(
      appStat.byteLength < 80 * 1024,
      `dist/app.js must stay < 80 KB, got ${appStat.byteLength} bytes`,
    );

    const forbidden = ["Zod" + "Error", "$Zod" + "Type", "Zod" + "Object", "safeParse" + "Async"];
    const browserFiles = [appBundlePath, ...collectJsFiles(CHUNKS_DIR)];
    for (const file of browserFiles) {
      const content = readFileSync(file, "utf8");
      for (const marker of forbidden) {
        assert.equal(
          content.includes(marker),
          false,
          `${path.relative(PLUGIN_ROOT, file)} must not include runtime Zod marker ${marker}`,
        );
      }
    }
  });

  it("adds the Wave C v3 SWR hooks wired into the realtime bridge and tab-visible pause", () => {
    const dataHookSource = readFileSync(
      path.join(PLUGIN_ROOT, "hooks", "use-steward-data.ts"),
      "utf8",
    );
    assert.equal(dataHookSource.includes("key.includes(\":\")"), false);
    for (const name of [
      "useGlobalInbox",
      "useAllSchedules",
      "useConsoleOverview",
      "useChannelsList",
      "useChannelDetail",
      "experimental_useTabVisible",
      'useRealtime("channels"',
    ]) {
      assert.equal(
        dataHookSource.includes(name),
        true,
        `use-steward-data.ts must include ${name}`,
      );
    }
  });

  it("requires the mandatory viewportProps className on every Wave C Radix ScrollArea usage", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && /\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    walk(path.join(PLUGIN_ROOT, "components", "mobile"));
    walk(path.join(PLUGIN_ROOT, "components", "views"));
    walk(path.join(PLUGIN_ROOT, "components", "sidebar"));
    files.push(
      path.join(PLUGIN_ROOT, "components", "chat", "StewardWorkspacePage.tsx"),
    );
    files.push(path.join(PLUGIN_ROOT, "app.tsx"));

    for (const file of files) {
      const source = readFileSync(file, "utf8");
      let cursor = 0;
      while (true) {
        const index = source.indexOf("<ScrollArea", cursor);
        if (index < 0) break;
        let scan = index + "<ScrollArea".length;
        let quote: string | null = null;
        while (scan < source.length) {
          const ch = source[scan];
          if (quote) {
            if (ch === "\\" && scan + 1 < source.length) {
              scan += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'" || ch === "`") {
            quote = ch;
          } else if (ch === ">") {
            break;
          }
          scan += 1;
        }
        const tag = source.slice(index, scan + 1);
        assert.equal(
          tag.includes("viewportProps"),
          true,
          `${path.relative(PLUGIN_ROOT, file)} ScrollArea is missing viewportProps`,
        );
        assert.equal(
          tag.includes(
            '"[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full"',
          ),
          true,
          `${path.relative(PLUGIN_ROOT, file)} ScrollArea must use the exact mandatory viewportProps className`,
        );
        cursor = index + 1;
      }
    }
  });
});
