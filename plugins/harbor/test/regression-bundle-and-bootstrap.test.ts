import "react";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as realtimeChannels from "../lib/realtime-channels.ts";
import { harborRpcContract } from "../server/contract.ts";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = path.join(pluginRoot, "dist");
const STUB_PREFIX = "harbor-bootstrap-stub:";

function resolveWithExtension(basePath: string): string | null {
  for (const candidate of [basePath, `${basePath}.ts`, path.join(basePath, "index.ts")]) {
    if (existsSync(candidate)) return pathToFileURL(candidate).href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@get-bb/plugin-sdk/app") {
      return { url: `${STUB_PREFIX}${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const resolved = resolveWithExtension(path.join(pluginRoot, specifier.slice(2)));
      if (resolved !== null) return nextResolve(resolved, context);
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file://")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const resolved = resolveWithExtension(path.resolve(parentDir, specifier));
      if (resolved !== null) return nextResolve(resolved, context);
    }
    if (context.parentURL?.startsWith(STUB_PREFIX)) {
      return nextResolve(specifier, {
        ...context,
        parentURL: pathToFileURL(path.join(pluginRoot, "package.json")).href,
      });
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === `${STUB_PREFIX}@get-bb/plugin-sdk/app`) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
export function experimental_useSidebarThreads() { return { threads: [], projects: [] }; }
export function useRealtime() {}
export function useRealtimeConnectionState() { return "connected"; }
export function useRpc() { return { call: async () => ({}) }; }
`,
      };
    }
    return nextLoad(url, context);
  },
});

const [{ createIsolatedHarborStoreForTests }, { isRealtimeBridgeLeader, registerRealtimeBridgeOwner }] =
  await Promise.all([
    import("../lib/ui/harbor-store.ts"),
    import("../hooks/use-harbor-store.ts"),
  ]);

const MAX_FIRST_SCREEN_BUNDLE_BYTES = 245_760;

describe("Browser bundle hygiene and cold-start bootstrap convergence", () => {
  it("6a54749 / Goal 2: keeps dist/app.js <=240 KiB, zero Zod/Node/root-SDK leaks, and emits lazy chunks", (t) => {
    const appJsPath = path.join(distDir, "app.js");
    if (!existsSync(appJsPath)) {
      t.skip("dist/app.js not built (run `bb plugin build .` locally)");
      return;
    }

    const appJsSize = statSync(appJsPath).size;
    assert.ok(
      appJsSize <= MAX_FIRST_SCREEN_BUNDLE_BYTES,
      `dist/app.js size ${appJsSize} B exceeds ${MAX_FIRST_SCREEN_BUNDLE_BYTES} B cap`,
    );

    const chunksDir = path.join(distDir, "chunks");
    assert.ok(existsSync(chunksDir), "Expected dist/chunks/ lazy bundle output");
    const chunkFiles = readdirSync(chunksDir).filter((name) => name.endsWith(".js"));
    const bundleFiles = [appJsPath, ...chunkFiles.map((name) => path.join(chunksDir, name))];

    let zodErrorCount = 0;
    for (const filePath of bundleFiles) {
      const code = readFileSync(filePath, "utf8");
      zodErrorCount += code.match(/ZodError/g)?.length ?? 0;
      assert.equal(
        /from\s*["']zod(?:\/[^"']*)?["']/.test(code),
        false,
        `Runtime zod import leaked into ${path.basename(filePath)}`,
      );
      assert.equal(
        /["']@get-bb\/plugin-sdk["']/.test(code),
        false,
        `Root @get-bb/plugin-sdk runtime import leaked into ${path.basename(filePath)}`,
      );
      assert.equal(
        /["'](?:better-sqlite3|node:fs|node:child_process|node:sqlite)["']/.test(code),
        false,
        `Node/server dependency leaked into ${path.basename(filePath)}`,
      );
    }
    assert.equal(zodErrorCount, 0, `Expected 0 ZodError symbols in browser bundle, got ${zodErrorCount}`);
  });

  it("Goal 3: converges RPCs <=40, realtime channels <=3, cold start <=2 RPCs, preserves Object.is slice identity, and elects one realtime leader", async () => {
    const rpcCount = Object.keys(harborRpcContract).length;
    assert.ok(rpcCount <= 40, `Expected <=40 RPC endpoints, got ${rpcCount}`);

    const channels = Object.entries(realtimeChannels)
      .filter(([key, value]) => key.endsWith("_CHANNEL") && typeof value === "string")
      .map(([, value]) => value as string);
    assert.ok(channels.length <= 3, `Expected <=3 realtime channels, got ${channels.length}`);
    assert.deepEqual(channels.sort(), ["harbor:config", "harbor:features", "harbor:sidebar"]);

    const store = createIsolatedHarborStoreForTests();
    const calls: Array<{ method: string; input: unknown }> = [];
    const mockRpc = {
      async call(method: string, input: unknown) {
        calls.push({ method, input });
        if (method === "getSidebarBootstrap") {
          const scopes = (input as { scopes?: readonly string[] } | undefined)?.scopes;
          if (scopes?.length === 1 && scopes[0] === "groups") {
            return {
              groups: {
                groups: [{ id: "grp_core", name: "Core", position: 0, icon: "Folder" }],
                assignment: { proj_acme: "grp_core" },
              },
            };
          }
          return {
            appearance: {},
            viewPreferences: {
              projectSort: "manual",
              threadSort: "updated-desc",
              worktreeSort: "manual",
              organizationMode: "project",
              sidebarMode: "threads",
            },
            groups: { groups: [], assignment: {} },
            order: { projects: {}, families: {}, workspaces: {}, revision: 1 },
            pinned: { threadIds: [] },
            lifecycle: { rows: [] },
            settledThreads: { rows: [] },
            colors: { colors: [] },
            icons: { icons: [] },
            presets: { presets: [] },
            features: {
              features: [],
              members: [],
              refLinks: [],
              adoptions: {},
              homeProjects: {},
              featureProjectIds: [],
              meta: {},
            },
            nestMigration: null,
            agentAccess: { tier: "read-only" },
            captain: {
              settings: {
                enabled: false,
                wakeMode: "coalesced",
                maxConcurrency: 6,
                moveSettleMs: 1_000,
                turnCoalesceMs: 2_500,
                breakerWindowMs: 60_000,
                breakerMaxWakes: 6,
              },
              captains: [],
              members: [],
              pendingCounts: {},
              recentWakeLogs: [],
            },
          };
        }
        return {
          paths: { environments: {}, projects: {} },
          repoFacts: {
            repos: [],
            diagnostics: [],
            repoKeyByProject: {},
            sourceRepoKeyByProject: {},
            workspaceOwnership: {},
            unseenByProject: {},
          },
        };
      },
    } as never;

    // Simulating 3 concurrent/sequential sidebar slots mounting together: only 2 cold-start RPCs fire.
    store.ensureInitialized(mockRpc);
    store.ensureInitialized(mockRpc);
    store.ensureInitialized(mockRpc);
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(calls.length, 2, `Expected 2 cold-start RPCs across multi-slot mount, got ${calls.length}`);
    assert.deepEqual(
      calls.map((c) => c.method).sort(),
      ["getSidebarBootstrap", "getWorkspaceState"],
    );

    const before = store.getState();
    await store.refreshBootstrap(mockRpc, ["groups"]);
    const after = store.getState();

    assert.equal(after.groups.length, 1);
    assert.equal(after.groups[0]?.id, "grp_core");
    assert.equal(Object.is(before.appearance, after.appearance), true);
    assert.equal(Object.is(before.viewPreferences, after.viewPreferences), true);
    assert.equal(Object.is(before.order, after.order), true);
    assert.equal(Object.is(before.pinnedOrder, after.pinnedOrder), true);
    assert.equal(Object.is(before.lifecycleRows, after.lifecycleRows), true);
    assert.equal(Object.is(before.settledRows, after.settledRows), true);
    assert.equal(Object.is(before.projectColors, after.projectColors), true);
    assert.equal(Object.is(before.projectIcons, after.projectIcons), true);
    assert.equal(Object.is(before.sidebarPresets, after.sidebarPresets), true);
    assert.equal(Object.is(before.features, after.features), true);
    assert.equal(Object.is(before.captain, after.captain), true);
    assert.equal(Object.is(before.workspacePaths, after.workspacePaths), true);
    assert.equal(Object.is(before.repoFacts, after.repoFacts), true);

    // Leader election + seamless unmount failover.
    const leaderA = Symbol("slot-a");
    const leaderB = Symbol("slot-b");
    const releaseA = registerRealtimeBridgeOwner(leaderA);
    const releaseB = registerRealtimeBridgeOwner(leaderB);
    try {
      assert.equal(isRealtimeBridgeLeader(leaderA), true);
      assert.equal(isRealtimeBridgeLeader(leaderB), false);

      releaseA();
      assert.equal(isRealtimeBridgeLeader(leaderA), false);
      assert.equal(isRealtimeBridgeLeader(leaderB), true);
    } finally {
      releaseB();
      assert.equal(isRealtimeBridgeLeader(leaderB), false);
    }
  });
});
