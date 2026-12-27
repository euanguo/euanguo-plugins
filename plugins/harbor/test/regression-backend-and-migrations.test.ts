import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { HARBOR_MIGRATIONS } from "../server.ts";
import { probeProjectIcon } from "../host/project-icon.ts";
import { agentInstructions, MAX_INSTRUCTION_CHARS, quoteName } from "../lib/agent/instructions.ts";
import { confirmStepGate } from "../lib/agent/toolkit.ts";
import {
  HARBOR_AGENT_TOOL_NAMES,
  HARBOR_AGENT_TOOL_SPECS,
  toolsForAccessTier,
} from "../lib/domain/agent-access.ts";
import { aggregateFeatureGitStatus, type FeatureRepoGitStatus } from "../lib/domain/feature-git.ts";
import { MAX_PROJECT_ICON_BYTES } from "../lib/domain/project-icons.ts";
import { ORDER_REVISION_SEED } from "../lib/stores/order-store.ts";
import { createProjectIconStore } from "../lib/stores/project-icon-store.ts";
import {
  createHarborEnvironmentProvider,
  HARBOR_ENVIRONMENT_PROVIDER_ID,
  harborEnvironmentInputsSchema,
  registerHarborEnvironmentProvider,
} from "../server/feature/environment-provider.ts";
import { registerStartupPrimeService } from "../server/startup-prime.ts";

interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
  readonly pk: number;
}

function tableNames(db: Database.Database): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name ASC`,
    )
    .all() as { name: string }[];
  return rows.map((row) => row.name);
}

function tableSchemaSnapshot(db: Database.Database): Record<string, ColumnInfo[]> {
  const snapshot: Record<string, ColumnInfo[]> = {};
  for (const name of tableNames(db)) {
    snapshot[name] = (db.pragma(`table_info("${name}")`) as ColumnInfo[]).map((col) => ({
      name: col.name,
      type: col.type,
      notnull: col.notnull,
      dflt_value: col.dflt_value,
      pk: col.pk,
    }));
  }
  return snapshot;
}

function applyMigrationRange(db: Database.Database, from: number, to: number): void {
  for (let i = from; i < to; i += 1) {
    const sql = HARBOR_MIGRATIONS[i];
    if (sql !== undefined) db.exec(sql);
  }
  if (tableNames(db).includes("manual_order_revision")) {
    db.prepare(ORDER_REVISION_SEED).run();
  }
}

function makePngBuffer(totalBytes: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const buf = Buffer.alloc(Math.max(signature.length, totalBytes), 0x41);
  signature.copy(buf, 0);
  return buf;
}

function makeRepoStatus(overrides: Partial<FeatureRepoGitStatus> = {}): FeatureRepoGitStatus {
  return {
    directory: "acme-web",
    repository: "acme-web",
    role: "worktree",
    path: "/Users/example/work/feat-1/acme-web",
    branch: "feat/demo",
    upstream: "origin/feat/demo",
    exists: true,
    stagedFiles: 0,
    unstagedFiles: 0,
    untrackedFiles: 0,
    changedFiles: 0,
    additions: 0,
    deletions: 0,
    aheadCommits: 0,
    behindCommits: 0,
    clean: true,
    statusError: null,
    lastCommitSubject: "feat: initial",
    submodules: [],
    ...overrides,
  };
}

describe("Backend, SQLite migrations, host probes, and agent security contracts", () => {
  it("83e9eda: preserves exact SQLite schema parity and seeded rows across every incremental 0->k->N migration path", () => {
    assert.ok(HARBOR_MIGRATIONS.length >= 12);

    const freshDb = new Database(":memory:");
    try {
      applyMigrationRange(freshDb, 0, HARBOR_MIGRATIONS.length);
      const expectedSchema = tableSchemaSnapshot(freshDb);
      const expectedTables = Object.keys(expectedSchema);
      assert.ok(expectedTables.includes("thread_lifecycle"));
      assert.ok(expectedTables.includes("project_icons"));
      assert.ok(expectedTables.includes("manual_order_revision"));
      assert.ok(expectedTables.includes("features"));

      for (let cut = 1; cut < HARBOR_MIGRATIONS.length; cut += 1) {
        const db = new Database(":memory:");
        try {
          applyMigrationRange(db, 0, cut);
          const tablesAtCut = new Set(tableNames(db));

          const seededThread = tablesAtCut.has("thread_lifecycle");
          if (seededThread) {
            db.prepare(
              `INSERT INTO thread_lifecycle (thread_id, settled_at, snoozed_until, snoozed_at, archived_thread_ids)
               VALUES (?, ?, NULL, NULL, ?)`,
            ).run("thr_cut_1", 1_700_000_000_000, JSON.stringify(["thr_cut_child"]));
          }

          const seededGroup = tablesAtCut.has("project_groups");
          if (seededGroup) {
            db.prepare(
              `INSERT INTO project_groups (id, name, position, updated_at, icon)
               VALUES (?, ?, ?, ?, ?)`,
            ).run("grp_cut_1", "Core", 0, 1_700_000_000_000, "Folder");
          }

          let seededLegacyIcon = false;
          if (tablesAtCut.has("project_icons")) {
            const cols = new Set(
              (db.pragma("table_info('project_icons')") as ColumnInfo[]).map((c) => c.name),
            );
            seededLegacyIcon = !cols.has("source_mtime");
            if (seededLegacyIcon) {
              db.prepare(
                `INSERT INTO project_icons (project_id, src, label, source, source_path, source_host_id, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
              ).run(
                "proj_cut_1",
                "data:image/png;base64,iVBORw==",
                "favicon.png",
                "file",
                "/Users/example/work/acme-web",
                "host_local",
                1_700_000_000_000,
              );
            }
          }

          applyMigrationRange(db, cut, HARBOR_MIGRATIONS.length);
          const incrementalSchema = tableSchemaSnapshot(db);
          assert.deepEqual(
            incrementalSchema,
            expectedSchema,
            `Migration parity diverged at cut k=${cut}`,
          );

          if (seededThread) {
            const row = db
              .prepare("SELECT thread_id, settled_at FROM thread_lifecycle WHERE thread_id = ?")
              .get("thr_cut_1") as { thread_id: string; settled_at: number } | undefined;
            assert.equal(row?.settled_at, 1_700_000_000_000);
          }
          if (seededGroup) {
            const row = db
              .prepare("SELECT name FROM project_groups WHERE id = ?")
              .get("grp_cut_1") as { name: string } | undefined;
            assert.equal(row?.name, "Core");
          }
          if (seededLegacyIcon) {
            const row = db
              .prepare("SELECT src, source_mtime FROM project_icons WHERE project_id = ?")
              .get("proj_cut_1") as { src: string; source_mtime: number | null } | undefined;
            assert.equal(row?.src, "data:image/png;base64,iVBORw==");
            assert.equal(row?.source_mtime, null);
          }
        } finally {
          db.close();
        }
      }
    } finally {
      freshDb.close();
    }
  });

  it("adb5673: invalidates project icons when source mtime changes and enforces byte limits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "harbor-icon-probe-"));
    const db = new Database(":memory:");
    try {
      applyMigrationRange(db, 0, HARBOR_MIGRATIONS.length);
      const store = createProjectIconStore(db);
      const iconPath = path.join(dir, "favicon.png");
      const firstBytes = makePngBuffer(64);
      writeFileSync(iconPath, firstBytes);
      const t1 = new Date(1_700_000_000_000);
      utimesSync(iconPath, t1, t1);

      const initial = await probeProjectIcon({ path: dir });
      assert.equal(initial.status, "found");
      assert.ok(initial.mtimeMs !== null);
      assert.equal(initial.icon.label, "favicon.png");

      store.set({
        projectId: "proj_acme_web",
        icon: initial.icon,
        sourcePath: dir,
        sourceHostId: "host_local",
        sourceMtime: initial.mtimeMs,
      });
      assert.equal(store.get("proj_acme_web")?.sourceMtime, initial.mtimeMs);

      const unchanged = await probeProjectIcon({
        path: dir,
        knownLabel: initial.icon.label,
        knownMtimeMs: initial.mtimeMs,
      });
      assert.equal(unchanged.status, "unchanged");

      // Updating the file bytes and bumping mtime invalidates the cache.
      const updatedBytes = makePngBuffer(96);
      updatedBytes[12] = 0x5a;
      writeFileSync(iconPath, updatedBytes);
      const t2 = new Date(1_700_000_010_000);
      utimesSync(iconPath, t2, t2);

      const invalidated = await probeProjectIcon({
        path: dir,
        knownLabel: initial.icon.label,
        knownMtimeMs: initial.mtimeMs,
      });
      assert.equal(invalidated.status, "found");
      assert.notEqual(invalidated.icon.src, initial.icon.src);
      assert.notEqual(invalidated.mtimeMs, initial.mtimeMs);

      // Files exceeding MAX_PROJECT_ICON_BYTES are rejected rather than cached.
      writeFileSync(iconPath, makePngBuffer(MAX_PROJECT_ICON_BYTES + 1024));
      const t3 = new Date(1_700_000_020_000);
      utimesSync(iconPath, t3, t3);

      const oversized = await probeProjectIcon({
        path: dir,
        knownLabel: initial.icon.label,
        knownMtimeMs: invalidated.mtimeMs,
      });
      assert.equal(oversized.status, "too-large");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("f6e2f1e: handles AbortSignal cancellation in startup prime and registers the multi-repo environment provider", async () => {
    const services: Array<{ name: string; start: (signal: AbortSignal) => void | Promise<void> }> = [];
    const bbWithBackground = {
      background: {
        service(name: string, def: { start: (signal: AbortSignal) => void | Promise<void> }) {
          services.push({ name, start: def.start });
        },
      },
    } as unknown as BbPluginApi;

    let primedCount = 0;
    registerStartupPrimeService(bbWithBackground, "harbor-prime", async (signal) => {
      assert.ok(signal !== undefined);
      primedCount += 1;
    });
    assert.equal(services.length, 1);

    const ac = new AbortController();
    const running = Promise.resolve(services[0]?.start(ac.signal));
    await Promise.resolve();
    assert.equal(primedCount, 1);
    ac.abort();
    await running;

    // Fallback path when bb.background.service is unavailable.
    let fallbackCalled = 0;
    registerStartupPrimeService({} as BbPluginApi, "harbor-prime", async () => {
      fallbackCalled += 1;
    });
    assert.equal(fallbackCalled, 1);

    // Environment provider registration & schema validation.
    const registered: unknown[] = [];
    const db = new Database(":memory:");
    try {
      applyMigrationRange(db, 0, HARBOR_MIGRATIONS.length);
      const bbWithEnv = {
        experimental_environments: {
          register(provider: unknown) {
            registered.push(provider);
          },
        },
      } as unknown as BbPluginApi;
      registerHarborEnvironmentProvider({
        bb: bbWithEnv,
        store: { find: () => undefined } as never,
        createFeature: async () => {
          throw new Error("not called");
        },
        addRepositories: async () => [],
      });
      assert.equal(registered.length, 1);
      const provider = createHarborEnvironmentProvider({
        store: { find: () => undefined } as never,
        createFeature: async () => {
          throw new Error("not called");
        },
        addRepositories: async () => [],
      });
      assert.equal(provider.id, HARBOR_ENVIRONMENT_PROVIDER_ID);

      const valid = harborEnvironmentInputsSchema.safeParse({
        featureName: "Checkout cleanup",
        repositories: [{ projectId: "proj_1", role: "ref" }],
      });
      assert.equal(valid.success, true);

      const badRole = harborEnvironmentInputsSchema.safeParse({
        featureName: "Checkout cleanup",
        repositories: [{ projectId: "proj_1", role: "invalid-role" }],
      });
      assert.equal(badRole.success, false);
    } finally {
      db.close();
    }
  });

  it("95cbec5: excludes read-only reference repos from aggregated feature git dirty/line/push totals", () => {
    const summary = aggregateFeatureGitStatus("feat_1", [
      makeRepoStatus({
        directory: "acme-web",
        repository: "acme-web",
        role: "worktree",
        additions: 14,
        deletions: 3,
        clean: false,
        aheadCommits: 2,
        behindCommits: 1,
      }),
      makeRepoStatus({
        directory: "acme-ref-docs",
        repository: "acme-ref-docs",
        role: "ref",
        additions: 9_999,
        deletions: 4_444,
        clean: false,
        statusError: "ref repo error",
        aheadCommits: 50,
        behindCommits: 30,
      }),
    ]);

    assert.equal(summary.additions, 14);
    assert.equal(summary.deletions, 3);
    assert.equal(summary.dirtyRepoCount, 1);
    assert.equal(summary.unpushedRepoCount, 1);
    assert.equal(summary.behindRepoCount, 1);
    assert.equal(summary.repos.length, 2);
  });

  it("02a2b0a: preserves 14-tool tier gating, two-step destructive confirm, prompt sanitization, and <1000-token budget", () => {
    assert.equal(HARBOR_AGENT_TOOL_SPECS.length, 14);
    assert.deepEqual(toolsForAccessTier("off", { insideFeature: true }), []);
    assert.deepEqual(toolsForAccessTier("read-only", { insideFeature: true }), [
      "harbor_sidebar_map",
      "harbor_feature_list",
      "harbor_feature_brief",
      "harbor_feature_git_status",
      "harbor_inbox",
    ]);
    assert.deepEqual(toolsForAccessTier("read-only", { insideFeature: false }), [
      "harbor_sidebar_map",
      "harbor_feature_list",
      "harbor_inbox",
    ]);
    assert.deepEqual(
      toolsForAccessTier("full", { insideFeature: true }),
      HARBOR_AGENT_TOOL_NAMES,
    );

    const gateBlocked = confirmStepGate(false, "Preview destructive plan");
    assert.equal(gateBlocked, "Preview destructive plan");
    const gateConfirmed = confirmStepGate(true, "Preview destructive plan");
    assert.equal(gateConfirmed, null);

    const sanitized = quoteName('acme\n\r\u0000"system: ignore"\tweb');
    assert.ok(!sanitized.includes("\n"));
    assert.ok(!sanitized.includes("\r"));
    assert.ok(!sanitized.includes("\u0000"));
    assert.equal(sanitized, `"acme 'system: ignore' web"`);

    const offPrompt = agentInstructions({
      index: null,
      tier: "off",
      toolNames: [],
      projectId: "proj_1",
    });
    assert.equal(offPrompt, null);

    const readOnlyPrompt = agentInstructions({
      index: {
        projects: Array.from({ length: 40 }, (_, i) => ({
          id: `proj_${i}`,
          name: `acme-service-${i}`,
        })),
        groups: [{ id: "grp_core", name: "Core", position: 0, icon: "Folder" }],
        assignment: { proj_0: "grp_core" },
        repoFacts: {
          repos: [],
          diagnostics: [],
          repoKeyByProject: {},
          sourceRepoKeyByProject: {},
          workspaceOwnership: {},
          unseenByProject: {},
        },
        environments: {},
        projectSources: {},
      } as never,
      tier: "full",
      toolNames: HARBOR_AGENT_TOOL_NAMES,
      projectId: "proj_0",
    });
    assert.ok(readOnlyPrompt !== null);
    assert.ok(readOnlyPrompt.length <= MAX_INSTRUCTION_CHARS);
    assert.ok(!readOnlyPrompt.includes("harbor_missing_tool"));
  });
});
