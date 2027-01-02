/**
 * Agent tool security, tier gating, ownership, scope confinement, adopted-
 * archive refusal, and >4KB spill-to-file tests for Harbor Captain.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { AgentAccessTier } from "../lib/domain/constants.ts";
import { captainToolsForSession } from "../lib/domain/captain.ts";
import { createCaptainSettingsStore } from "../lib/stores/captain-settings-store.ts";
import { CAPTAIN_MIGRATIONS, createCaptainStore } from "../lib/stores/captain-store.ts";
import { createCaptainReactor, type CaptainReactor } from "../server/captain/reactor.ts";
import { createCaptainService } from "../server/captain/service.ts";
import { registerCaptainTools } from "../server/captain/tools.ts";
import { createCaptainWakeCoalescer } from "../server/captain/wake-coalescer.ts";

interface RegisteredTool {
  name: string;
  presentation?: { suppress?: boolean };
  execute(params: Record<string, unknown>, context: { threadId: string; projectId: string }): Promise<string>;
}

async function makeToolHarness(longOutput = "") {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "harbor-captain-tools-"));
  const db = new Database(":memory:");
  for (const sql of CAPTAIN_MIGRATIONS) db.exec(sql);
  const kv = new Map<string, unknown>();
  const tools = new Map<string, RegisteredTool>();
  let tier: AgentAccessTier = "full";
  const spawnedArgs: unknown[] = [];

  const bb = {
    storage: {
      kv: {
        get: async <T>(key: string) => kv.get(key) as T | undefined,
        set: async (key: string, value: unknown) => {
          kv.set(key, value);
        },
      },
      database: () => db,
      migrate: () => {},
      experimental_directory: () => tempDir,
    },
    log: { warn() {}, info() {}, error() {} },
    realtime: { publish() {} },
    events: { on() {} },
    agents: {
      registerTool(spec: RegisteredTool) {
        tools.set(spec.name, spec);
      },
    },
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          title: `Work ${threadId}`,
          parentThreadId: null,
          environmentId: "env_inside",
          status: "idle",
          updatedAt: 1000,
        }),
        list: async ({ threadIds }: { threadIds?: readonly string[] }) =>
          (threadIds ?? []).map((id) => ({
            id,
            title: `Work ${id}`,
            status: "idle",
            hasPendingInteraction: false,
          })),
        output: async () => ({ output: longOutput || "short output" }),
        send: async () => ({ ok: true, delivery: "sent", messageSequence: 1 }),
        stop: async () => ({ ok: true, status: "idle" }),
        archive: async () => ({ archivedThreadIds: [] }),
      },
    },
  } as unknown as BbPluginApi;

  const settingsStore = createCaptainSettingsStore(bb);
  const store = createCaptainStore(db);
  const coalescer = createCaptainWakeCoalescer({
    bb,
    store,
    settingsStore,
    lifecycle: {
      readOne: () => undefined,
      unsettleForWake: async () => ({ ok: true, unarchived: true, message: null }),
    },
  });

  let reactorRef: CaptainReactor | null = null;
  const service = createCaptainService({
    bb,
    store,
    settingsStore,
    coalescer,
    getReactor: () => {
      if (!reactorRef) throw new Error("not ready");
      return reactorRef;
    },
    features: {
      findFeature: (id) =>
        id === "f_sample0001"
          ? {
              feature: {
                id: "f_sample0001",
                name: "Billing Flow",
                slug: "billing-flow",
                state: "active",
                phase: "materialized",
                position: 0,
                rootPath: "/work/features/billing-flow",
                draftRootPath: null,
                hostId: "host_1",
                parkedAt: null,
                parkedReason: null,
                parkedNote: null,
                wakeAt: null,
                wakeOnActivity: false,
              },
              members: [
                {
                  featureId: "f_sample0001",
                  directory: "acme-web",
                  path: "/work/features/billing-flow/acme-web",
                  repository: "acme-web",
                  repositoryPath: "/work/repos/acme-web",
                  hostId: "host_1",
                  branch: "feat/billing-flow",
                  role: "worktree",
                },
              ],
            }
          : null,
      locateForThread: () => null,
      linkThread: () => true,
      homeProjectId: async () => "proj_features",
    },
    spawnPort: {
      spawn: async (args) => {
        spawnedArgs.push(args);
        return "thr_spawned_new";
      },
      environment: async (envId) =>
        envId === "env_outside"
          ? { path: "/work/other-repo", projectId: "proj_other", hostId: "host_1" }
          : { path: "/work/features/billing-flow/acme-web", projectId: "proj_features", hostId: "host_1" },
    },
    publish: () => {},
  });
  const reactor = createCaptainReactor({
    bb,
    store,
    settingsStore,
    lifecycle: { readOne: () => undefined },
    coalescer,
    onCaptainChanged: () => {},
    onThreadDeleted: service.handleThreadDeleted,
  });
  reactorRef = reactor;
  reactor.register();

  registerCaptainTools({
    bb,
    getTier: () => tier,
    settingsStore,
    store,
    service,
  });

  return {
    tempDir,
    tools,
    store,
    settingsStore,
    service,
    spawnedArgs,
    setTier: (next: AgentAccessTier) => {
      tier = next;
    },
    cleanup: async () => {
      coalescer.dispose();
      db.close();
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

describe("captain agent tools security, gating, and spill-to-file", () => {
  it("registers all 4 tools with presentation.suppress: true and gates strictly per role/tier", async () => {
    const h = await makeToolHarness();
    try {
      assert.equal(h.tools.size, 4);
      for (const tool of h.tools.values()) {
        assert.equal(tool.presentation?.suppress, true);
      }

      // Disabled -> 0 visible tools and execution denied.
      assert.deepEqual(captainToolsForSession("full", false, true), []);
      const roster = h.tools.get("harbor_captain_roster");
      assert.ok(roster);
      assert.match(
        await roster.execute({ mode: "list", limit: 20, format: "concise" }, { threadId: "thr_cap", projectId: "p" }),
        /disabled/u,
      );

      await h.settingsStore.set({ enabled: true, wakeMode: "coalesced", maxConcurrency: 6, moveSettleMs: 1000, turnCoalesceMs: 2500, breakerWindowMs: 60000, breakerMaxWakes: 6 });

      // Non-captain thread (never trusts spoofed pluginMetadata) -> 0 tools & blocked.
      assert.deepEqual(captainToolsForSession("full", true, false), []);
      assert.match(
        await roster.execute({ mode: "list", limit: 20, format: "concise" }, { threadId: "thr_not_captain", projectId: "p" }),
        /not an active Harbor Captain/u,
      );

      // Active captain under read-only -> ONLY roster + status.
      await h.service.promote({ threadId: "thr_cap", scopeKind: "standalone" });
      assert.deepEqual(captainToolsForSession("read-only", true, true), [
        "harbor_captain_roster",
        "harbor_captain_status",
      ]);
      assert.deepEqual(captainToolsForSession("full", true, true), [
        "harbor_captain_roster",
        "harbor_captain_dispatch",
        "harbor_captain_control",
        "harbor_captain_status",
      ]);

      h.setTier("read-only");
      const dispatch = h.tools.get("harbor_captain_dispatch");
      const control = h.tools.get("harbor_captain_control");
      const status = h.tools.get("harbor_captain_status");
      assert.ok(dispatch && control && status);

      assert.match(
        await dispatch.execute({ mode: "send", crewThreadId: "thr_x", prompt: "hi" }, { threadId: "thr_cap", projectId: "p" }),
        /does not allow/u,
      );
      assert.match(
        await control.execute({ action: "stop", crewThreadId: "thr_x" }, { threadId: "thr_cap", projectId: "p" }),
        /does not allow/u,
      );
      assert.match(
        await status.execute({ action: "set", statusText: "busy", format: "concise" }, { threadId: "thr_cap", projectId: "p" }),
        /requires Harbor agent access tier "full"/u,
      );
      assert.match(
        await status.execute({ action: "get", format: "concise" }, { threadId: "thr_cap", projectId: "p" }),
        /captain: thr_cap/u,
      );
    } finally {
      await h.cleanup();
    }
  });

  it("enforces ownership, blocks archiving adopted crew, and confines Feature Captain spawns", async () => {
    const h = await makeToolHarness();
    try {
      await h.settingsStore.set({ enabled: true, wakeMode: "coalesced", maxConcurrency: 6, moveSettleMs: 1000, turnCoalesceMs: 2500, breakerWindowMs: 60000, breakerMaxWakes: 6 });
      await h.service.promote({ threadId: "thr_cap_feat", scopeKind: "feature", featureId: "f_sample0001" });
      await h.service.promote({ threadId: "thr_cap_other", scopeKind: "standalone" });
      h.service.adoptThreads({ captainThreadId: "thr_cap_feat", crewThreadIds: ["thr_adopted_mine"] });
      h.service.adoptThreads({ captainThreadId: "thr_cap_other", crewThreadIds: ["thr_other_crew"] });

      const roster = h.tools.get("harbor_captain_roster");
      const dispatch = h.tools.get("harbor_captain_dispatch");
      const control = h.tools.get("harbor_captain_control");
      assert.ok(roster && dispatch && control);

      // Non-owned crew rejected across roster(read), dispatch(send), control(stop).
      assert.match(
        await roster.execute({ mode: "read", crewThreadId: "thr_other_crew", limit: 20, format: "concise" }, { threadId: "thr_cap_feat", projectId: "p" }),
        /not an active crew member owned by/u,
      );
      assert.match(
        await dispatch.execute({ mode: "send", crewThreadId: "thr_other_crew", prompt: "hi" }, { threadId: "thr_cap_feat", projectId: "p" }),
        /not an active crew member owned by/u,
      );
      assert.match(
        await control.execute({ action: "stop", crewThreadId: "thr_other_crew" }, { threadId: "thr_cap_feat", projectId: "p" }),
        /not an active crew member owned by/u,
      );

      // Archiving an adopted crew member is strictly forbidden.
      assert.match(
        await control.execute({ action: "archive", crewThreadId: "thr_adopted_mine" }, { threadId: "thr_cap_feat", projectId: "p" }),
        /Archiving adopted threads is forbidden/u,
      );

      // Feature Captain spawn outside bound feature repo is blocked.
      assert.match(
        await dispatch.execute({ mode: "spawn", prompt: "run", environmentId: "env_outside" }, { threadId: "thr_cap_feat", projectId: "p" }),
        /cannot spawn outside the bound feature repositories/u,
      );

      // Valid in-feature spawn passes parentNotifications: "off".
      const ok = await dispatch.execute(
        { mode: "spawn", prompt: "build ui", directory: "acme-web" },
        { threadId: "thr_cap_feat", projectId: "proj_features" },
      );
      assert.match(ok, /result: spawned/u);
      assert.equal(
        (h.spawnedArgs[0] as { parentNotifications?: string }).parentNotifications,
        "off",
      );
      assert.equal(
        (h.spawnedArgs[0] as { parentThreadId?: string }).parentThreadId,
        "thr_cap_feat",
      );
    } finally {
      await h.cleanup();
    }
  });

  it("spills >4 KB detailed output to experimental_directory()/spills", async () => {
    const huge = "line of crew output ".repeat(350);
    const h = await makeToolHarness(huge);
    try {
      await h.settingsStore.set({ enabled: true, wakeMode: "coalesced", maxConcurrency: 6, moveSettleMs: 1000, turnCoalesceMs: 2500, breakerWindowMs: 60000, breakerMaxWakes: 6 });
      await h.service.promote({ threadId: "thr_cap", scopeKind: "standalone" });
      h.service.adoptThreads({ captainThreadId: "thr_cap", crewThreadIds: ["thr_crew_big"] });

      const roster = h.tools.get("harbor_captain_roster");
      assert.ok(roster);
      const output = await roster.execute(
        { mode: "read", crewThreadId: "thr_crew_big", limit: 20, format: "detailed" },
        { threadId: "thr_cap", projectId: "p" },
      );
      const match = /full_payload:\s+(\S+\.txt)\s+\(/u.exec(output);
      assert.ok(match?.[1], `Expected spill path handle in output:\n${output}`);
      assert.ok(match[1].startsWith(path.join(h.tempDir, "spills")));
      const spilled = await readFile(match[1], "utf8");
      assert.ok(spilled.includes("line of crew output"));
    } finally {
      await h.cleanup();
    }
  });
});
