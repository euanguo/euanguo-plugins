import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { DEFAULT_GLOBAL_POLICY, GlobalPolicySchema } from "../lib/policy.ts";
import type { WorkflowHostPort } from "../kernel/ports.ts";
import { createWorkflowServerRuntime, type WorkflowServerRuntime } from "../server.ts";
import {
  createFakeHost, createFakeSkills, createFakeThreads, createHashPort, createVirtualClock } from "./support/kernel-fakes.ts";
import { agent, graph } from "./support/fixtures.ts";

/**
 * The live-catalog and policy-scope surfaces the UI depends on: `catalog.list`,
 * `policy.detect_gates`, the global arm of `policy.update`, and a project-scoped
 * `preset.validate`. Every case runs against the real runtime, real SQLite, and
 * the real host gate detector; only the BB SDK catalog is faked.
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

interface MockState {
  readonly db: DatabaseSync;
  rpcHandlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>;
  cli: { run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }> } | null;
  readonly tools: Map<string, { execute(params: unknown, ctx: unknown): unknown | Promise<unknown> }>;
  readonly pings: { channel: string; payload: unknown }[];
}

function createMockBb(dataDir: string, sdk?: unknown): { bb: BbPluginApi; state: MockState } {
  const db = new DatabaseSync(":memory:");
  const state: MockState = { db, rpcHandlers: {}, cli: null, tools: new Map(), pings: [] };
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: readonly string[]) => {
        for (const statement of statements) db.exec(statement);
      },
      experimental_directory: () => dataDir },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish: (channel: string, payload: unknown) => { state.pings.push({ channel, payload }); } },
    rpc: {
      register: (_contract: unknown, handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>) => {
        state.rpcHandlers = handlers;
      } },
    cli: { register: (registration: { run(argv: string[], ctx: unknown): Promise<{ exitCode: number; stdout?: string; stderr?: string }> }) => { state.cli = registration; } },
    agents: {
      configure: () => undefined,
      registerTool: (tool: { name: string; execute(params: unknown, ctx: unknown): unknown | Promise<unknown> }) => {
        state.tools.set(tool.name, tool);
      } },
    events: { on: () => undefined },
    onDispose: () => undefined,
    ...(sdk === undefined ? {} : { sdk }) };
  return { bb: bb as unknown as BbPluginApi, state };
}

interface CatalogSdkFixture {
  readonly projects?: readonly unknown[];
  readonly environments?: readonly unknown[];
  readonly hosts?: readonly unknown[];
  readonly providers?: readonly unknown[];
  readonly models?: Record<string, unknown>;
  readonly skills?: readonly unknown[];
}

function catalogSdk(fixture: CatalogSdkFixture = {}) {
  return {
    projects: { list: async () => fixture.projects ?? [] },
    environments: { list: async () => fixture.environments ?? [] },
    hosts: { list: async () => fixture.hosts ?? [] },
    providers: {
      list: async () => fixture.providers ?? [],
      models: async (args: { providerId: string }) => fixture.models?.[args.providerId] ?? { models: [] } },
    skills: { list: async () => ({ skills: fixture.skills ?? [] }) } };
}

function openspecChanges(changes: readonly { id: string; archived: boolean }[]) {
  return changes.map((change) => ({
    id: change.id,
    path: `/repos/acme-app/openspec/changes/${change.id}`,
    archived: change.archived,
    hasProposal: true, hasDesign: false, hasTasks: true, specFiles: [],
    tasks: { total: 2, completed: 0, open: 2 } }));
}

function createRuntime(options: {
  readonly sdk?: unknown;
  readonly openspec?: readonly { id: string; archived: boolean }[];
  /** Start from the `host_unresolved` sentinel instead of a named host. */
  readonly resolveHost?: boolean;
} = {}): { state: MockState; runtime: WorkflowServerRuntime; dataDir: string } {
  const dataDir = tempDir("wh-catalog-");
  const { bb, state } = createMockBb(dataDir, options.sdk);
  const clock = createVirtualClock();
  const fake = createFakeHost(clock);
  const host: WorkflowHostPort = {
    ...fake,
    detectProjectGates: async (input) => detectProjectGates(input),
    openspecOp: async (input) => {
      if (input.op !== "list" || options.openspec === undefined) {
        return { ok: true, op: input.op, archivedPath: null };
      }
      return { ok: true, op: "list", archivedPath: null, changes: openspecChanges(options.openspec) };
    } };
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, db: state.db as never, host,
    threads: createFakeThreads(), skills: createFakeSkills(), clock,
    hash: createHashPort(), startupReconcileDelayMs: 0,
    defaultHostId: "host_sample0001" });
  return { state, runtime, dataDir };
}

const readCaller = { kind: "rpc" as const, callerVerifiedUi: false, projectId: "proj_sample0001" };
const verifiedActionCaller = { kind: "rpc" as const, callerVerifiedUi: true };
const toolCtx = { threadId: "thr_sample0100", projectId: "proj_sample0001", signal: new AbortController().signal };

function toolText(result: unknown): string {
  const record = result as { content?: { type?: string; text?: string }[] };
  return (record.content ?? []).map((part) => part.text ?? "").join("");
}

describe("catalog.list", () => {
  it("returns live projects with usable environments, providers with reasoning levels, and deduped skills", async () => {
    const { runtime, state } = createRuntime({
      sdk: catalogSdk({
        projects: [{
          id: "proj_sample0001", name: "acme-app",
          sources: [{ id: "src_1", projectId: "proj_sample0001", hostId: "host_sample0001", path: "/repos/acme-app", isDefault: true, createdAt: 1 }] }],
        environments: [
          { id: "env_primary", projectId: "proj_sample0001", name: "main", path: "/repos/acme-app", hostId: "host_sample0001", baseBranch: "main", status: "ready" },
          { id: "env_broken", projectId: "proj_sample0001", name: "broken", path: null, hostId: "host_sample0001", baseBranch: null, status: "error" } ],
        hosts: [{ id: "host_idle0001", lifecycle: { phase: "idle" } }, { id: "host_sample0001", lifecycle: { phase: "active" } }],
        providers: [
          { id: "pi", displayName: "Pi", available: true },
          { id: "offline", displayName: "Offline", available: false } ],
        models: {
          pi: { models: [{ model: "deepseek-v9", displayName: "DeepSeek V9", isDefault: true, defaultReasoningEffort: "max", supportedReasoningEfforts: [{ reasoningEffort: "max" }, { value: "high" }, "low"] }] } },
        skills: [
          { name: "oil-frontend", description: "frontend work" },
          { name: "poteto-mode", description: "orchestrator" },
          { name: "oil-frontend", description: "duplicate row" },
          { name: "plugin:arena", description: "orchestrator" } ] }) });
    const result = await runtime.executeAction("catalog.list", {}, readCaller) as {
      projects: { id: string; defaultPath: string | null; defaultHostId: string | null; environments: { id: string; name: string; baseBranch: string | null }[] }[];
      providers: { id: string; available: boolean; models: { model: string; reasoningLevels: string[]; defaultReasoningLevel: string | null }[] }[];
      skills: { name: string; isClassB: boolean }[];
      openspecChanges: string[];
    };

    assert.equal(result.projects.length, 1);
    assert.equal(result.projects[0]?.defaultPath, "/repos/acme-app");
    assert.equal(result.projects[0]?.defaultHostId, "host_sample0001");
    assert.deepEqual(result.projects[0]?.environments.map((env) => env.id), ["env_primary"]);
    assert.equal(result.projects[0]?.environments[0]?.baseBranch, "main");

    const pi = result.providers.find((provider) => provider.id === "pi");
    assert.equal(pi?.available, true);
    assert.deepEqual(pi?.models[0]?.reasoningLevels, ["max", "high", "low"]);
    assert.equal(pi?.models[0]?.defaultReasoningLevel, "max");
    assert.deepEqual(result.providers.find((provider) => provider.id === "offline")?.models, []);

    assert.deepEqual(result.skills.map((skill) => skill.name).sort(), ["oil-frontend", "plugin:arena", "poteto-mode"]);
    assert.equal(result.skills.find((skill) => skill.name === "poteto-mode")?.isClassB, true);
    assert.equal(result.skills.find((skill) => skill.name === "plugin:arena")?.isClassB, true);
    assert.equal(result.skills.find((skill) => skill.name === "oil-frontend")?.isClassB, false);
    assert.deepEqual(result.openspecChanges, []);
    // The RPC output schema is strict: the pickers would silently lose data if
    // the payload grew a field the contract does not declare.
    WORKFLOW_ACTIONS["catalog.list"].output.parse(result);

    runtime.dispose();
    state.db.close();
  });

  it("lists only active OpenSpec changes when the host can answer and nothing when it cannot", async () => {
    const withOpenspec = createRuntime({
      sdk: catalogSdk({ projects: [{ id: "proj_sample0001", name: "acme-app", sources: [] }] }),
      openspec: [{ id: "add-billing-export", archived: false }, { id: "old-change", archived: true }] });
    const listed = await withOpenspec.runtime.executeAction(
      "catalog.list",
      { repoPath: "/repos/acme-app", includeModels: false, includeSkills: false, includeOpenSpec: true },
      readCaller,
    ) as { openspecChanges: string[] };
    assert.deepEqual(listed.openspecChanges, ["add-billing-export"]);
    withOpenspec.runtime.dispose();
    withOpenspec.state.db.close();

    const degraded = createRuntime();
    const empty = await degraded.runtime.executeAction("catalog.list", {}, readCaller) as {
      projects: unknown[]; providers: unknown[]; skills: unknown[]; openspecChanges: unknown[];
    };
    assert.deepEqual(empty, { projects: [], providers: [], skills: [], openspecChanges: [] });
    degraded.runtime.dispose();
    degraded.state.db.close();
  });
});

describe("host resolution", () => {
  it("resolves the sentinel to the active BB host and honours an explicit host", async () => {
    const { runtime, state } = createRuntime({
      resolveHost: false,
      sdk: catalogSdk({
        hosts: [{ id: "host_idle0001", lifecycle: { phase: "idle" } }, { id: "host_sample0001", lifecycle: { phase: "active" } }],
      }),
    });
    // Without a named host the runtime must discover the active one, not stay
    // on the `host_unresolved` sentinel until a run is created.
    assert.equal(await runtime.activateHost?.(null), "host_sample0001");
    assert.equal(await runtime.activateHost?.("host_other0001"), "host_other0001");
    await runtime.executeAction("catalog.list", {}, readCaller);
    // A read with no hostId keeps the host the session already switched to.
    assert.equal(await runtime.activateHost?.(null), "host_other0001");
    runtime.dispose();
    state.db.close();
  });
});

describe("policy.detect_gates", () => {
  it("maps host-detected gate tiers to their commands and sources", async () => {
    const repo = tempDir("wh-detect-");
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({
      name: "acme-app",
      scripts: { lint: "biome check .", typecheck: "tsc --noEmit", build: "vite build" } }));
    const { runtime, state } = createRuntime();
    const detected = await runtime.executeAction("policy.detect_gates", { repoPath: repo }, readCaller) as {
      fast: string[]; milestone: string[]; holdout: string[]; detectedFrom: string[];
    };
    assert.deepEqual(detected.fast, ["npm run typecheck", "npm run lint"]);
    assert.deepEqual(detected.milestone, ["npm run build"]);
    assert.deepEqual(detected.holdout, []);
    assert.deepEqual(detected.detectedFrom, ["package.json"]);
    WORKFLOW_ACTIONS["policy.detect_gates"].output.parse(detected);

    const empty = await runtime.executeAction("policy.detect_gates", { repoPath: tempDir("wh-empty-") }, readCaller) as {
      fast: string[]; detectedFrom: string[];
    };
    assert.deepEqual(empty.fast, []);
    assert.deepEqual(empty.detectedFrom, []);
    runtime.dispose();
    state.db.close();
  });
});

describe("policy.update", () => {
  const nextGlobal = GlobalPolicySchema.parse({ ...DEFAULT_GLOBAL_POLICY, maxTotalNodes: 12 });

  it("persists a global policy for a verified client RPC and returns the merged floor", async () => {
    const { runtime, state } = createRuntime();
    const result = await runtime.executeAction(
      "policy.update",
      { scope: "global", global: nextGlobal },
      verifiedActionCaller,
    ) as { effective: { maxTotalNodes: number } };
    assert.equal(result.effective.maxTotalNodes, 12);
    assert.deepEqual(runtime.store.getConfigSync("policy:global"), nextGlobal);
    assert.equal(runtime.getGlobalPolicy().maxTotalNodes, 12);
    runtime.dispose();
    state.db.close();
  });

  it("refuses a global update from an agent tool, an unverified RPC, and a managed CLI", async () => {
    const { runtime, state } = createRuntime();

    const tool = state.tools.get("wh_call");
    assert.ok(tool);
    const toolResult = await tool.execute(
      { action: "policy.update", params: { scope: "global", global: nextGlobal } },
      toolCtx,
    ) as { isError?: boolean };
    assert.equal(toolResult.isError, true);
    assert.match(toolText(toolResult), /FORBIDDEN_GLOBAL_POLICY_UPDATE/u);

    await assert.rejects(
      state.rpcHandlers["policyUpdate"]?.({ scope: "global", global: nextGlobal }, {
        experimental_caller: { kind: "plugin", pluginId: "other-plugin" } }),
      /FORBIDDEN_GLOBAL_POLICY_UPDATE/u,
    );

    assert.ok(state.cli);
    const cli = await state.cli.run(
      ["policy", "update", "--params", JSON.stringify({ scope: "global", global: nextGlobal })],
      { threadId: "thr_sample0101", projectId: "proj_sample0001" },
    );
    assert.equal(cli.exitCode, 1);
    assert.match(cli.stderr ?? "", /FORBIDDEN/u);

    assert.equal(runtime.getGlobalPolicy().maxTotalNodes, DEFAULT_GLOBAL_POLICY.maxTotalNodes);
    runtime.dispose();
    state.db.close();
  });

  it("still writes a project overlay and keeps the relaxation guard", async () => {
    const { runtime, state } = createRuntime();
    const tightened = await runtime.executeAction(
      "policy.update",
      { projectId: "proj_sample0001", project: { maxCostUsd: 5 } },
      { kind: "agent_tool", callerVerifiedUi: false },
    ) as { effective: { maxCostUsd: number } };
    assert.equal(tightened.effective.maxCostUsd, 5);

    await assert.rejects(
      runtime.executeAction(
        "policy.update",
        { projectId: "proj_sample0001", project: { maxCostUsd: 100 } },
        { kind: "agent_tool", callerVerifiedUi: false },
      ),
      /FORBIDDEN_POLICY_RELAXATION/u,
    );
    runtime.dispose();
    state.db.close();
  });
});

describe("preset.validate project scope", () => {
  it("proves the graph against the named project's effective policy", async () => {
    const { runtime, state } = createRuntime();
    await runtime.executeAction(
      "policy.update",
      { projectId: "proj_sample0001", project: { maxTotalNodes: 1 } },
      verifiedActionCaller,
    );
    const twoNode = graph(
      [agent("first"), agent("second")],
      [{ from: "first", to: "second", kind: "sequence" }],
      "first",
    );
    const scoped = await runtime.executeAction(
      "preset.validate",
      { graph: twoNode, projectId: "proj_sample0001" },
      { kind: "rpc", callerVerifiedUi: false },
    ) as { ok: boolean; violations: { code: string }[] };
    assert.equal(scoped.ok, false);
    assert.ok(scoped.violations.some((violation) => violation.code.length > 0));

    const unscoped = await runtime.executeAction(
      "preset.validate",
      { graph: twoNode },
      { kind: "rpc", callerVerifiedUi: false },
    ) as { ok: boolean };
    assert.equal(unscoped.ok, true);
    runtime.dispose();
    state.db.close();
  });
});
