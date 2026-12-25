import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StewardItemDecision, StewardItemRecord } from "../lib/domain/types.ts";
import {
  interceptPanelEscape,
  parseItemStepChord,
  shouldRedirectTypingToComment,
} from "../lib/ui/escape-guard.ts";
import {
  advanceHoverAnswer,
  createInitialHoverAnswerState,
  inspectHoverAnswerability,
  sortRecommendedOptions,
} from "../lib/ui/hover-answer.ts";
import { buildVisibleItemBuckets } from "../lib/ui/item-filters.ts";
import {
  isValidScheduleOffer,
  parseScheduleOfferFromObject,
  resolveStewardFileLinkTarget,
  validateScheduleDraft,
} from "../lib/ui/file-and-schedule.ts";
import {
  clearPendingPanelDeepLink,
  consumePendingPanelDeepLinkForSteward,
  createItemTarget,
  createNeedsYouTarget,
  createSettingsTarget,
  isStewardHomeTabTarget,
  peekPendingPanelDeepLink,
  setPendingPanelDeepLink,
} from "../lib/ui/panel-tabs.ts";
import {
  buildStewardSubPath,
  parseStewardSubPath,
} from "../lib/ui/route.ts";
import { buildCandidateProviderOrder } from "../lib/ui/provider-order.ts";

function makeDecision(overrides: Partial<StewardItemDecision> & { id: string; prompt: string }): StewardItemDecision {
  return {
    resolvedValue: null,
    resolvedBy: null,
    resolvedAt: null,
    options: [],
    ...overrides,
  };
}

function makeItem(overrides: Partial<StewardItemRecord> & { uid: string; title: string }): StewardItemRecord {
  const now = Date.now();
  return {
    stewardId: "stw_test",
    description: "",
    state: "planned",
    statusNote: "",
    waitReason: null,
    waitTarget: null,
    decisions: [],
    pendingInteractionId: null,
    assigneeKind: "steward",
    assigneeStewardId: "stw_test",
    snoozedUntil: null,
    originChatId: null,
    links: [],
    askedBy: null,
    version: 1,
    seenEventId: null,
    latestEventId: null,
    hasUnseen: false,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Steward UI route parsing and building", () => {
  it("decodes percent-encoded slugs and chat IDs and omits encoding on build", () => {
    assert.deepEqual(parseStewardSubPath(""), { slug: null, chatId: null });
    assert.deepEqual(parseStewardSubPath("pr-shepherd"), { slug: "pr-shepherd", chatId: null });
    assert.deepEqual(parseStewardSubPath("release%20warden/chat/chat%2042"), {
      slug: "release warden",
      chatId: "chat 42",
    });
    assert.deepEqual(parseStewardSubPath("/chief%2Dof%2Dstaff/chat/c_123/"), {
      slug: "chief-of-staff",
      chatId: "c_123",
    });
    assert.equal(buildStewardSubPath({ slug: null }), undefined);
    assert.equal(buildStewardSubPath({ slug: "release warden" }), "steward/release warden");
    assert.equal(
      buildStewardSubPath({ slug: "release warden", chatId: "chat 42" }),
      "steward/release warden/chat/chat 42",
    );
  });

  it("validates malformed percent sequences without throwing", () => {
    assert.deepEqual(parseStewardSubPath("%E0%A4%A/chat/%ZZ"), {
      slug: "%E0%A4%A",
      chatId: "%ZZ",
    });
  });
});

describe("Steward fixed-tab target validator", () => {
  it("accepts valid targets and rejects malformed payloads", () => {
    assert.equal(isStewardHomeTabTarget(createNeedsYouTarget()), true);
    assert.equal(isStewardHomeTabTarget(createItemTarget("item_123")), true);
    assert.equal(isStewardHomeTabTarget(createSettingsTarget("soul-memory")), true);
    assert.equal(isStewardHomeTabTarget(null), false);
    assert.equal(isStewardHomeTabTarget({ focusSection: "invalid" }), false);
    assert.equal(isStewardHomeTabTarget({ itemUid: "" }), false);
    assert.equal(isStewardHomeTabTarget({ openSettings: "unknown" }), false);
  });
});

describe("Steward hover-to-answer state machine", () => {
  it("promotes recommended options while preserving relative order", () => {
    const sorted = sortRecommendedOptions([
      { id: "a", label: "Later", value: "later" },
      { id: "b", label: "Ship now", value: "ship", recommended: true },
      { id: "c", label: "Close", value: "close" },
      { id: "d", label: "Stage first", value: "stage", recommended: true },
    ]);
    assert.deepEqual(
      sorted.map((opt) => opt.id),
      ["b", "d", "a", "c"],
    );
  });

  it("steps across 1..N decisions and submits on the final choice", () => {
    const decisions = [
      makeDecision({
        id: "d1",
        prompt: "Merge strategy?",
        options: [
          { id: "o1", label: "Squash", value: "squash", recommended: true },
          { id: "o2", label: "Rebase", value: "rebase" },
        ],
      }),
      makeDecision({
        id: "d2",
        prompt: "Deploy target?",
        options: [
          { id: "o3", label: "Staging", value: "staging" },
          { id: "o4", label: "Production", value: "prod" },
        ],
      }),
    ];
    assert.deepEqual(inspectHoverAnswerability(decisions), {
      interactive: true,
      activeIndex: 0,
    });
    const initial = createInitialHoverAnswerState(decisions);
    const step1 = advanceHoverAnswer(decisions, initial, "d1", "squash");
    assert.equal(step1.kind, "next");
    if (step1.kind !== "next") return;
    assert.equal(step1.state.stepIndex, 1);

    const step2 = advanceHoverAnswer(decisions, step1.state, "d2", "staging");
    assert.deepEqual(step2, {
      kind: "submit",
      answers: [
        { decisionId: "d1", value: "squash" },
        { decisionId: "d2", value: "staging" },
      ],
    });
  });

  it("falls back to opening the detail pane for empty, free-text, or partial decisions", () => {
    assert.deepEqual(inspectHoverAnswerability([]), {
      interactive: false,
      reason: "no_decisions",
    });
    assert.deepEqual(
      inspectHoverAnswerability([
        makeDecision({ id: "d1", prompt: "Explain?", options: [] }),
      ]),
      { interactive: false, reason: "requires_free_text" },
    );
    assert.deepEqual(
      inspectHoverAnswerability([
        makeDecision({
          id: "d1",
          prompt: "Step 1",
          resolvedValue: "yes",
          options: [{ id: "o1", label: "Yes", value: "yes" }],
        }),
        makeDecision({
          id: "d2",
          prompt: "Step 2",
          options: [{ id: "o2", label: "No", value: "no" }],
        }),
      ]),
      { interactive: false, reason: "partially_answered" },
    );
  });
});

describe("Steward panel Escape and keyboard guards", () => {
  it("intercepts Escape and stops propagation to protect against Back to app", () => {
    let prevented = false;
    let stopped = false;
    let backed = false;
    const handled = interceptPanelEscape(
      {
        key: "Escape",
        preventDefault: () => { prevented = true; },
        stopPropagation: () => { stopped = true; },
      },
      () => { backed = true; },
    );
    assert.equal(handled, true);
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(backed, true);

    const ignoredComposing = interceptPanelEscape(
      {
        key: "Escape",
        isComposing: true,
        preventDefault: () => assert.fail("should not prevent during IME"),
        stopPropagation: () => assert.fail("should not stop during IME"),
      },
      () => assert.fail("should not navigate back during IME"),
    );
    assert.equal(ignoredComposing, false);
  });

  it("parses item step chords and printable comment redirection safely", () => {
    const noop = () => {};
    assert.equal(
      parseItemStepChord({ key: "ArrowUp", altKey: true, metaKey: true, preventDefault: noop, stopPropagation: noop }),
      -1,
    );
    assert.equal(
      parseItemStepChord({ key: "ArrowDown", altKey: true, ctrlKey: true, preventDefault: noop, stopPropagation: noop }),
      1,
    );
    assert.equal(
      parseItemStepChord({ key: "ArrowDown", altKey: false, metaKey: true, preventDefault: noop, stopPropagation: noop }),
      null,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        { key: "a", preventDefault: noop, stopPropagation: noop },
        { tagName: "DIV" },
      ),
      true,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        { key: "a", preventDefault: noop, stopPropagation: noop },
        { tagName: "TEXTAREA" },
      ),
      false,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        { key: " ", preventDefault: noop, stopPropagation: noop },
        { tagName: "DIV" },
      ),
      false,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        { key: "a", keyCode: 229, preventDefault: noop, stopPropagation: noop },
        { tagName: "DIV" },
      ),
      false,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        {
          key: "a",
          currentTarget: { contains: () => false },
          preventDefault: noop,
          stopPropagation: noop,
        },
        { tagName: "DIV" },
      ),
      false,
    );
    assert.equal(
      shouldRedirectTypingToComment(
        { key: "a", preventDefault: noop, stopPropagation: noop },
        { tagName: "DIV", closest: (sel) => (sel.includes("button") ? {} : null) },
      ),
      false,
    );
  });

  it("ignores Escape from IME 229 or portaled overlays outside currentTarget", () => {
    const ignoredIme229 = interceptPanelEscape(
      {
        key: "Escape",
        keyCode: 229,
        preventDefault: () => assert.fail("should ignore keyCode 229"),
        stopPropagation: () => assert.fail("should ignore keyCode 229"),
      },
      () => assert.fail("should not navigate back on keyCode 229"),
    );
    assert.equal(ignoredIme229, false);

    const ignoredOutside = interceptPanelEscape(
      {
        key: "Escape",
        target: { tagName: "DIV" },
        currentTarget: { contains: () => false },
        preventDefault: () => assert.fail("should ignore portaled event"),
        stopPropagation: () => assert.fail("should ignore portaled event"),
      },
      () => assert.fail("should not close pane on portaled overlay Escape"),
    );
    assert.equal(ignoredOutside, false);

    const ignoredDialog = interceptPanelEscape(
      {
        key: "Escape",
        target: {
          tagName: "DIV",
          closest: (sel) => (sel.includes('[role="dialog"]') ? {} : null),
        },
        currentTarget: { contains: () => true },
        preventDefault: () => assert.fail("should ignore dialog Escape"),
        stopPropagation: () => assert.fail("should ignore dialog Escape"),
      },
      () => assert.fail("should not close pane when dialog handles Escape"),
    );
    assert.equal(ignoredDialog, false);
  });
});

describe("Steward pending deep-link queue", () => {
  it("keeps deep links queued until the matching steward mounts", () => {
    clearPendingPanelDeepLink();
    setPendingPanelDeepLink({
      stewardId: "stw_b",
      stewardSlug: "beta",
      itemUid: "item_99",
    });
    assert.equal(
      consumePendingPanelDeepLinkForSteward({ id: "stw_a", slug: "alpha" }),
      null,
    );
    assert.ok(peekPendingPanelDeepLink() !== null);
    assert.deepEqual(
      consumePendingPanelDeepLinkForSteward({ id: "stw_b", slug: "beta" }),
      {
        stewardId: "stw_b",
        stewardSlug: "beta",
        itemUid: "item_99",
      },
    );
    assert.equal(peekPendingPanelDeepLink(), null);
  });
});

describe("Steward file links and schedule validation", () => {
  it("resolves relative files to workspace targets even when hostId is null", () => {
    assert.deepEqual(
      resolveStewardFileLinkTarget({
        path: "./memory/journal/2026-12.md",
        stewardHostId: null,
        homeEnvironmentId: "env_checkout",
      }),
      {
        kind: "workspace",
        environmentId: "env_checkout",
        path: "memory/journal/2026-12.md",
      },
    );
    assert.equal(
      resolveStewardFileLinkTarget({
        path: "../secret.md",
        stewardHostId: null,
        homeEnvironmentId: "env_checkout",
      }),
      null,
    );
    assert.deepEqual(
      resolveStewardFileLinkTarget({
        path: "/work/acme-app/README.md",
        stewardHostId: null,
        homeEnvironmentId: "env_checkout",
        fallbackHostId: "host_primary",
      }),
      {
        kind: "host",
        hostId: "host_primary",
        path: "/work/acme-app/README.md",
      },
    );
  });

  it("parses and validates all four schedule kinds strictly", () => {
    assert.equal(
      isValidScheduleOffer(parseScheduleOfferFromObject({ scheduleKind: "cron", cron: "0 9 * * *" })),
      true,
    );
    assert.equal(
      isValidScheduleOffer(parseScheduleOfferFromObject({ scheduleKind: "watch_pr", prUrl: "ftp://bad" })),
      false,
    );
    assert.equal(
      isValidScheduleOffer(parseScheduleOfferFromObject({ scheduleKind: "watch_pr", prUrl: "https://github.com/example-org/acme-app/pull/1" })),
      true,
    );
    assert.equal(
      isValidScheduleOffer(parseScheduleOfferFromObject({ scheduleKind: "once", runAt: "not-a-date" })),
      false,
    );
    assert.equal(
      validateScheduleDraft({
        kind: "once",
        name: "Reminder",
        cronExpr: "",
        runAtInput: "invalid",
        prUrl: "",
        eventKey: "",
      }).ok,
      false,
    );
    assert.equal(
      validateScheduleDraft({
        kind: "watch_pr",
        name: "Watch PR",
        cronExpr: "",
        runAtInput: "",
        prUrl: "https://github.com/example-org/acme-app/pull/42",
        eventKey: "",
      }).ok,
      true,
    );
    assert.equal(
      validateScheduleDraft({
        kind: "event_wait",
        name: "Wait CI",
        cronExpr: "",
        runAtInput: "",
        prUrl: "",
        eventKey: "ci.green",
      }).ok,
      true,
    );
  });
});

describe("Steward item filtering and grouping", () => {
  it("always keeps needs_you leading regardless of the active filter", () => {
    const now = Date.now();
    const items = [
      makeItem({ uid: "i_ask", title: "Approve deploy", state: "needs_you", updatedAt: now }),
      makeItem({ uid: "i_work", title: "Fix CI", state: "working", updatedAt: now - 100 }),
      makeItem({ uid: "i_done", title: "Shipped PR", state: "done", updatedAt: now - 200 }),
    ];
    const closedView = buildVisibleItemBuckets(items, {
      filter: "closed",
      query: "",
      nowMs: now,
    });
    assert.deepEqual(
      closedView.orderedItems.map((i) => i.uid),
      ["i_ask", "i_done"],
    );
    assert.deepEqual(
      closedView.needsYouItems.map((i) => i.uid),
      ["i_ask"],
    );
  });
});

describe("Steward candidate provider fallback ordering", () => {
  it("prioritizes known providers and preserves all remaining available providers as fallback", () => {
    const order = buildCandidateProviderOrder([
      { id: "bb-harness", available: true },
      { id: "pi", available: true },
      { id: "claude-code", available: false },
      { id: "acp-hermes-agent", available: true },
      { id: "codex", available: true },
      { id: "custom-local", available: true },
    ]);
    assert.deepEqual(order, [
      "codex",
      "pi",
      "acp-hermes-agent",
      "bb-harness",
      "custom-local",
    ]);
  });
});
