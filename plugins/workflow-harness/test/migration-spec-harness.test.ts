import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi, PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { CapabilityProfileSchema } from "../lib/domain-types.ts";
import { ProjectPolicySchema } from "../lib/policy.ts";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { createWorkflowServerRuntime, type WorkflowServerRuntime } from "../server.ts";
import { WorkflowActionError } from "../server/action-router.ts";
import { importSpecHarnessAssets } from "../server/migrate-spec-harness.ts";
import { WORKFLOW_HARNESS_MIGRATIONS } from "../server/migrations.ts";
import { createWorkflowSqliteStore, type SqlDatabaseLike, type WorkflowSqliteStore } from "../server/store-sqlite.ts";
import { createFakeHost, createFakeSkills, createFakeThreads, createHashPort, createVirtualClock } from "./support/kernel-fakes.ts";

/**
 * M3 · legacy asset migration.
 *
 * The fixture mirrors the real `spec-harness` schema: `sh_settings` holds the
 * global stage cascades and anti-goodhart config, `sh_projects` holds the
 * project gate lists, and holdout slots stay as JSON files under
 * `<hostData>/spec-harness/holdouts/<projectKey>/`. The importer must read the
 * DB read-only, honour `dryRun`, and stay idempotent on a second apply.
 */

const roots: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SETTINGS = {
  externalSpecsBaseDir: "/specs/acme-shared",
  cascades: {
    worker: [
      { providerId: "pi", model: "deepseek-v4.1-flash-free", reasoningLevel: "max", enabled: true },
      { providerId: "claude-code", model: "claude-sonnet-4-5", enabled: true },
    ],
    worker_strong: [
      { providerId: "claude-code", model: "claude-sonnet-4-5", enabled: true },
      { providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: false },
    ],
    diff_review: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen", reasoningLevel: "xhigh" }],
    spec_review: [{ providerId: "antigravity-pro", model: "gemini-4-hydrogen", reasoningLevel: "xhigh" }],
    plan: [{ providerId: "pi", model: "deepseek-v4.1-flash-free", reasoningLevel: "not-a-level" }],
    preflight: [{ providerId: "pi", model: "deepseek-v4.1-flash-free" }],
  },
  antiGoodhart: { protectedGlobs: ["docs/generated/**"], enabled: true },
};

const GATES = [{ id: "lint", name: "lint", command: "npm run lint", timeoutSec: 120, required: true, enabled: true }];
const MILESTONE = [{ id: "test", name: "test", command: "npm test", timeoutSec: 300, required: true, enabled: true }];

const PROJECTS = [
  {
    projectKey: "acme-app", bbProjectId: "proj_sample0001",
    config: { fastGates: GATES, milestoneGates: MILESTONE, antiGoodhartOverride: { protectedGlobs: ["src/generated/**"] } },
  },
  {
    projectKey: "sample-portal", bbProjectId: null,
    config: { fastGates: [{ id: "build", name: "build", command: "npm run build", required: false, enabled: true }] },
  },
];

function buildSourceDb(): { dbPath: string; dbDir: string } {
  const dbDir = tempDir("sh-migration-");
  const dbPath = path.join(dbDir, "spec-harness.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE sh_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE sh_projects (project_key TEXT PRIMARY KEY, display_name TEXT NOT NULL, bb_project_id TEXT,
    identity_source TEXT NOT NULL, normalized_remote TEXT, common_dir TEXT, workspace_path TEXT, host_id TEXT,
    config_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
  db.prepare("INSERT INTO sh_settings (id, settings_json, updated_at) VALUES (1, ?, ?)").run(JSON.stringify(SETTINGS), 1);
  const insert = db.prepare(`INSERT INTO sh_projects (project_key, display_name, bb_project_id, identity_source,
    workspace_path, config_json, updated_at) VALUES (?, ?, ?, 'explicit-directory', ?, ?, 1)`);
  for (const project of PROJECTS) {
    insert.run(project.projectKey, project.projectKey, project.bbProjectId, `/repos/${project.projectKey}`, JSON.stringify(project.config));
  }
  db.close();
  const holdDir = path.join(dbDir, "spec-harness", "holdouts", "acme-app");
  mkdirSync(holdDir, { recursive: true });
  writeFileSync(path.join(holdDir, "ho_smoke.json"), JSON.stringify({
    id: "ho_smoke", name: "Contract smoke", description: "", command: "./scripts/holdout-smoke.sh",
    scriptContent: "", timeoutSec: 120, enabled: true, updatedAt: 1,
  }));
  writeFileSync(path.join(holdDir, "ho_scripted.json"), JSON.stringify({
    id: "ho_scripted", name: "Scripted", description: "", command: "bash $HOLDOUT_SCRIPT",
    scriptContent: "set -e\ntrue\n", timeoutSec: 120, enabled: true, updatedAt: 1,
  }));
  return { dbPath, dbDir };
}

function createDestination(): WorkflowSqliteStore {
  const db = new DatabaseSync(":memory:");
  for (const sql of WORKFLOW_HARNESS_MIGRATIONS) db.exec(sql);
  return createWorkflowSqliteStore(db as unknown as SqlDatabaseLike);
}

describe("migration.import_spec_harness · dry run and apply", () => {
  it("is registered as an operator action with the migration CLI path", () => {
    const action = WORKFLOW_ACTIONS["migration.import_spec_harness"];
    assert.equal(action.access, "operator");
    assert.equal(action.cliPath, "workflow-harness migrate-spec-harness");
  });

  it("previews profiles, gates, holdouts, and warnings without writing", () => {
    const { dbPath } = buildSourceDb();
    const store = createDestination();
    const result = importSpecHarnessAssets({ store }, { specHarnessDbPath: dbPath, dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.sourceFound, true);
    assert.deepEqual(result.importedProfiles.map((profile) => profile.id), ["coder_fast", "coder_strong", "reviewer_strong", "planner"]);
    assert.deepEqual(result.importedProfiles[0]?.candidates, ["pi:deepseek-v4.1-flash-free", "claude-code:claude-sonnet-4-5"]);
    assert.deepEqual(result.importedPolicies.map((policy) => policy.projectId), ["proj_sample0001", "sample-portal"]);
    const acme = result.importedPolicies[0];
    assert.deepEqual(acme?.fast, ["npm run lint"]);
    assert.deepEqual(acme?.milestone, ["npm test"]);
    assert.deepEqual(acme?.holdout, ["./scripts/holdout-smoke.sh"]);
    assert.deepEqual(acme?.protectedGlobs, ["docs/generated/**", "src/generated/**"]);
    assert.equal(result.importedHoldoutsCount, 1);
    assert.ok(result.warnings.some((warning) => warning.includes("externalSpecsBaseDir")));
    assert.ok(result.warnings.some((warning) => warning.includes("ho_scripted")));
    assert.ok(result.warnings.some((warning) => warning.includes("optional in spec-harness")));
    assert.equal(store.getConfigSync("broker.profile_ids"), null);
    assert.equal(store.getConfigSync("policy:project:proj_sample0001"), null);
    assert.equal(store.getConfigSync("policy:project:sample-portal"), null);
  });

  it("imports profiles and project policy idempotently on apply", () => {
    const { dbPath } = buildSourceDb();
    const store = createDestination();
    store.setConfigSync("profile:coder_fast", CapabilityProfileSchema.parse({
      id: "coder_fast", label: "Fast coder", modelCascade: [{ providerId: "pi", model: "handwritten-fallback" }], skills: ["simplify"],
    }));
    const first = importSpecHarnessAssets({ store }, { specHarnessDbPath: dbPath, dryRun: false });
    assert.equal(first.dryRun, false);
    const profile = CapabilityProfileSchema.parse(store.getConfigSync("profile:coder_fast"));
    assert.deepEqual(profile.modelCascade.map((entry) => entry.model), [
      "deepseek-v4.1-flash-free", "claude-sonnet-4-5", "handwritten-fallback",
    ]);
    assert.deepEqual(profile.skills, ["simplify"]);
    assert.equal(profile.label, "Fast coder");
    const planner = CapabilityProfileSchema.parse(store.getConfigSync("profile:planner"));
    assert.equal(planner.modelCascade[0]?.reasoningLevel, undefined);
    const ids = store.getConfigSync("broker.profile_ids") as string[];
    assert.ok(ids.includes("coder_fast") && ids.includes("reviewer_strong"));

    const policy = ProjectPolicySchema.parse(store.getConfigSync("policy:project:proj_sample0001"));
    assert.deepEqual(policy.gates?.fast, ["npm run lint"]);
    assert.deepEqual(policy.gates?.milestone, ["npm test"]);
    assert.deepEqual(policy.gates?.holdout, ["./scripts/holdout-smoke.sh"]);
    assert.deepEqual(policy.protectedGlobs, ["docs/generated/**", "src/generated/**"]);
    const portal = ProjectPolicySchema.parse(store.getConfigSync("policy:project:sample-portal"));
    assert.deepEqual(portal.gates?.fast, ["npm run build"]);

    const before = JSON.stringify([store.getConfigSync("profile:coder_fast"), store.getConfigSync("policy:project:proj_sample0001")]);
    importSpecHarnessAssets({ store }, { specHarnessDbPath: dbPath, dryRun: false });
    const current = JSON.stringify([store.getConfigSync("profile:coder_fast"), store.getConfigSync("policy:project:proj_sample0001")]);
    assert.equal(current, before);
  });

  it("filters to one project and reports an unregistered key", () => {
    const { dbPath } = buildSourceDb();
    const store = createDestination();
    const scoped = importSpecHarnessAssets({ store }, { specHarnessDbPath: dbPath, projectKey: "sample-portal", dryRun: true });
    assert.deepEqual(scoped.importedPolicies.map((policy) => policy.projectId), ["sample-portal"]);
    assert.equal(scoped.importedHoldoutsCount, 0);
    const missing = importSpecHarnessAssets({ store }, { specHarnessDbPath: dbPath, projectKey: "acme-missing", dryRun: true });
    assert.deepEqual(missing.importedPolicies, []);
    assert.ok(missing.warnings.some((warning) => warning.includes("acme-missing")));
  });

  it("handles a missing source database gracefully", () => {
    const store = createDestination();
    const result = importSpecHarnessAssets({ store }, { specHarnessDbPath: "/repos/missing/spec-harness.db", dryRun: true });
    assert.equal(result.sourceFound, false);
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.importedProfiles, []);
    assert.equal(result.importedPolicies.length, 0);
    assert.equal(result.importedHoldoutsCount, 0);
    assert.ok(result.warnings.length > 0);
    const blank = importSpecHarnessAssets({ store }, {});
    assert.equal(blank.sourceFound, false);
  });
});

interface MockBbState {
  readonly db: DatabaseSync;
  rpcHandlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>;
  cli: { run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }> } | null;
}

function createMockBb(dataDir: string): { bb: BbPluginApi; state: MockBbState } {
  const db = new DatabaseSync(":memory:");
  const state: MockBbState = { db, rpcHandlers: {}, cli: null };
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => { for (const statement of statements) db.exec(statement); },
      experimental_directory: () => dataDir,
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish() {} },
    rpc: { register: (_contract: unknown, handlers: MockBbState["rpcHandlers"]) => { state.rpcHandlers = handlers; } },
    cli: { register: (registration: NonNullable<MockBbState["cli"]>) => { state.cli = registration; } },
    agents: { configure: (_callback: (ctx: PluginAgentConfigurationContext) => unknown) => undefined, registerTool: () => undefined },
    events: { on: () => undefined },
    onDispose: () => undefined,
  };
  return { bb: bb as unknown as BbPluginApi, state };
}

function createRuntime(): { runtime: WorkflowServerRuntime; state: MockBbState; close: () => void } {
  const dataDir = tempDir("wh-migration-runtime-");
  const { bb, state } = createMockBb(dataDir);
  const clock = createVirtualClock();
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, db: state.db as never, host: createFakeHost(clock), threads: createFakeThreads(),
    skills: createFakeSkills(), clock, hash: createHashPort(), startupReconcileDelayMs: 0,
    defaultHostId: "host_sample0001",
  });
  return {
    runtime, state,
    close: () => { runtime.dispose(); state.db.close(); },
  };
}

describe("migration.import_spec_harness · action and CLI wiring", () => {
  it("refuses a real write from an unverified caller and allows the dry run", async () => {
    const { dbPath } = buildSourceDb();
    const { runtime, close } = createRuntime();
    try {
      const preview = await runtime.executeAction(
        "migration.import_spec_harness", { specHarnessDbPath: dbPath, dryRun: true },
        { kind: "rpc", callerVerifiedUi: false },
      ) as { sourceFound: boolean; dryRun: boolean };
      assert.equal(preview.sourceFound, true);
      assert.equal(preview.dryRun, true);
      await assert.rejects(
        runtime.executeAction("migration.import_spec_harness", { specHarnessDbPath: dbPath, dryRun: false },
          { kind: "rpc", callerVerifiedUi: false }),
        (error: unknown) => error instanceof WorkflowActionError && error.code === "FORBIDDEN_MIGRATION_WRITE",
      );
      await assert.rejects(
        runtime.executeAction("migration.import_spec_harness", { specHarnessDbPath: dbPath, dryRun: false },
          { kind: "agent_tool", callerVerifiedUi: false, threadId: "thr_sample0001" }),
        (error: unknown) => error instanceof WorkflowActionError,
      );
    } finally {
      close();
    }
  });

  it("defaults to a preview and applies only with an explicit write", async () => {
    const { dbPath } = buildSourceDb();
    const { state, close } = createRuntime();
    try {
      assert.ok(state.cli);
      const result = await state.cli.run(
        ["migrate-spec-harness", dbPath, "--project", "acme-app", "--dry-run", "--json"],
        { cwd: "/repos/acme-app" },
      );
      assert.equal(result.exitCode, 0, result.stderr);
      const parsed = JSON.parse(result.stdout ?? "{}") as { sourceFound: boolean; dryRun: boolean; importedPolicies: { projectId: string }[] };
      assert.equal(parsed.sourceFound, true);
      assert.equal(parsed.dryRun, true);
      assert.deepEqual(parsed.importedPolicies.map((policy) => policy.projectId), ["proj_sample0001"]);
      const defaults = await state.cli.run(["migrate-spec-harness", dbPath], { cwd: "/repos/acme-app" });
      assert.equal(defaults.exitCode, 0, defaults.stderr);
      assert.equal((JSON.parse(defaults.stdout ?? "{}") as { dryRun: boolean }).dryRun, true);
      const applied = await state.cli.run(["migrate-spec-harness", dbPath, "--apply", "--json"], { cwd: "/repos/acme-app" });
      assert.equal(applied.exitCode, 0, applied.stderr);
      assert.equal((JSON.parse(applied.stdout ?? "{}") as { dryRun: boolean }).dryRun, false);
      const blocked = await state.cli.run(["migrate-spec-harness", dbPath, "--dry-run"], {
        threadId: "thr_sample0001", cwd: "/repos/acme-app",
      });
      assert.equal(blocked.exitCode, 1);
      assert.match(blocked.stderr ?? "", /FORBIDDEN_AGENT_CLI_MUTATION/u);
    } finally {
      close();
    }
  });
});
