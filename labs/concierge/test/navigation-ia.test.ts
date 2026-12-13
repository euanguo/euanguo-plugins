import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  LAST_DESKTOP_TARGET_KEY,
  MAX_NAV_ORIGIN_DEPTH,
  peekNavOrigin,
  popNavOrigin,
  pushNavOrigin,
  readLastDesktopTarget,
  recordLastDesktopTarget,
  resetNavHistoryForTests,
} from "../lib/ui/nav-history.ts";
import {
  formatConciergeSubPath,
  isRootSubPath,
  isTopLevelRoute,
  parseConciergeSubPath,
  routesEqual,
} from "../lib/ui/subpath.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, "..");

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test("parseConciergeSubPath & formatConciergeSubPath support 4-tab routes and legacy aliases", () => {
  assert.deepEqual(parseConciergeSubPath(""), { view: "chats" });
  assert.deepEqual(parseConciergeSubPath("/"), { view: "chats" });
  assert.deepEqual(parseConciergeSubPath("chats"), { view: "chats" });
  assert.deepEqual(parseConciergeSubPath("unknown-view"), { view: "chats" });

  assert.equal(isRootSubPath(""), true);
  assert.equal(isRootSubPath("/"), true);
  assert.equal(isRootSubPath("chats"), false);
  assert.equal(isRootSubPath("inbox"), false);

  // Inbox + legacy aliases
  assert.deepEqual(parseConciergeSubPath("inbox"), {
    view: "inbox",
    tab: "needs_you",
  });
  assert.deepEqual(parseConciergeSubPath("inbox/needs_you"), {
    view: "inbox",
    tab: "needs_you",
  });
  assert.deepEqual(parseConciergeSubPath("today"), {
    view: "inbox",
    tab: "needs_you",
  });
  assert.deepEqual(parseConciergeSubPath("tasks"), {
    view: "inbox",
    tab: "needs_you",
  });
  assert.deepEqual(parseConciergeSubPath("inbox/running"), {
    view: "inbox",
    tab: "running",
  });
  assert.deepEqual(parseConciergeSubPath("inbox/briefings"), {
    view: "inbox",
    tab: "briefings",
  });
  assert.deepEqual(parseConciergeSubPath("briefings"), {
    view: "inbox",
    tab: "briefings",
  });

  // Routines + sources aliases
  assert.deepEqual(parseConciergeSubPath("routines"), {
    view: "routines",
    tab: "schedules",
  });
  assert.deepEqual(parseConciergeSubPath("routines/schedules"), {
    view: "routines",
    tab: "schedules",
  });
  assert.deepEqual(parseConciergeSubPath("routines/sources"), {
    view: "routines",
    tab: "sources",
  });
  assert.deepEqual(parseConciergeSubPath("sources"), {
    view: "routines",
    tab: "sources",
  });

  // Console + legacy usage alias
  assert.deepEqual(parseConciergeSubPath("console"), { view: "console" });
  assert.deepEqual(parseConciergeSubPath("usage"), { view: "console" });

  // Secondary agent / channel routes
  assert.deepEqual(parseConciergeSubPath("agent/agent%20one"), {
    view: "agent",
    agentId: "agent one",
  });
  assert.deepEqual(parseConciergeSubPath("channel/ch_1"), {
    view: "channel",
    channelId: "ch_1",
  });

  // Canonical format round-trip
  assert.equal(formatConciergeSubPath({ view: "chats" }), "chats");
  assert.equal(formatConciergeSubPath({ view: "inbox" }), "inbox");
  assert.equal(
    formatConciergeSubPath({ view: "inbox", tab: "running" }),
    "inbox/running",
  );
  assert.equal(
    formatConciergeSubPath({ view: "inbox", tab: "briefings" }),
    "inbox/briefings",
  );
  assert.equal(formatConciergeSubPath({ view: "routines" }), "routines");
  assert.equal(
    formatConciergeSubPath({ view: "routines", tab: "sources" }),
    "routines/sources",
  );
  assert.equal(formatConciergeSubPath({ view: "console" }), "console");
  assert.equal(
    formatConciergeSubPath({ view: "agent", agentId: "a/b" }),
    "agent/a%2Fb",
  );
  assert.equal(
    formatConciergeSubPath({ view: "channel", channelId: "ch_1" }),
    "channel/ch_1",
  );

  // Route classifiers
  assert.equal(isTopLevelRoute({ view: "chats" }), true);
  assert.equal(isTopLevelRoute({ view: "inbox", tab: "running" }), true);
  assert.equal(isTopLevelRoute({ view: "routines", tab: "sources" }), true);
  assert.equal(isTopLevelRoute({ view: "console" }), true);
  assert.equal(isTopLevelRoute({ view: "agent", agentId: "a1" }), false);
  assert.equal(isTopLevelRoute({ view: "channel", channelId: "c1" }), false);

  assert.equal(
    routesEqual({ view: "inbox" }, { view: "inbox", tab: "needs_you" }),
    true,
  );
  assert.equal(
    routesEqual({ view: "routines" }, { view: "routines", tab: "schedules" }),
    true,
  );
  assert.equal(
    routesEqual({ view: "inbox", tab: "running" }, { view: "inbox", tab: "briefings" }),
    false,
  );
});

test("nav-history origin stack deduplicates, caps depth at 20, pops LIFO, and falls back", () => {
  resetNavHistoryForTests();

  // Ignores non-top-level origins
  pushNavOrigin({ view: "agent", agentId: "ag_1" });
  pushNavOrigin({ view: "channel", channelId: "ch_1" });
  assert.equal(peekNavOrigin(), null);

  // Deduplicates consecutive identical top-level routes
  pushNavOrigin({ view: "inbox", tab: "briefings" });
  pushNavOrigin({ view: "inbox", tab: "briefings" });
  assert.deepEqual(popNavOrigin(), { view: "inbox", tab: "briefings" });
  // Empty stack uses fallback
  assert.deepEqual(popNavOrigin({ view: "chats" }), { view: "chats" });

  // Caps at MAX_NAV_ORIGIN_DEPTH (20) keeping most recent entries
  const cycle: Array<Parameters<typeof pushNavOrigin>[0]> = [
    { view: "chats" },
    { view: "inbox", tab: "needs_you" },
    { view: "inbox", tab: "running" },
    { view: "routines", tab: "sources" },
    { view: "console" },
  ];
  for (let i = 0; i < MAX_NAV_ORIGIN_DEPTH + 7; i += 1) {
    const entry = cycle[i % cycle.length];
    if (entry) {
      pushNavOrigin(entry);
    }
  }
  const popped: Array<ReturnType<typeof popNavOrigin>> = [];
  while (peekNavOrigin() !== null) {
    popped.push(popNavOrigin());
  }
  assert.equal(popped.length, MAX_NAV_ORIGIN_DEPTH);
  assert.deepEqual(popped[0], cycle[(MAX_NAV_ORIGIN_DEPTH + 6) % cycle.length]);

  resetNavHistoryForTests();
});

test("recordLastDesktopTarget & readLastDesktopTarget safely persist agent/channel selections", () => {
  const storage = createMemoryStorage();
  assert.equal(readLastDesktopTarget(storage), null);

  // Top-level routes do not overwrite last target
  recordLastDesktopTarget({ view: "agent", agentId: "ag_9" }, storage);
  recordLastDesktopTarget({ view: "inbox", tab: "needs_you" }, storage);
  assert.deepEqual(readLastDesktopTarget(storage), {
    view: "agent",
    agentId: "ag_9",
  });

  recordLastDesktopTarget({ view: "channel", channelId: "ch_2" }, storage);
  assert.deepEqual(readLastDesktopTarget(storage), {
    view: "channel",
    channelId: "ch_2",
  });

  // Malformed payload degrades cleanly to null
  storage.setItem(LAST_DESKTOP_TARGET_KEY, "{not-valid");
  assert.equal(readLastDesktopTarget(storage), null);
  storage.setItem(LAST_DESKTOP_TARGET_KEY, JSON.stringify({ view: "agent" }));
  assert.equal(readLastDesktopTarget(storage), null);
});

test("IA refactor registers namespaced supplemental icons without shadowing BB builtins", () => {
  const iconsSrc = fs.readFileSync(
    path.join(PLUGIN_ROOT, "components", "ui", "concierge-icons.tsx"),
    "utf8",
  );
  assert.ok(iconsSrc.includes('"concierge-inbox"'));
  assert.ok(iconsSrc.includes('"concierge-bar-chart-3"'));

  const registeredNames = [
    ...iconsSrc.matchAll(/name:\s*"([^"]+)"/g),
  ].map((match) => match[1]);
  assert.ok(registeredNames.length > 0);
  for (const name of registeredNames) {
    assert.ok(
      name.startsWith("concierge-"),
      `Concierge icon registration must be namespaced to avoid shadowing BB builtins: ${name}`,
    );
  }

  const forbiddenBuiltinShadows = [
    "Square",
    "Check",
    "SlidersHorizontal",
    "FileText",
    "Calendar",
    "Columns2",
    "Play",
    "PanelRight",
    "Layers",
  ];
  for (const builtinName of forbiddenBuiltinShadows) {
    assert.equal(
      registeredNames.includes(builtinName),
      false,
      `Must never globally shadow BB builtin icon: ${builtinName}`,
    );
  }

  const legacyFiles = [
    "components/today/today-view.tsx",
    "components/tasks/tasks-view.tsx",
    "components/briefings/briefings-view.tsx",
    "components/chat/live-desk-pane.tsx",
    "components/drawer/agent-drawer.tsx",
  ];
  for (const rel of legacyFiles) {
    assert.equal(
      fs.existsSync(path.join(PLUGIN_ROOT, rel)),
      false,
      `Legacy view should remain removed: ${rel}`,
    );
  }
});
