/**
 * Server boot, append-only SQLite migrations, RPC wiring, event hooks, and CLI tests.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import plugin from "../server.ts";
import { harborRpcContract } from "../server/contract.ts";

function createFakeServerHarness() {
  const kvData = new Map<string, unknown>();
  const db = new Database(":memory:");
  const migratedBatches: string[][] = [];
  const disposeCallbacks: (() => void)[] = [];
  const registeredRpc: Record<string, (input: unknown) => Promise<unknown>> = {};
  const eventHandlers = new Map<string, ((payload: unknown) => void)[]>();
  const registeredProviders: { id?: string; name?: string }[] = [];
  const registeredServices: Array<{
    name: string;
    service: { start(signal: AbortSignal): void | Promise<void> };
  }> = [];
  const archivedCalls: string[] = [];
  let settingsDefined = false;
  let cliSpec: {
    name: string;
    run: (argv: string[]) => { exitCode: number; stdout: string; stderr: string };
  } | null = null;

  const bb = {
    storage: {
      kv: {
        async get<T>(key: string) {
          return kvData.get(key) as T | undefined;
        },
        async set(key: string, value: unknown) {
          kvData.set(key, value);
        },
        async delete(key: string) {
          kvData.delete(key);
        },
        async list() {
          return [...kvData.keys()];
        },
      },
      database: () => db,
      migrate(targetDb: Database.Database, statements: readonly string[]) {
        migratedBatches.push([...statements]);
        for (const sql of statements) targetDb.exec(sql);
      },
    },
    settings: {
      define() {
        settingsDefined = true;
        throw new Error("Harbor V3 must not call bb.settings.define");
      },
    },
    log: { warn() {}, info() {}, error() {} },
    realtime: { publish() {} },
    rpc: {
      experimental_invalidate() {},
      register(
        _contract: unknown,
        handlers: Record<string, (input: unknown) => Promise<unknown>>,
      ) {
        Object.assign(registeredRpc, handlers);
      },
    },
    hosts: {
      experimental_client: () => ({ call: async () => ({ facts: [] }) }),
    },
    sdk: {
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: {
        list: async () => [],
        on: () => () => {},
        archive: async ({ threadId }: { threadId: string }) => {
          archivedCalls.push(threadId);
          return { archivedThreadIds: [threadId] };
        },
        unarchive: async () => {},
      },
    },
    events: {
      on(event: string, handler: (payload: unknown) => void) {
        const list = eventHandlers.get(event) ?? [];
        list.push(handler);
        eventHandlers.set(event, list);
      },
    },
    schedules: { register() {} },
    background: {
      service(
        name: string,
        service: { start(signal: AbortSignal): void | Promise<void> },
      ) {
        registeredServices.push({ name, service });
      },
      schedule() {},
    },
    onDispose(cb: () => void) {
      disposeCallbacks.push(cb);
    },
    experimental_environments: {
      register(provider: { id?: string; name?: string }) {
        registeredProviders.push(provider);
      },
    },
    agents: {
      registerTool() {},
      configure() {},
      contributeInstructions() {},
    },
    cli: {
      register(spec: {
        name: string;
        run: (argv: string[]) => { exitCode: number; stdout: string; stderr: string };
      }) {
        cliSpec = spec;
      },
    },
  } as unknown as BbPluginApi;

  return {
    bb,
    db,
    migratedBatches,
    disposeCallbacks,
    registeredRpc,
    eventHandlers,
    registeredProviders,
    registeredServices,
    archivedCalls,
    getSettingsDefined: () => settingsDefined,
    getCliSpec: () => cliSpec,
  };
}

describe("server plugin wiring, migrations, RPC surface, and lifecycle smoke", () => {
  it("runs all 47 append-only migrations idempotently without bb.settings.define", async () => {
    const harness = createFakeServerHarness();
    plugin(harness.bb);

    try {
      assert.equal(harness.getSettingsDefined(), false);
      assert.equal(harness.migratedBatches.length, 1);

      const statements = harness.migratedBatches[0] ?? [];
      assert.equal(statements.length, 47);
      assert.match(statements[0] ?? "", /CREATE TABLE IF NOT EXISTS thread_lifecycle/u);
      assert.match(statements[9] ?? "", /CREATE TABLE IF NOT EXISTS sidebar_index/u);
      assert.match(statements[10] ?? "", /CREATE TABLE IF NOT EXISTS features/u);
      assert.match(statements[27] ?? "", /ALTER TABLE project_icons ADD COLUMN source_mtime/u);
      assert.match(statements[30] ?? "", /CREATE TABLE IF NOT EXISTS feature_dispatch_policies/u);
      assert.match(statements.at(-15) ?? "", /ALTER TABLE features ADD COLUMN draft_root_path/u);
      assert.match(statements.at(-9) ?? "", /CREATE TABLE IF NOT EXISTS feature_thread_intents/u);
      assert.match(statements.at(-8) ?? "", /CREATE TABLE IF NOT EXISTS captains/u);
      assert.match(statements.at(-7) ?? "", /CREATE UNIQUE INDEX IF NOT EXISTS captains_active_feature_idx/u);
      assert.match(statements.at(-1) ?? "", /CREATE INDEX IF NOT EXISTS captain_wake_log_captain_idx/u);

      // All CREATE TABLE / CREATE INDEX statements remain safe to re-execute idempotently.
      for (const sql of statements) {
        if (/^CREATE\s+/iu.test(sql.trim())) {
          harness.db.exec(sql);
        }
      }
      const tableRows = harness.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[];
      const tables = new Set(tableRows.map((row) => row.name));

      for (const expected of [
        "thread_lifecycle",
        "project_badge_colors",
        "project_groups",
        "project_group_members",
        "manual_order",
        "view_preferences",
        "scope_icons",
        "project_icons",
        "manual_order_revision",
        "sidebar_index",
        "features",
        "feature_workspace_labels",
        "feature_branches",
        "feature_roots",
        "feature_containers",
        "feature_briefs",
        "feature_refs",
        "feature_decisions",
        "feature_ref_links",
        "feature_presets",
        "feature_thread_links",
        "feature_dispatch_policies",
        "feature_notes",
        "feature_questions",
        "feature_tasks",
        "feature_events",
        "feature_thread_intents",
        "captains",
        "captain_members",
        "captain_inbox",
        "captain_wake_log",
      ]) {
        assert.equal(tables.has(expected), true, `missing expected table ${expected}`);
      }

      const featureColumns = (
        harness.db.prepare("PRAGMA table_info(features)").all() as { name: string }[]
      ).map((col) => col.name);
      for (const parkCol of [
        "parked_at",
        "parked_reason",
        "parked_note",
        "wake_at",
        "wake_on_activity",
      ]) {
        assert.equal(featureColumns.includes(parkCol), true, `missing park column ${parkCol}`);
      }

      const revisionSeed = harness.db
        .prepare("SELECT revision FROM manual_order_revision WHERE id = 0")
        .get() as { revision: number } | undefined;
      assert.equal(revisionSeed?.revision, 0);
      assert.equal(harness.registeredProviders.length, 1);
      assert.equal(harness.registeredProviders[0]?.id, "harbor-multi-repo");

      // Verify incremental 39 -> 47 upgrade on a separate database.
      const upgradeDb = new Database(":memory:");
      try {
        for (const sql of statements.slice(0, 39)) upgradeDb.exec(sql);
        for (const sql of statements.slice(39)) upgradeDb.exec(sql);
        const upgradedTables = new Set(
          (upgradeDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
            (row) => row.name,
          ),
        );
        for (const name of ["captains", "captain_members", "captain_inbox", "captain_wake_log"]) {
          assert.equal(upgradedTables.has(name), true, `missing upgraded table ${name}`);
        }
      } finally {
        upgradeDb.close();
      }
    } finally {
      for (const dispose of harness.disposeCallbacks) dispose();
      await new Promise((resolve) => setTimeout(resolve, 15));
      harness.db.close();
    }
  });

  it("registers every RPC contract handler and passes read/write smoke checks", async () => {
    const harness = createFakeServerHarness();
    plugin(harness.bb);

    try {
      const rpc = harness.registeredRpc;
      assert.deepEqual(
        Object.keys(rpc).sort(),
        Object.keys(harborRpcContract).sort(),
      );

      const bootstrap = (await rpc.getSidebarBootstrap?.({})) as {
        appearance: {
          palettePreset: string;
          sidebarTextSize: string;
          sidebarRowLayout: Record<string, unknown>;
        };
        nestMigration: { sourceFound: boolean; showTip: boolean };
        agentAccess: { tier: string };
        groups: { groups: { id: string; name: string }[]; assignment: Record<string, string> };
        order: { revision: number; projects: Record<string, unknown> };
        viewPreferences: { projectSort: string; sidebarMode: string };
        features: { features: unknown[] };
        presets: { presets: unknown[] };
      };
      assert.equal(bootstrap.appearance.palettePreset, "Default");
      assert.equal(bootstrap.appearance.sidebarTextSize, "default");
      assert.deepEqual(bootstrap.appearance.sidebarRowLayout, {});

      assert.equal(bootstrap.nestMigration.sourceFound, false);
      assert.equal(bootstrap.nestMigration.showTip, false);
      assert.deepEqual(await rpc.nestMigration?.({ action: "dismissTip" }), { ok: true });

      const updatedAppearance = (await rpc.setAppearance?.({
        palettePreset: "High contrast",
        sidebarTextSize: "compact",
      })) as {
        palettePreset: string;
        sidebarTextSize: string;
        sidebarRowLayout: Record<string, unknown>;
      };
      assert.equal(updatedAppearance.palettePreset, "High contrast");
      assert.equal(updatedAppearance.sidebarTextSize, "compact");

      assert.deepEqual(await rpc.agentAccess?.({ action: "get" }), { tier: "read-only" });
      assert.deepEqual(await rpc.agentAccess?.({ action: "set", tier: "full" }), { tier: "full" });

      assert.deepEqual(bootstrap.groups.groups, []);
      assert.deepEqual(bootstrap.groups.assignment, {});

      const createdGroup = (await rpc.mutateGroup?.({ action: "create", name: "Core" })) as {
        group?: { id: string; name: string };
      };
      assert.equal(createdGroup.group?.name, "Core");

      const afterGroups = (await rpc.getSidebarBootstrap?.({ scopes: ["groups"] })) as {
        groups: { groups: { id: string; name: string }[] };
      };
      assert.equal(afterGroups.groups.groups.length, 1);
      assert.equal(afterGroups.groups.groups[0]?.name, "Core");

      assert.equal(bootstrap.order.revision, 0);
      assert.deepEqual(bootstrap.order.projects, {});

      assert.equal(bootstrap.viewPreferences.projectSort, "manual");
      assert.equal(bootstrap.viewPreferences.sidebarMode, "threads");

      const workspaceState = (await rpc.getWorkspaceState?.({})) as {
        paths: { environments: Record<string, unknown>; projects: Record<string, unknown> };
      };
      assert.deepEqual(workspaceState.paths.environments, {});
      assert.deepEqual(workspaceState.paths.projects, {});

      assert.deepEqual(bootstrap.features.features, []);

      // Settle + unsnooze preserves settled state; thread.deleted cleans up row.
      const settled = (await rpc.mutateThreadLifecycle?.({
        action: "settle",
        threadId: "thr_smoke_1",
      })) as {
        ok: boolean;
        archived: boolean;
      };
      assert.deepEqual(settled, { ok: true, archived: true });
      assert.deepEqual(harness.archivedCalls, ["thr_smoke_1"]);

      await rpc.mutateThreadLifecycle?.({ action: "unsnooze", threadId: "thr_smoke_1" });
      const lifecycleBoot = (await rpc.getSidebarBootstrap?.({ scopes: ["lifecycle"] })) as {
        lifecycle: { rows: { threadId: string; settledAt: number | null }[] };
      };
      assert.equal(lifecycleBoot.lifecycle.rows.length, 1);
      assert.ok(lifecycleBoot.lifecycle.rows[0]?.settledAt !== null);

      for (const onDeleted of harness.eventHandlers.get("thread.deleted") ?? []) {
        onDeleted({ thread: { id: "thr_smoke_1" } });
      }
      const afterDelete = (await rpc.getSidebarBootstrap?.({ scopes: ["lifecycle"] })) as {
        lifecycle: { rows: unknown[] };
      };
      assert.equal(afterDelete.lifecycle.rows.length, 0);

      assert.deepEqual(bootstrap.presets.presets, []);

      const savedPreset = (await rpc.mutateSidebarPreset?.({
        action: "save",
        name: "Smoke Focus",
        description: "Clean test layout",
        snapshot: {
          sidebarMode: "focus",
          blocks: {
            sidebarTextSize: updatedAppearance.sidebarTextSize,
            sidebarRowLayout: {
              top: ["pin", "title:truncate", "spacer", "time:smart"],
              middle: [],
              bottom: [],
              hidden: ["status:dot"],
              keep: [],
            },
            sidebarSectionLayout: {
              top: ["pinned:active-group"],
              before: [],
              after: ["snoozed"],
              bottom: [],
              hidden: [
                "featuresSwitch:auto",
                "groupTabs:always",
                "working",
                "settled",
                "modeSwitcher:compact",
              ],
            },
            worktreeLabel: "alias-over-branch",
            defaultChildExpansion: "collapsed",
            showQuickActions: false,
            featureRowShowRepoCount: false,
            featureRowShowNewThread: false,
            featureRowShowHub: false,
            featureRowShowDisclosure: false,
            worktreeGrouping: "flat",
            showBulkSelectButton: false,
            showGroupManageButton: false,
            hideAllGroupTabWhenGrouped: true,
            headerWorkspaceTabs: "off",
            enableHoverPreview: false,
            showGroupHeaders: false,
            groupShowIcon: false,
            groupShowRollup: false,
            projectBadgeDisplay: "off",
            projectShowRollup: false,
            projectShowQuickActions: false,
            showInactiveWorktrees: false,
            showFeatureLinkRow: false,
            workspaceRowLayout: "single-line",
            workspaceMetaAlign: "right",
            workspaceGlyphMode: "merged",
            workspaceActionsVisibility: "off",
            workspaceHostScope: "always",
            workspaceHostStyle: "label",
            workspaceShowBranch: false,
            workspaceShowThreadCount: false,
            workspaceShowPullRequest: false,
            workspaceShowDiff: false,
            workspaceShowLastActive: false,
            workspaceShowConflict: false,
            diffDisplayMode: "compact",
            dedupeWorktreeRows: false,
          },
          viewOrder: null,
        },
      })) as { preset: { id: string; name: string }; presets: unknown[] };
      assert.equal(savedPreset.preset.name, "Smoke Focus");
      assert.equal(savedPreset.presets.length, 1);

      const renamedPreset = (await rpc.mutateSidebarPreset?.({
        action: "rename",
        id: savedPreset.preset.id,
        name: "Smoke Focus 2",
      })) as { preset: { id: string; name: string }; presets: unknown[] };
      assert.equal(renamedPreset.preset.name, "Smoke Focus 2");

      const deletedPreset = (await rpc.mutateSidebarPreset?.({
        action: "delete",
        id: savedPreset.preset.id,
      })) as { presets: unknown[] };
      assert.equal(deletedPreset.presets.length, 0);

      const cli = harness.getCliSpec();
      assert.ok(cli);
      assert.equal(cli.name, "harbor");
      const status = cli.run(["status", "--json"]);
      assert.equal(status.exitCode, 0);
      const parsedCli = JSON.parse(status.stdout) as { tier: string; tools: string[] };
      assert.equal(parsedCli.tier, "full");
      assert.equal(parsedCli.tools.length, 14);
      assert.deepEqual(
        harness.registeredServices.map((entry) => entry.name),
        ["prime-features", "prime-captain", "prime-sidebar-index"],
      );
    } finally {
      for (const dispose of harness.disposeCallbacks) dispose();
      await new Promise((resolve) => setTimeout(resolve, 15));
      harness.db.close();
    }
  });
});
