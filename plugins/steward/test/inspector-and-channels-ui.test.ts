import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  appendChannelMention,
  canSubmitChannelMessage,
  clampChannelMaxTurnsDraft,
  isChannelComposerSubmitKey,
  isChannelMemberSteward,
  validateChannelHandoffDraft,
} from "../lib/ui/channel.ts";
import {
  hasPortaledOverlayAbove,
  resolveTopmostActiveDialog,
} from "../lib/ui/escape-guard.ts";
import { decisionAllowsFreeText } from "../lib/ui/inbox-answer.ts";
import { observeContainerWidth } from "../hooks/use-container-width.ts";
import type { StewardItemDecision } from "../lib/domain/types.ts";
import {
  STEWARD_INSPECTOR_DOCK_MIN_PX,
  STEWARD_INSPECTOR_DOCKED_STORAGE_KEY,
  readInspectorDockedOpen,
  resolveInspectorIntent,
  resolveInspectorPresentation,
  writeInspectorDockedOpen,
} from "../lib/ui/inspector.ts";

const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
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

describe("Adaptive embedded Inspector layout and intents", () => {
  it("docks at container width >= 900px and falls back to a drawer below it", () => {
    assert.equal(STEWARD_INSPECTOR_DOCK_MIN_PX, 900);
    assert.equal(resolveInspectorPresentation(0, false), "drawer");
    assert.equal(resolveInspectorPresentation(899, false), "drawer");
    assert.equal(resolveInspectorPresentation(900, false), "docked");
    assert.equal(resolveInspectorPresentation(1280, false), "docked");
    // Compact viewport always uses the single-layer drawer even on wide landscape.
    assert.equal(resolveInspectorPresentation(1280, true), "drawer");
  });

  it("persists docked collapse state in localStorage safely", () => {
    const storage = new MemoryStorage();
    assert.equal(readInspectorDockedOpen(storage), true);
    writeInspectorDockedOpen(false, storage);
    assert.equal(
      storage.getItem(STEWARD_INSPECTOR_DOCKED_STORAGE_KEY),
      "0",
    );
    assert.equal(readInspectorDockedOpen(storage), false);
    writeInspectorDockedOpen(true, storage);
    assert.equal(readInspectorDockedOpen(storage), true);
    assert.equal(readInspectorDockedOpen(null), true);
  });

  it("maps pendingInspectorIntent kinds and legacy fields onto the four fixed tabs", () => {
    assert.equal(resolveInspectorIntent(null), null);
    assert.equal(resolveInspectorIntent({}), null);

    assert.deepEqual(resolveInspectorIntent({ intent: "open-item", itemUid: "itm_1" }), {
      tab: "items",
      itemUid: "itm_1",
      kind: "open-item",
    });
    assert.deepEqual(resolveInspectorIntent({ itemUid: "itm_legacy" }), {
      tab: "items",
      itemUid: "itm_legacy",
      kind: "open-item",
    });
    assert.deepEqual(resolveInspectorIntent({ intent: "open-memory" }), {
      tab: "memory",
      itemUid: null,
      kind: "open-memory",
    });
    assert.deepEqual(resolveInspectorIntent({ openSettings: "soul-memory" }), {
      tab: "memory",
      itemUid: null,
      kind: "open-memory",
    });
    assert.deepEqual(resolveInspectorIntent({ intent: "open-settings" }), {
      tab: "config",
      itemUid: null,
      kind: "open-settings",
    });
    assert.deepEqual(resolveInspectorIntent({ openSettings: "runtime" }), {
      tab: "config",
      itemUid: null,
      kind: "open-settings",
    });
    assert.deepEqual(resolveInspectorIntent({ intent: "open-threads" }), {
      tab: "threads",
      itemUid: null,
      kind: "open-threads",
    });
  });
});

interface FakeOverlayOptions {
  readonly width?: number;
  readonly height?: number;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly order?: number;
  readonly textContent?: string;
  readonly contains?: (node: unknown) => boolean;
}

function makeFakeOverlay(options: FakeOverlayOptions = {}) {
  const attrs = options.attrs ?? {};
  const el = {
    width: options.width ?? 300,
    height: options.height ?? 200,
    order: options.order ?? 0,
    textContent: options.textContent ?? "Dialog content",
    hasAttribute: (name: string) => Object.hasOwn(attrs, name),
    getAttribute: (name: string) => attrs[name] ?? null,
    closest: (selector: string) => {
      if (!selector.includes("inert") && !selector.includes("closed")) return null;
      if (
        Object.hasOwn(attrs, "inert") ||
        Object.hasOwn(attrs, "hidden") ||
        attrs["aria-hidden"] === "true" ||
        attrs["data-state"] === "closed"
      ) {
        return el;
      }
      return null;
    },
    getBoundingClientRect: () => ({
      width: el.width,
      height: el.height,
    }),
    contains: options.contains ?? (() => false),
    compareDocumentPosition: (candidate: { readonly order?: number }) => {
      const otherOrder = candidate.order ?? 0;
      if (otherOrder > el.order) return 4; // DOCUMENT_POSITION_FOLLOWING
      if (otherOrder < el.order) return 2; // DOCUMENT_POSITION_PRECEDING
      return 0;
    },
  };
  return el;
}

function makeFakeDoc(popups: unknown[], dialogs: unknown[]): Document {
  return {
    querySelectorAll: (selector: string) => {
      if (selector === '[role="dialog"]') return dialogs;
      if (selector === '[role="dialog"], [role="alertdialog"]') return dialogs;
      if (selector.startsWith("[data-bb-portaled-overlay]")) return popups;
      return [];
    },
  } as unknown as Document;
}

describe("Portaled overlay stacking guard", () => {
  it("ignores closed, inert, aria-hidden, and zero-rect persistent drawer shells", () => {
    for (const [label, overlay] of [
      ["inert", makeFakeOverlay({ order: 2, attrs: { inert: "" } })],
      [
        "aria-hidden",
        makeFakeOverlay({ order: 2, attrs: { "aria-hidden": "true" } }),
      ],
      [
        "data-state=closed",
        makeFakeOverlay({ order: 2, attrs: { "data-state": "closed" } }),
      ],
      ["zero-rect", makeFakeOverlay({ order: 2, width: 0, height: 0 })],
    ] as const) {
      const container = makeFakeOverlay({ order: 1 });
      const doc = makeFakeDoc([overlay], []);
      assert.equal(
        hasPortaledOverlayAbove(
          container as unknown as Element,
          doc,
        ),
        false,
        `${label} persistent drawer must not count as an overlay above`,
      );
    }
  });

  it("respects DOM stacking order and ignores ancestor drawers", () => {
    const container = makeFakeOverlay({ order: 5 });
    const after = makeFakeOverlay({ order: 6 });
    const before = makeFakeOverlay({ order: 4 });
    const ancestor = makeFakeOverlay({
      order: 7,
      contains: (node) => node === container,
    });
    const docWithAfter = makeFakeDoc([after], []);
    assert.equal(
      hasPortaledOverlayAbove(container as unknown as Element, docWithAfter),
      true,
    );
    assert.equal(
      hasPortaledOverlayAbove(
        container as unknown as Element,
        makeFakeDoc([before], []),
      ),
      false,
    );
    assert.equal(
      hasPortaledOverlayAbove(
        container as unknown as Element,
        makeFakeDoc([ancestor], []),
      ),
      false,
    );
  });

  it("resolves the topmost active dialog while skipping closed persistent shells", () => {
    const closed = makeFakeOverlay({
      order: 1,
      attrs: { inert: "", "aria-hidden": "true", "data-state": "closed" },
    });
    const openFirst = makeFakeOverlay({
      order: 2,
      textContent: "First",
    });
    const openTop = makeFakeOverlay({
      order: 3,
      textContent: "Top",
    });
    const doc = makeFakeDoc([], [closed, openFirst, openTop]);
    assert.equal(resolveTopmostActiveDialog(doc), openTop);
  });
});

describe("useContainerWidth callback-ref contract", () => {
  it("observes a late-attached element and cleans up ResizeObserver subscriptions", () => {
    let width = 1024;
    const observerCallbacks: Array<() => void> = [];
    let disconnected = 0;
    class FakeResizeObserver {
      constructor(callback: () => void) {
        observerCallbacks.push(callback);
      }
      observe() {}
      disconnect() {
        disconnected += 1;
      }
      unobserve() {}
    }
    const element = {
      getBoundingClientRect: () => ({ width, height: 640 }),
    } as unknown as HTMLElement;
    const updates: number[] = [];
    const dispose = observeContainerWidth(
      element,
      (next) => updates.push(next),
      {
        resizeObserver: FakeResizeObserver as unknown as typeof ResizeObserver,
        windowRef: null,
      },
    );
    assert.deepEqual(updates, [1024]);
    width = 880;
    observerCallbacks[0]?.();
    assert.deepEqual(updates, [1024, 880]);
    dispose();
    assert.equal(disconnected, 1);
    width = 1200;
    observerCallbacks[0]?.();
    assert.deepEqual(updates, [1024, 880]);

    const source = readFileSync(
      path.join(PLUGIN_ROOT, "hooks/use-container-width.ts"),
      "utf8",
    );
    assert.equal(source.includes("useState<HTMLElement | null>(null)"), true);
    assert.equal(source.includes("useCallback"), true);
    assert.equal(source.includes("return [callbackRef, width]"), true);
    assert.equal(source.includes("const element = ref.current"), false);
  });

  it("shares one measured presentation from chat/channel containers into panes", () => {
    const chat = readFileSync(
      path.join(PLUGIN_ROOT, "components/chat/StewardChatView.tsx"),
      "utf8",
    );
    const inspector = readFileSync(
      path.join(PLUGIN_ROOT, "components/inspector/StewardInspectorPane.tsx"),
      "utf8",
    );
    const channel = readFileSync(
      path.join(PLUGIN_ROOT, "components/channels/ChannelView.tsx"),
      "utf8",
    );
    const drawer = readFileSync(
      path.join(PLUGIN_ROOT, "components/channels/ChannelSettingsDrawer.tsx"),
      "utf8",
    );
    assert.equal(chat.includes("useContainerWidth()"), true);
    assert.equal(chat.includes("presentation={presentation}"), true);
    assert.equal(inspector.includes("useContainerWidth"), false);
    assert.equal(inspector.includes("presentation: StewardInspectorPresentation"), true);
    assert.equal(channel.includes("useContainerWidth()"), true);
    assert.equal(channel.includes("presentation={presentation}"), true);
    assert.equal(drawer.includes("useContainerWidth"), false);
    assert.equal(drawer.includes("readonly presentation:"), true);
  });
});

describe("Decision free-text contract", () => {
  function makeDecision(
    overrides: Partial<StewardItemDecision> & { id: string },
  ): StewardItemDecision {
    return {
      prompt: overrides.prompt ?? overrides.id,
      resolvedValue: null,
      resolvedBy: null,
      resolvedAt: null,
      options: [],
      ...overrides,
    };
  }

  it("matches server semantics for undefined/false/true allowFreeText", () => {
    const options = [
      { id: "o1", label: "Ship", value: "ship" },
      { id: "o2", label: "Hold", value: "hold" },
    ];
    assert.equal(
      decisionAllowsFreeText(makeDecision({ id: "d1", options })),
      false,
    );
    assert.equal(
      decisionAllowsFreeText(
        makeDecision({ id: "d2", allowFreeText: false, options }),
      ),
      false,
    );
    assert.equal(
      decisionAllowsFreeText(
        makeDecision({ id: "d3", allowFreeText: true, options }),
      ),
      true,
    );
    assert.equal(
      decisionAllowsFreeText(makeDecision({ id: "d4", options: [] })),
      true,
    );
    assert.equal(
      decisionAllowsFreeText(
        makeDecision({ id: "d5", allowFreeText: true, options: [] }),
      ),
      true,
    );
  });
});

describe("Channel composer, mentions, and handoff validation", () => {
  it("inserts @slug mentions without duplicating existing tokens", () => {
    assert.equal(appendChannelMention("", "alpha"), "@alpha ");
    assert.equal(appendChannelMention("review this", "alpha"), "review this @alpha ");
    assert.equal(appendChannelMention("review this @alpha", "alpha"), "review this @alpha");
    assert.equal(appendChannelMention("hello @alpha ", "alpha"), "hello @alpha ");
    assert.equal(appendChannelMention("hi", "@beta"), "hi @beta ");
    assert.equal(appendChannelMention("hi", "   "), "hi");
  });

  it("gates channel composer submits on IME, Shift+Enter, empty text, paused, and sending", () => {
    assert.equal(
      isChannelComposerSubmitKey({ key: "Enter", shiftKey: false }),
      true,
    );
    assert.equal(
      isChannelComposerSubmitKey({ key: "Enter", shiftKey: true }),
      false,
    );
    assert.equal(
      isChannelComposerSubmitKey({ key: "Enter", isComposing: true }),
      false,
    );
    assert.equal(
      isChannelComposerSubmitKey({ key: "Enter", keyCode: 229 }),
      false,
    );
    assert.equal(isChannelComposerSubmitKey({ key: "a" }), false);

    assert.equal(canSubmitChannelMessage({ text: "hello" }), true);
    assert.equal(canSubmitChannelMessage({ text: "   " }), false);
    assert.equal(canSubmitChannelMessage({ text: "hello", sending: true }), false);
    assert.equal(canSubmitChannelMessage({ text: "hello", paused: true }), false);
    assert.equal(
      canSubmitChannelMessage({ text: "x".repeat(20_001) }),
      false,
    );
  });

  it("clamps maxTurns drafts to 2..12 on blur/submit", () => {
    assert.equal(clampChannelMaxTurnsDraft(""), 4);
    assert.equal(clampChannelMaxTurnsDraft("1"), 2);
    assert.equal(clampChannelMaxTurnsDraft("2"), 2);
    assert.equal(clampChannelMaxTurnsDraft("7"), 7);
    assert.equal(clampChannelMaxTurnsDraft("99"), 12);
    assert.equal(clampChannelMaxTurnsDraft("abc", 6), 6);
  });

  it("strictly validates channel handoff assignees against current members", () => {
    const members = [{ stewardId: "stw_a" }, { stewardId: "stw_b" }];
    assert.equal(isChannelMemberSteward(members, "stw_a"), true);
    assert.equal(isChannelMemberSteward(members, "stw_outside"), false);
    assert.equal(isChannelMemberSteward(members, null), false);

    assert.deepEqual(
      validateChannelHandoffDraft(members, {
        title: "  Follow up PR  ",
        description: "  Check CI logs  ",
        stewardId: "stw_b",
        messageId: "msg_1",
      }),
      {
        ok: true,
        title: "Follow up PR",
        description: "Check CI logs",
        stewardId: "stw_b",
        messageId: "msg_1",
      },
    );

    const defaultResolved = validateChannelHandoffDraft(
      members,
      { title: "Default assignee" },
      { defaultStewardId: "stw_b" },
    );
    assert.equal(defaultResolved.ok, true);
    if (defaultResolved.ok) {
      assert.equal(defaultResolved.stewardId, "stw_b");
      assert.equal(defaultResolved.messageId, null);
    }

    const outsider = validateChannelHandoffDraft(members, {
      title: "Bad assignee",
      stewardId: "stw_outside",
      messageId: "msg_2",
    });
    assert.equal(outsider.ok, false);
    if (!outsider.ok) assert.equal(outsider.code, "invalid_member");

    const emptyTitle = validateChannelHandoffDraft(members, {
      title: "   ",
      stewardId: "stw_a",
    });
    assert.equal(emptyTitle.ok, false);
    if (!emptyTitle.ok) assert.equal(emptyTitle.code, "title_required");

    const noMembers = validateChannelHandoffDraft([], {
      title: "Anyone",
      stewardId: "stw_a",
    });
    assert.equal(noMembers.ok, false);
    if (!noMembers.ok) assert.equal(noMembers.code, "no_members");
  });
});

describe("Wave D dead-code removal and UI guardrails", () => {
  it("removes obsolete v1 right-panel wrappers and all legacy tab refs", () => {
    for (const rel of [
      "components/chat/StewardHeader.tsx",
      "components/panel/StewardActivityPanel.tsx",
      "components/panel/StewardChatsPanel.tsx",
      "components/panel/StewardPanelHeader.tsx",
      "components/views/ChannelBridgeView.tsx",
    ]) {
      assert.equal(
        existsSync(path.join(PLUGIN_ROOT, rel)),
        false,
        `${rel} must be deleted`,
      );
    }

    const files: string[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(path.join(PLUGIN_ROOT, "components"));
    walk(path.join(PLUGIN_ROOT, "lib"));
    files.push(path.join(PLUGIN_ROOT, "app.tsx"));

    for (const file of files) {
      const rel = path.relative(PLUGIN_ROOT, file);
      const content = readFileSync(file, "utf8");
      for (const forbidden of [
        "HOME_OPEN_TAB_REF",
        "CHATS_OPEN_TAB_REF",
        "appPanel.openTab",
      ]) {
        assert.equal(
          content.includes(forbidden),
          false,
          `${rel} must not reference removed v1 API "${forbidden}"`,
        );
      }
    }
  });

  it("wires the embedded inspector and channel drawers with lazy Escape guards and adaptive measurement", () => {
    for (const rel of [
      "components/inspector/StewardInspectorPane.tsx",
      "components/channels/ChannelView.tsx",
      "components/channels/ChannelSettingsDrawer.tsx",
      "components/sidebar/StewardSidebarRow.tsx",
      "components/sidebar/StewardChannelRow.tsx",
      "components/views/RoutinesView.tsx",
    ]) {
      const source = readFileSync(path.join(PLUGIN_ROOT, rel), "utf8");
      assert.equal(
        source.includes("attachWindowEscapeGuard"),
        true,
        `${rel} must wire attachWindowEscapeGuard`,
      );
      assert.equal(
        source.includes("() => drawerRef.current") ||
          source.includes("() => handoffDialogRef.current") ||
          source.includes("resolveTopmostActiveDialog"),
        true,
        `${rel} must resolve escape guard containers lazily`,
      );
    }
    for (const rel of [
      "components/inspector/StewardConfigTab.tsx",
      "components/inspector/StewardThreadsTab.tsx",
      "components/inspector/StewardItemsTab.tsx",
      "components/channels/ChannelView.tsx",
      "components/channels/ChannelSettingsDrawer.tsx",
      "components/chat/StewardChatView.tsx",
    ]) {
      const source = readFileSync(path.join(PLUGIN_ROOT, rel), "utf8");
      assert.equal(
        source.includes("scheduleDeferredOverlayOpen"),
        true,
        `${rel} must defer modal opening over Vaul drawers/menus`,
      );
    }

    const chatSource = readFileSync(
      path.join(PLUGIN_ROOT, "components/chat/StewardChatView.tsx"),
      "utf8",
    );
    assert.equal(chatSource.includes("useContainerWidth"), true);
    assert.equal(chatSource.includes("StewardInspectorPane"), true);
    assert.equal(chatSource.includes("cancelDeferredOverlayOpen"), true);
    assert.equal(chatSource.includes("lastHandledAvatarNonceRef"), false);
  });

  it("keys channel/steward views by identity and wires Inbox open-item deep links", () => {
    const workspace = readFileSync(
      path.join(PLUGIN_ROOT, "components/chat/StewardWorkspacePage.tsx"),
      "utf8",
    );
    assert.equal(workspace.includes("key={route.channelId}"), true);
    assert.equal(workspace.includes("key={activeStewardKey}"), true);

    const chatView = readFileSync(
      path.join(PLUGIN_ROOT, "components/chat/StewardChatView.tsx"),
      "utf8",
    );
    assert.equal(chatView.includes("<StewardChatTabStrip"), true);
    assert.equal(
      chatView.includes('key={[steward.id, activeChat.id].join(":")}'),
      true,
    );

    const configTab = readFileSync(
      path.join(PLUGIN_ROOT, "components/inspector/StewardConfigTab.tsx"),
      "utf8",
    );
    assert.equal(configTab.includes("lastHandledAvatarNonceRef"), true);
    assert.equal(
      configTab.includes(
        "avatarStudioNonce <= lastHandledAvatarNonceRef.current",
      ),
      true,
    );
    assert.equal(
      configTab.includes("}, [avatarStudioNonce, onAvatarStudioNonceHandled]);"),
      true,
    );
    assert.equal(configTab.includes("followUpMode"), true);
    assert.equal(configTab.includes("lastSyncedProfileRef"), true);
    assert.equal(chatView.includes("onAvatarStudioNonceHandled"), true);

    const channelSettings = readFileSync(
      path.join(PLUGIN_ROOT, "components/channels/ChannelSettingsDrawer.tsx"),
      "utf8",
    );
    assert.equal(channelSettings.includes("lastSyncedRef"), true);
    assert.equal(channelSettings.includes("draftsRef"), true);

    const inbox = readFileSync(
      path.join(PLUGIN_ROOT, "components/views/InboxView.tsx"),
      "utf8",
    );
    const handlerStart = inbox.indexOf("const handleGoToChat");
    assert.ok(handlerStart >= 0);
    const handlerEnd = inbox.indexOf("};", handlerStart);
    const handler = inbox.slice(handlerStart, handlerEnd);
    const setIntentIndex = handler.indexOf("setPendingInspectorIntent");
    const navigateIndex = handler.indexOf("navigate.toSteward(item.stewardSlug");
    assert.ok(setIntentIndex >= 0, "handleGoToChat must queue inspector intent");
    assert.ok(navigateIndex > setIntentIndex, "intent must be queued before navigation");
    assert.equal(handler.includes('intent: "open-item"'), true);
    assert.equal(handler.includes("itemUid: item.uid"), true);
    assert.ok(
      (inbox.match(/inbox\.viewItem/g) ?? []).length >= 2,
      "needs-you and compact rows must expose View details actions",
    );
  });
});
