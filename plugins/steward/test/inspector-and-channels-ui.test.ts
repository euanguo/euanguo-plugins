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
          source.includes("() => containerRef.current"),
        true,
        `${rel} must resolve escape guard containers lazily`,
      );
    }

    const chatSource = readFileSync(
      path.join(PLUGIN_ROOT, "components/chat/StewardChatView.tsx"),
      "utf8",
    );
    assert.equal(chatSource.includes("useContainerWidth"), true);
    assert.equal(chatSource.includes("StewardInspectorPane"), true);
    const inspectorSource = readFileSync(
      path.join(PLUGIN_ROOT, "components/inspector/StewardInspectorPane.tsx"),
      "utf8",
    );
    assert.equal(inspectorSource.includes("useContainerWidth"), true);
    assert.equal(inspectorSource.includes("resolveInspectorPresentation"), true);
  });
});
