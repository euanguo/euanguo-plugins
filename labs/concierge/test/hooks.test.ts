import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatActionError } from "../hooks/use-async-action.ts";
import {
  type ConciergeRpcClient,
  createConciergeResourceSpecs,
} from "../hooks/use-concierge-data.ts";
import type { ConciergeResourceSpec } from "../hooks/use-concierge-swr.ts";
import {
  CONCIERGE_LIVE_DESK_MIN_PX,
  CONCIERGE_NARROW_PANE_MAX_PX,
  derivePaneLayout,
} from "../lib/ui/pane-layout.ts";
import {
  readStorageJson,
  readStorageString,
  writeStorageJson,
  writeStorageString,
} from "../hooks/use-local-storage-state.ts";
import {
  fetchConciergeCached,
  getConciergeCached,
  prefetchConciergeCached,
  resetConciergeCacheForTests,
  setConciergeCached,
  subscribeConciergeCache,
} from "../lib/ui/concierge-cache.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, "..");

function createMemoryStorage(options?: {
  readonly throwOnWrite?: boolean;
}): Storage {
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
      if (options?.throwOnWrite) {
        throw new Error("QuotaExceededError");
      }
      map.set(key, value);
    },
  };
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

test("formatActionError extracts trimmed messages across unknown error shapes", () => {
  assert.equal(formatActionError(new Error("  boom  "), "fallback"), "boom");
  assert.equal(formatActionError(new Error("   "), "fallback"), "fallback");
  assert.equal(formatActionError("  rpc timeout  ", "fallback"), "rpc timeout");
  assert.equal(formatActionError("   ", "fallback"), "fallback");
  assert.equal(
    formatActionError({ message: "  object error  " }, "fallback"),
    "object error",
  );
  assert.equal(formatActionError({ message: "" }, "fallback"), "fallback");
  assert.equal(formatActionError(null, "fallback"), "fallback");
  assert.equal(formatActionError(undefined, "fallback"), "fallback");
  assert.equal(formatActionError(404, "fallback"), "fallback");
});

test("storage helpers round-trip strings and JSON safely across errors and nulls", () => {
  const storage = createMemoryStorage();
  writeStorageString("concierge.test.str", "hello", storage);
  assert.equal(readStorageString("concierge.test.str", storage), "hello");

  writeStorageString("concierge.test.str", null, storage);
  assert.equal(readStorageString("concierge.test.str", storage), null);

  writeStorageJson("concierge.test.json", { open: false, count: 3 }, storage);
  assert.deepEqual(
    readStorageJson("concierge.test.json", { open: true, count: 0 }, storage),
    { open: false, count: 3 },
  );

  // Corrupt JSON falls back cleanly
  writeStorageString("concierge.test.corrupt", "{bad-json", storage);
  assert.deepEqual(
    readStorageJson("concierge.test.corrupt", { ok: true }, storage),
    { ok: true },
  );

  // Null storage and QuotaExceededError storage never throw
  assert.equal(readStorageString("k", null), null);
  writeStorageString("k", "v", null);
  assert.equal(readStorageJson("k", 42, null), 42);

  const throwingStorage = createMemoryStorage({ throwOnWrite: true });
  writeStorageString("k", "v", throwingStorage);
  writeStorageJson("k2", { a: 1 }, throwingStorage);
  assert.equal(readStorageJson("k2", "safe", throwingStorage), "safe");
});

test("concierge-cache supports single-flight, subscriptions, LRU cap 8, and bounded compaction", async () => {
  const storage = createMemoryStorage();
  const prevWindowDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "window",
  );
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });

  try {
    resetConciergeCacheForTests();

    // Subscribe + set notifications
    let notifications = 0;
    const unsub = subscribeConciergeCache("sampleKey", () => {
      notifications += 1;
    });
    setConciergeCached("sampleKey", { value: 1 });
    assert.equal(notifications, 1);
    assert.deepEqual(getConciergeCached<{ value: number }>("sampleKey")?.data, {
      value: 1,
    });
    unsub();

    // Single-flight deduplication across concurrent reads
    let fetchCalls = 0;
    const fetcher = async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { synced: true };
    };
    const [a, b] = await Promise.all([
      fetchConciergeCached("singleFlightKey", fetcher),
      fetchConciergeCached("singleFlightKey", fetcher),
    ]);
    assert.equal(fetchCalls, 1);
    assert.deepEqual(a, { synced: true });
    assert.deepEqual(b, { synced: true });

    // Compacts oversized agentDetail / channelDetail arrays on disk
    setConciergeCached("agentDetail:agent_1", {
      chatEntries: Array.from({ length: 40 }, (_, i) => ({ id: `e_${i}` })),
      workers: Array.from({ length: 20 }, (_, i) => ({ id: `w_${i}` })),
    });
    const rawAgentDisk = storage.getItem("concierge.cache.v4_1.agentDetail:agent_1");
    assert.ok(rawAgentDisk);
    const parsedAgentDisk = JSON.parse(rawAgentDisk) as {
      data: { chatEntries: Array<{ id: string }>; workers: Array<{ id: string }> };
    };
    assert.equal(parsedAgentDisk.data.chatEntries.length, 24);
    assert.equal(parsedAgentDisk.data.chatEntries[0]?.id, "e_16");
    assert.equal(parsedAgentDisk.data.workers.length, 12);

    setConciergeCached("channelDetail:ch_1", {
      messages: Array.from({ length: 35 }, (_, i) => ({ id: `m_${i}` })),
    });
    const rawChannelDisk = storage.getItem(
      "concierge.cache.v4_1.channelDetail:ch_1",
    );
    assert.ok(rawChannelDisk);
    const parsedChannelDisk = JSON.parse(rawChannelDisk) as {
      data: { messages: Array<{ id: string }> };
    };
    assert.equal(parsedChannelDisk.data.messages.length, 24);
    assert.equal(parsedChannelDisk.data.messages[0]?.id, "m_11");

    // LRU cap 8 evicts oldest detail key while keeping latest 8
    for (let i = 2; i <= 8; i += 1) {
      setConciergeCached(`agentDetail:agent_${i}`, { tag: i });
    }
    assert.equal(getConciergeCached("agentDetail:agent_1"), null);
    assert.equal(
      storage.getItem("concierge.cache.v4_1.agentDetail:agent_1"),
      null,
    );
    assert.ok(getConciergeCached("channelDetail:ch_1"));
    assert.ok(getConciergeCached("agentDetail:agent_8"));
  } finally {
    resetConciergeCacheForTests();
    if (prevWindowDescriptor) {
      Object.defineProperty(globalThis, "window", prevWindowDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
});

test("createConciergeResourceSpecs shares keys, staleTimes, and normalized shapes with prefetch", async () => {
  resetConciergeCacheForTests();
  const calls: Array<{ method: string; input: unknown }> = [];
  const rpc: ConciergeRpcClient = {
    call: (async (method: string, input: unknown) => {
      calls.push({ method, input });
      switch (method) {
        case "getWorkspace":
          return { agents: [], channels: [], sections: [], hosts: [] };
        case "getToday":
          return { counts: {}, approvals: [], humanTasks: [], briefings: [] };
        case "getAgentDetail":
          return { agent: { id: "agent_1" } };
        case "listBriefings":
          return { items: [{ id: "b1" }], sources: [{ id: "s1" }] };
        case "listRoutines":
          return { routines: [{ id: "rtn_1" }] };
        case "listProvidersCatalog":
          return { providers: [{ id: "pi", available: true, models: [] }] };
        case "listHosts":
          return { hosts: [{ id: "host_1", name: "dev-laptop" }] };
        case "getTasksInbox":
          return { approvals: [], humanTasks: [], lessonProposals: [] };
        case "getUsageOverview":
          return { days: 7, dailySeries: [] };
        case "getChannelDetail":
          return { channel: { id: "ch_1" }, messages: [], tasks: [] };
        default:
          throw new Error(`Unexpected RPC: ${method}`);
      }
    }) as ConciergeRpcClient["call"],
  };

  const specs = createConciergeResourceSpecs(rpc);

  // Disabled null-ID specs
  const disabledAgent = specs.agentDetail(null);
  assert.equal(disabledAgent.key, null);
  assert.equal(disabledAgent.fetcher, null);
  assert.equal(disabledAgent.enabled, false);

  const disabledChannel = specs.channelDetail(null);
  assert.equal(disabledChannel.key, null);
  assert.equal(disabledChannel.fetcher, null);
  assert.equal(disabledChannel.enabled, false);

  // Key + staleTime parity across all 10 resource specs
  assert.equal(specs.workspace().key, "workspace");
  assert.equal(specs.workspace().staleTimeMs, 12_000);
  assert.equal(specs.today().key, "today");
  assert.equal(specs.today().staleTimeMs, 15_000);
  assert.equal(specs.agentDetail("agent_1").key, "agentDetail:agent_1");
  assert.equal(specs.agentDetail("agent_1").staleTimeMs, 10_000);
  assert.equal(specs.briefings().key, "briefings:all");
  assert.equal(specs.briefings("now").key, "briefings:now");
  assert.equal(specs.briefings().staleTimeMs, 25_000);
  assert.equal(specs.routines().key, "routines:all");
  assert.equal(specs.routines("agent_1").key, "routines:agent_1");
  assert.equal(specs.routines().staleTimeMs, 25_000);
  assert.equal(specs.providersCatalog().key, "providersCatalog:local");
  assert.equal(specs.providersCatalog("host_1").key, "providersCatalog:host_1");
  assert.equal(specs.providersCatalog().staleTimeMs, 45_000);
  assert.equal(specs.hosts().key, "hosts");
  assert.equal(specs.hosts({ enabled: false }).enabled, false);
  assert.equal(specs.tasksInbox().key, "tasksInbox");
  assert.equal(specs.usage().key, "usage:7");
  assert.equal(specs.usage(30).key, "usage:30");
  assert.equal(specs.usage(7).staleTimeMs, 30_000);
  assert.equal(specs.channelDetail("ch_1").key, "channelDetail:ch_1");
  assert.equal(specs.channelDetail("ch_1").staleTimeMs, 10_000);

  // Prefetch stores normalized array/object shapes directly under each spec key
  const activeSpecs: readonly ConciergeResourceSpec<unknown>[] = [
    specs.workspace(),
    specs.today(),
    specs.agentDetail("agent_1"),
    specs.briefings(),
    specs.routines(),
    specs.providersCatalog("host_1"),
    specs.hosts(),
    specs.tasksInbox(),
    specs.usage(7),
    specs.channelDetail("ch_1"),
  ];
  for (const spec of activeSpecs) {
    if (spec.key && spec.fetcher) {
      prefetchConciergeCached(spec.key, spec.fetcher, spec.staleTimeMs);
    }
  }
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(calls.length, 10);
  assert.deepEqual(getConciergeCached("routines:all")?.data, [{ id: "rtn_1" }]);
  assert.deepEqual(getConciergeCached("hosts")?.data, [
    { id: "host_1", name: "dev-laptop" },
  ]);
  assert.deepEqual(getConciergeCached("providersCatalog:host_1")?.data, [
    { id: "pi", available: true, models: [] },
  ]);
  assert.deepEqual(getConciergeCached("briefings:all")?.data, {
    items: [{ id: "b1" }],
    sources: [{ id: "s1" }],
  });
  resetConciergeCacheForTests();
});

test("components stay free of scattered storage/nav/toast/clipboard/breakpoint boilerplate", () => {
  const componentFiles = collectSourceFiles(path.join(PLUGIN_ROOT, "components"));
  assert.ok(componentFiles.length > 0);

  const forbiddenInComponents = [
    "window.localStorage",
    "navigate.toPluginPanel",
    "experimental_copyToClipboard",
    '"(min-width: 1180px)"',
    "experimental_showErrorToast",
  ];

  const violations: string[] = [];
  for (const file of componentFiles) {
    const src = fs.readFileSync(file, "utf8");
    for (const token of forbiddenInComponents) {
      if (src.includes(token)) {
        violations.push(`${path.relative(PLUGIN_ROOT, file)}: found ${token}`);
      }
    }
  }
  assert.deepEqual(violations, []);

  const cacheSrc = fs.readFileSync(
    path.join(PLUGIN_ROOT, "lib", "ui", "concierge-cache.ts"),
    "utf8",
  );
  assert.equal(cacheSrc.includes('from "react"'), false);
});

test("derivePaneLayout handles mobile, tablet/narrow split panes, and desktop widths", () => {
  // Phone viewport (360/390px) -> compact always implies narrow pane, no docked desk
  assert.deepEqual(derivePaneLayout(true, false, 390), {
    isNarrowPane: true,
    canDockLiveDesk: false,
  });
  // Tablet 768px window with 308px workbench pane beside BB sidebar -> narrow header!
  assert.deepEqual(derivePaneLayout(false, false, 308), {
    isNarrowPane: true,
    canDockLiveDesk: false,
  });
  // Narrow desktop 960px window with 500px pane -> narrow header!
  assert.deepEqual(
    derivePaneLayout(false, false, CONCIERGE_NARROW_PANE_MAX_PX - 160),
    {
      isNarrowPane: true,
      canDockLiveDesk: false,
    },
  );
  // Boundary >= 660px but < 900px -> desktop single-row header, Live Desk via sheet
  assert.deepEqual(
    derivePaneLayout(false, false, CONCIERGE_NARROW_PANE_MAX_PX),
    {
      isNarrowPane: false,
      canDockLiveDesk: false,
    },
  );
  // Desktop 1440px window with 980px pane -> full desktop header + docked Live Desk
  assert.deepEqual(derivePaneLayout(false, true, 980), {
    isNarrowPane: false,
    canDockLiveDesk: true,
  });
  // Before ResizeObserver measures (paneWidth === 0) falls back to viewport flags
  assert.deepEqual(derivePaneLayout(false, true, 0), {
    isNarrowPane: false,
    canDockLiveDesk: CONCIERGE_LIVE_DESK_MIN_PX > 0,
  });
});
