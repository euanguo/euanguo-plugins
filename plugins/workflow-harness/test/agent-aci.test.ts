import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { detectProjectGates } from "../host/gates/gate-runner.ts";
import { createNodePackStore } from "../server/node-pack-store.ts";
import { createPresetStore } from "../server/preset-store.ts";
import { createWorkflowMentionProvider } from "../server/mention-provider.ts";
import { spillPayload } from "../server/agent-format.ts";
import { createWorkflowServerRuntime, type WorkflowServerRuntime } from "../server.ts";
import type { SkillResolutionRequest, WorkflowHostPort, WorkflowSkillPort } from "../kernel/ports.ts";
import { createFakeHost, createFakeSkills, createFakeThreads, createHashPort, createVirtualClock } from "./support/kernel-fakes.ts";

/**
 * Agent-first ACI contract: 3 task-level operator tools, compact TOON/plain
 * text, spill-to-file handles, catalog slicing, auto-bound caller context, and
 * the slimmed operator skill.
 */

const roots: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

interface RegisteredTool {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: { safeParse(value: unknown): { success: boolean } };
  execute(params: unknown, ctx: unknown): unknown | Promise<unknown>;
}
interface MockState {
  readonly db: DatabaseSync;
  readonly tools: Map<string, RegisteredTool>;
  rpcHandlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>;
  readonly mentions: PluginMentionProviderRegistration[];
}
function createMockBb(dataDir: string, sdk?: unknown): { bb: BbPluginApi; state: MockState } {
  const db = new DatabaseSync(":memory:");
  const state: MockState = { db, tools: new Map(), rpcHandlers: {}, mentions: [] };
  const bb = {
    storage: { database: () => db, migrate: (_db: unknown, statements: readonly string[]) => { for (const statement of statements) db.exec(statement); }, experimental_directory: () => dataDir },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    realtime: { publish() {} },
    rpc: { register: (_contract: unknown, handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>>) => { state.rpcHandlers = handlers; } },
    cli: { register() {} },
    agents: {
      configure() {},
      registerTool: (tool: RegisteredTool) => { state.tools.set(tool.name, tool); },
    },
    events: { on() {} },
    ui: { registerMentionProvider: (provider: PluginMentionProviderRegistration) => { state.mentions.push(provider); } },
    onDispose() {},
    ...(sdk === undefined ? {} : { sdk }),
  };
  return { bb: bb as unknown as BbPluginApi, state };
}

type CallCounts = Record<string, number>;
function createCatalogSdk(): { sdk: unknown; calls: CallCounts } {
  const calls: CallCounts = {};
  const bump = (key: string) => { calls[key] = (calls[key] ?? 0) + 1; };
  const projects = [
    { id: "proj_sample0001", name: "acme-app", sources: [{ hostId: "host_sample0001", path: "/repos/acme-app", isDefault: true }] },
    { id: "proj_sample0002", name: "other-app", sources: [{ hostId: "host_sample0001", path: "/repos/other-app", isDefault: true }] },
  ];
  const environments = [
    { id: "env_sample0001", projectId: "proj_sample0001", name: "main", path: "/repos/acme-app", hostId: "host_sample0001", baseBranch: "main", status: "ready" },
  ];
  const hosts = [{ id: "host_sample0001", lifecycle: { phase: "active" } }];
  const providers = [{ id: "pi", displayName: "Pi", available: true }, { id: "antigravity-pro", displayName: "Antigravity", available: true }];
  const models: Record<string, unknown> = {
    pi: { models: [
      { model: "deepseek-v9", displayName: "DeepSeek", isDefault: true, defaultReasoningEffort: "max", supportedReasoningEfforts: ["max", "high", "low"] },
      { model: "m2", displayName: "Model 2" }, { model: "m3", displayName: "Model 3" },
      { model: "m4", displayName: "Model 4" }, { model: "m5", displayName: "Model 5" }, { model: "m6", displayName: "Model 6" },
    ] },
    "antigravity-pro": { models: [{ model: "gemini-4-hydrogen", displayName: "Gemini", isDefault: true, defaultReasoningEffort: "xhigh", supportedReasoningEfforts: ["xhigh"] }] },
  };
  const skills = [
    { name: "oil-frontend", description: "frontend work" },
    { name: "technical-writing", description: "docs and prose" },
    { name: "spec-helper", description: "OpenSpec helper" },
    { name: "poteto-mode", description: "orchestrator" },
  ];
  const sdk = {
    threads: { get: async () => ({ environmentId: "env_sample0001", projectId: "proj_sample0001" }) },
    environments: {
      get: async ({ environmentId }: { environmentId: string }) => environments.find((env) => env.id === environmentId) ?? null,
      list: async ({ projectId }: { projectId?: string } = {}) => {
        bump("environments.list");
        return environments.filter((env) => projectId === undefined || env.projectId === projectId);
      },
    },
    projects: {
      list: async () => { bump("projects.list"); return projects; },
      get: async ({ projectId }: { projectId: string }) => { bump("projects.get"); return projects.find((project) => project.id === projectId) ?? null; },
    },
    hosts: { list: async () => { bump("hosts.list"); return hosts; } },
    providers: {
      list: async () => { bump("providers.list"); return providers; },
      models: async ({ providerId }: { providerId: string }) => { bump("providers.models"); return models[providerId] ?? { models: [] }; },
    },
    skills: {
      list: async ({ projectId }: { projectId: string }) => {
        bump("skills.list");
        bump(`skills.list:${projectId}`);
        return { skills };
      },
    },
  };
  return { sdk, calls };
}

function createAciRuntime(options: { sdk?: unknown; host?: Partial<WorkflowHostPort> } = {}) {
  const dataDir = tempDir("wh-aci-data-");
  const { bb, state } = createMockBb(dataDir, options.sdk);
  const clock = createVirtualClock();
  const baseHost = createFakeHost(clock, "/repos/acme-app");
  const host: WorkflowHostPort = {
    ...baseHost,
    openspecOp: async (input) => input.op === "list"
      ? {
        ok: true, op: "list", archivedPath: null, openspecRoot: "/repos/acme-app/openspec",
        changes: [{ id: "add-export", path: "/repos/acme-app/openspec/changes/add-export", archived: false, hasProposal: true, hasDesign: false, hasTasks: true, specFiles: [], tasks: { total: 1, completed: 0, open: 1 } }],
      }
      : { ok: true, op: input.op, archivedPath: null },
    ...(options.host ?? {}),
  };
  const runtime = createWorkflowServerRuntime({
    bb, dataDir, host, threads: createFakeThreads(), skills: createFakeSkills(), clock,
    hash: createHashPort(), startupReconcileDelayMs: 0, defaultHostId: "host_sample0001",
  });
  return { runtime, state, dataDir, clock, bb };
}

function toolText(result: unknown): string {
  if (typeof result === "string") return result;
  const record = result as { content?: { text?: string }[] };
  return (record.content ?? []).map((part) => part.text ?? "").join("");
}
function toolCtx(threadId = "thr_sample0001", projectId = "proj_sample0001") {
  return { threadId, projectId, signal: new AbortController().signal };
}
function tool(state: MockState, name: string): RegisteredTool {
  const found = state.tools.get(name);
  assert.ok(found, `missing tool ${name}`);
  return found;
}
const readCaller = { kind: "rpc" as const, callerVerifiedUi: false, projectId: "proj_sample0001" };
const verifiedClient = { experimental_caller: { kind: "client" }, experimental_user: { id: "user_sample0001" }, experimental_signal: new AbortController().signal };

async function seedRunWithExecution(runtime: WorkflowServerRuntime) {
  const created = await runtime.createRunFromPreset({
    presetId: "tdd-bugfix", projectId: "proj_sample0001", projectKey: "acme-app",
    hostId: "host_sample0001", environmentId: "env_sample0001", environmentPath: "/repos/acme-app",
    baseBranch: "main", originThreadId: "thr_sample0001",
    runInput: { task: "fix the importer regression", changeId: "change-export" },
  });
  const now = Date.now();
  await runtime.store.insertNodeExecution({
    id: "exec_aci0001", runId: created.runId, nodeId: "repro_and_fix", parentExecId: null, itemKey: null,
    visitIndex: 0, attempt: 0, fence: 1, status: "running", routeTo: null, threadId: "thr_sample0100",
    spawnNonce: null, providerId: "pi", model: "deepseek-v9", vendorFamily: "deepseek", quotaPoolKey: null,
    workspaceMode: "scoped_inplace", workspacePath: "/repos/acme-app", allowedScope: ["src/**"],
    beforeFingerprint: null, afterFingerprint: null, postSubmitHashes: null, snapshotSha: null,
    reuseCount: 0, output: null, error: null, startedAt: now, finishedAt: null,
  });
  await runtime.store.putArtifact({
    id: "artifact_sample0001", runId: created.runId, nodeExecId: null, kind: "finding",
    artifactKey: "fnd_sample0001", status: "open", payload: "short payload", createdAt: now, updatedAt: now,
  });
  return created;
}

describe("agent ACI inspector and formatter", () => {
  it("1. wh_inspect returns compact TOON/plain text for every target without dropping nodes[]", async () => {
    const sdkFixture = createCatalogSdk();
    const { runtime, state } = createAciRuntime({ sdk: sdkFixture.sdk });
    try {
      const created = await seedRunWithExecution(runtime);
      const inspect = tool(state, "wh_inspect");
      const targets = [
        { target: "runs" }, { target: "run", id: created.runId }, { target: "presets" },
        { target: "preset", id: "tdd-bugfix" }, { target: "packs" }, { target: "catalog" },
        { target: "artifact", runId: created.runId, id: "artifact_sample0001" },
        { target: "policy" }, { target: "profiles" },
      ] as const;
      const texts = new Map<string, string>();
      for (const input of targets) {
        const result = await inspect.execute(input, toolCtx()) as { isError?: boolean };
        assert.notEqual(result.isError, true, `inspect ${input.target} failed: ${toolText(result)}`);
        const text = toolText(result);
        texts.set(input.target, text);
        assert.ok(text.length < 1_500, `${input.target} too large: ${text.length}\n${text}`);
        assert.doesNotMatch(text, /\{\s*"/u, `${input.target} leaked raw JSON wrapper`);
        assert.doesNotMatch(text, /\b[0-9a-f]{64}\b/u, `${input.target} leaked a full sha256 hash`);
        assert.doesNotMatch(text, /\b1[0-9]{12}\b/u, `${input.target} leaked raw epoch ms`);
      }
      assert.match(texts.get("runs") ?? "", /^runs\[1\/1\]\{runId,status,preset,ver,baseSha,title\}:/u);
      assert.match(texts.get("runs") ?? "", new RegExp(created.runId, "u"));
      const runText = texts.get("run") ?? "";
      assert.match(runText, new RegExp(`^run: ${created.runId} \\[awaiting_graph_approval\\] TDD Bugfix`, "mu"));
      assert.match(runText, /^git: main @ - \| graph: v1 \(\d+ nodes: repro_and_fix -> /mu);
      assert.match(runText, /^task: fix the importer regression \(changeId=change-export\)$/mu);
      assert.match(runText, /^nodes\[1\]\{nodeId,item,status,model,error,thread\}:$/mu);
      assert.match(runText, /^  repro_and_fix \| - \| running \| pi\/deepseek-v9 \| - \| thr_sample0100$/mu);
      assert.match(runText, /next: format="detailed" for full graph\/input/u);
      assert.match(texts.get("presets") ?? "", /^presets\[5\]\{id,scope,nodes,title,note\}:/mu);
      assert.match(texts.get("presets") ?? "", /tdd-bugfix \| builtin \|/u);
      const presetText = texts.get("preset") ?? "";
      assert.match(presetText, /^preset: tdd-bugfix \[builtin\] TDD Bugfix$/mu);
      assert.match(presetText, /^nodes\[\d+\]\{id,kind,profile,workspace,skills,label\}:$/mu);
      assert.match(presetText, /repro_and_fix \| agent \| coder_fast \| scoped_inplace \| tdd,principle-prove-it-works \|/u);
      assert.match(texts.get("packs") ?? "", /^packs\[5\]\{id,scope,mode,profile,workspace,skills,title\}:/mu);
      assert.match(texts.get("packs") ?? "", /research \| builtin \| inline \| researcher \| repo_tree_readonly \|/u);
      const catalogText = texts.get("catalog") ?? "";
      assert.match(catalogText, /^openspec_root: \/repos\/acme-app\/openspec$/mu);
      assert.match(catalogText, /^openspec_changes\(1\): add-export$/mu);
      assert.match(catalogText, /^projects\[1\]\{id,name,defaultPath\}:$/mu);
      assert.match(catalogText, /proj_sample0001 \| acme-app \| \/repos\/acme-app/u);
      assert.match(catalogText, /^providers\[2\]\{id,available,models\}:$/mu);
      assert.match(catalogText, /pi \| true \| 6: deepseek-v9, m2, m3, m4, m5 \(\+1 more\)/u);
      assert.match(catalogText, /^skills_atomic\(3\/3\): oil-frontend, technical-writing, spec-helper$/mu);
      assert.match(catalogText, /^skills_orchestrator\(1\): poteto-mode$/mu);
      const artifactText = texts.get("artifact") ?? "";
      assert.match(artifactText, /^artifact: artifact_sample0001 \[finding\/open\] fnd_sample0001$/mu);
      assert.match(artifactText, /^run: .* \| node: -$/mu);
      assert.match(artifactText, /short payload/u);
      const policyText = texts.get("policy") ?? "";
      assert.match(policyText, /^policy: project=proj_sample0001 \| caps: nodes=48/u);
      assert.match(policyText, /^gates: fast=\[-\] \| milestone=\[-\] \| holdout=\[-\]$/mu);
      assert.match(policyText, /^protected: package-lock.json/mu);
      assert.match(policyText, /^ui_only: approve_graph/mu);
      assert.match(texts.get("profiles") ?? "", /^profiles\[6\]\{id,label,cascade\}:/mu);
      assert.match(texts.get("profiles") ?? "", /coder_fast \| Fast coder \| pi\/deepseek-v4\.1-flash-free/u);
    } finally { runtime.dispose(); state.db.close(); }
  });

  it("2. detailed reads and large artifacts spill to <dataDir>/spills with bounded pruning", async () => {
    const sdkFixture = createCatalogSdk();
    const { runtime, state, dataDir } = createAciRuntime({ sdk: sdkFixture.sdk });
    try {
      const created = await runtime.createRunFromPreset({
        presetId: "tdd-bugfix", projectId: "proj_sample0001", projectKey: "acme-app",
        hostId: "host_sample0001", environmentId: "env_sample0001", environmentPath: "/repos/acme-app",
        baseBranch: "main", runInput: { task: "x".repeat(9000) },
      });
      const inspect = tool(state, "wh_inspect");
      const detailed = await inspect.execute({ target: "run", id: created.runId, format: "detailed" }, toolCtx()) as { isError?: boolean };
      assert.notEqual(detailed.isError, true);
      const detailedText = toolText(detailed);
      const runHandle = /full_payload: (.+) \(\d+(?:\.\d+)? KB\) — inspect selectively with read_file\(StartLine, EndLine\)/u.exec(detailedText);
      assert.ok(runHandle?.[1], detailedText);
      assert.ok(runHandle[1].startsWith(path.join(dataDir, "spills")), runHandle[1]);
      assert.equal(existsSync(runHandle[1]), true);
      const spilledRun = JSON.parse(readFileSync(runHandle[1], "utf8")) as { run: { runId: string }; nodes: unknown[] };
      assert.equal(spilledRun.run.runId, created.runId);
      assert.ok(Array.isArray(spilledRun.nodes));

      await runtime.store.putArtifact({
        id: "artifact_big0001", runId: created.runId, nodeExecId: null, kind: "report",
        artifactKey: "report_big", status: "open", payload: "z".repeat(5200), createdAt: 1, updatedAt: 1,
      });
      const artifact = await inspect.execute({ target: "artifact", runId: created.runId, id: "artifact_big0001" }, toolCtx()) as { isError?: boolean };
      const artifactText = toolText(artifact);
      assert.match(artifactText, /^artifact: artifact_big0001 \[report\/open\] report_big$/mu);
      assert.match(artifactText, /summary: 5200 chars \(report\)/u);
      const artifactHandle = /full_payload: (.+) \(\d+(?:\.\d+)? KB\)/u.exec(artifactText);
      assert.ok(artifactHandle?.[1], artifactText);
      assert.ok(artifactHandle[1].startsWith(path.join(dataDir, "spills")));
      assert.equal(readFileSync(artifactHandle[1], "utf8").length, 5200);

      const pruneDir = tempDir("wh-aci-prune-");
      for (let index = 0; index < 45; index += 1) {
        const text = spillPayload(`payload-${index}-${"q".repeat(5000)}`, pruneDir, `prune-${index}`);
        assert.match(text, /^full_payload: /u);
      }
      assert.equal(readdirSync(path.join(pruneDir, "spills")).length, 40);
    } finally { runtime.dispose(); state.db.close(); }
  });

  it("3. catalog.list slices SDK reads, filters skills, and preserves UI project visibility", async () => {
    const sdkFixture = createCatalogSdk();
    const { runtime, state } = createAciRuntime({ sdk: sdkFixture.sdk });
    const resetCalls = () => { for (const key of Object.keys(sdkFixture.calls)) delete sdkFixture.calls[key]; };
    try {
      resetCalls();
      const openspec = await runtime.executeAction("catalog.list", { sections: ["openspec"], repoPath: "/repos/acme-app" }, readCaller) as {
        openspecChanges: string[]; openspecRoot?: string; projects: unknown[]; providers: unknown[]; skills: unknown[];
      };
      assert.deepEqual(openspec.openspecChanges, ["add-export"]);
      assert.equal(openspec.openspecRoot, "/repos/acme-app/openspec");
      assert.deepEqual(openspec.projects, []);
      assert.deepEqual(openspec.providers, []);
      assert.deepEqual(openspec.skills, []);
      for (const key of ["projects.list", "projects.get", "environments.list", "hosts.list", "providers.list", "providers.models", "skills.list"]) {
        assert.equal(sdkFixture.calls[key] ?? 0, 0, `unexpected SDK call ${key}`);
      }

      resetCalls();
      const docs = await runtime.executeAction("catalog.list", { sections: ["skills"], projectId: "proj_sample0001", skillQuery: "docs" }, readCaller) as { skills: { name: string }[] };
      assert.deepEqual(docs.skills.map((skill) => skill.name), ["technical-writing"]);
      assert.equal(sdkFixture.calls["skills.list"], 1);
      assert.equal(sdkFixture.calls["projects.list"] ?? 0, 0);
      assert.equal(sdkFixture.calls["environments.list"] ?? 0, 0);
      assert.equal(sdkFixture.calls["providers.list"] ?? 0, 0);
      resetCalls();
      const byName = await runtime.executeAction("catalog.list", { sections: ["skills"], projectId: "proj_sample0001", skillQuery: "POTETO" }, readCaller) as { skills: { name: string }[] };
      assert.deepEqual(byName.skills.map((skill) => skill.name), ["poteto-mode"]);

      const allProjects = await runtime.executeAction("catalog.list", { projectId: "proj_sample0001" }, readCaller) as { projects: { id: string }[] };
      assert.equal(allProjects.projects.length, 2);
      const compactProjects = await runtime.executeAction("catalog.list", { compact: true, projectId: "proj_sample0001" }, readCaller) as { projects: { id: string }[] };
      assert.deepEqual(compactProjects.projects.map((project) => project.id), ["proj_sample0001"]);
    } finally { runtime.dispose(); state.db.close(); }
  });
});

describe("agent ACI launch and control", () => {
  it("4. wh_launch auto-binds project/workspace/thread, rejects projectPolicy, and warns without echoing the graph", async () => {
    const sdkFixture = createCatalogSdk();
    const { runtime, state } = createAciRuntime({ sdk: sdkFixture.sdk });
    try {
      const launch = tool(state, "wh_launch");
      const result = await launch.execute({ mode: "preset", presetId: "tdd-bugfix", task: "fix the importer" }, toolCtx()) as { isError?: boolean };
      assert.notEqual(result.isError, true, toolText(result));
      const text = toolText(result);
      assert.match(text, /^created: run_[a-z0-9_]+ \[awaiting_graph_approval\]$/mu);
      assert.match(text, /^title: TDD Bugfix$/mu);
      assert.match(text, /^entry: repro_and_fix \| nodes: \d+ \| violations: 0$/mu);
      assert.match(text, /^warn: missing project gates \[(?:fast, milestone|milestone, fast)\] — run wh_control\(action="detect_gates"\)/mu);
      assert.match(text, /^next: human must approve in BB UI canvas$/mu);
      assert.doesNotMatch(text, /"schemaVersion"|"nodes"\s*:/u);
      assert.ok(text.length < 1_000);
      const runId = /^created: (run_[a-z0-9_]+)/mu.exec(text)?.[1];
      assert.ok(runId);
      const run = await runtime.getRunOrThrow(runId);
      assert.equal(run.projectId, "proj_sample0001");
      assert.equal(run.environmentPath, "/repos/acme-app");
      assert.equal(run.originThreadId, "thr_sample0001");

      const before = runtime.store.listRunsSync().length;
      const rejected = await launch.execute({
        mode: "synthesize", task: "fix", projectPolicy: { allowRelaxation: true },
      }, toolCtx()) as { isError?: boolean };
      assert.equal(rejected.isError, true);
      const rejectedText = toolText(rejected);
      assert.match(rejectedText, /^Error \(INVALID_INPUT\):/u);
      assert.match(rejectedText, /projectPolicy/u);
      assert.match(rejectedText, /\nHint: /u);
      assert.equal(runtime.store.listRunsSync().length, before);

      const packLaunch = await launch.execute({ mode: "node_pack", packId: "research", task: "research this repo" }, toolCtx()) as { isError?: boolean };
      assert.notEqual(packLaunch.isError, true, toolText(packLaunch));
      assert.match(toolText(packLaunch), /^created: run_[a-z0-9_]+ \[awaiting_graph_approval\]$/mu);
      assert.match(toolText(packLaunch), /^next: human must approve in BB UI canvas$/mu);

      const synthSpec = WorkflowSpecSchema.parse({
        schemaVersion: 1, id: "synth-sample", title: "Synth sample",
        steps: [{ kind: "agent", id: "inspect_only", label: "Inspect", profile: "researcher", skills: [], workspaceMode: "repo_tree_readonly", inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "Inspect only." }],
      });
      const synthLaunch = await launch.execute({ mode: "synthesize", task: "inspect", spec: synthSpec }, toolCtx()) as { isError?: boolean };
      assert.notEqual(synthLaunch.isError, true, toolText(synthLaunch));
      assert.match(toolText(synthLaunch), /^title: Synth sample$/mu);
      const synthRunId = /^created: (run_[a-z0-9_]+)/mu.exec(toolText(synthLaunch))?.[1];
      assert.ok(synthRunId);
      const synthRun = await runtime.getRunOrThrow(synthRunId);
      assert.equal(synthRun.graph.nodes[0]?.id, "inspect_only");
    } finally { runtime.dispose(); state.db.close(); }
  });

  it("5. wh_control runs lifecycle, gates, and project maintenance while refusing UI-only decisions and relaxation", async () => {
    const sdkFixture = createCatalogSdk();
    const repo = tempDir("wh-aci-gates-");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "acme-app", scripts: { lint: "biome check .", typecheck: "tsc --noEmit", build: "vite build" } }));
    const { runtime, state } = createAciRuntime({
      sdk: sdkFixture.sdk,
      host: {
        ...createFakeHost(createVirtualClock(), "/repos/acme-app"),
        detectProjectGates: async (input) => detectProjectGates(input),
      },
    });
    try {
      const control = tool(state, "wh_control");
      assert.deepEqual([...state.tools.keys()].sort(), ["wh_control", "wh_inspect", "wh_launch", "wh_request_gate", "wh_status", "wh_submit_node"]);
      for (const forbidden of ["run.approve_graph", "gate.approve", "gate.reject", "gate.answer", "artifact.waive"]) {
        const blocked = await control.execute({ action: forbidden, runId: "run_sample0001" }, toolCtx()) as { isError?: boolean };
        assert.equal(blocked.isError, true, forbidden);
        assert.match(toolText(blocked), /^Error \(INVALID_INPUT\):/u);
      }

      const detected = await control.execute({ action: "detect_gates", repoPath: repo }, toolCtx()) as { isError?: boolean };
      assert.notEqual(detected.isError, true, toolText(detected));
      assert.equal(toolText(detected), "gates_detected: fast=[npm run typecheck, npm run lint] | milestone=[npm run build] | holdout=[] | from=[package.json]");

      const setGates = await control.execute({
        action: "set_project_gates", gates: { fast: ["npm run typecheck", "npm run lint"], milestone: ["npm run build"] },
      }, toolCtx()) as { isError?: boolean };
      assert.notEqual(setGates.isError, true, toolText(setGates));
      assert.equal(toolText(setGates), "project_gates_set: fast=[npm run typecheck, npm run lint] | milestone=[npm run build] | holdout=[]");
      const stored = runtime.getProjectPolicy("proj_sample0001");
      assert.deepEqual(stored?.gates, { fast: ["npm run typecheck", "npm run lint"], milestone: ["npm run build"] });
      assert.equal(stored?.allowRelaxation, undefined);
      assert.equal(stored?.protectedGlobs, undefined);
      assert.equal(stored?.uiOnlyGateKinds, undefined);

      const clearAttempt = await control.execute({ action: "set_project_gates", gates: { fast: [] } }, toolCtx()) as { isError?: boolean };
      assert.equal(clearAttempt.isError, true);
      assert.match(toolText(clearAttempt), /^Error \(FORBIDDEN_POLICY_RELAXATION\):/u);
      assert.match(toolText(clearAttempt), /Hint: /u);
      assert.deepEqual(runtime.getProjectPolicy("proj_sample0001")?.gates?.fast, ["npm run typecheck", "npm run lint"]);

      await state.rpcHandlers["policyUpdate"]?.(
        { scope: "project", projectId: "proj_sample0001", project: { allowRelaxation: true, gates: { fast: ["npm test"] } } },
        verifiedClient,
      );
      const relaxAttempt = await control.execute({ action: "set_project_gates", gates: { fast: ["npm run lint"] } }, toolCtx()) as { isError?: boolean };
      assert.equal(relaxAttempt.isError, true);
      assert.match(toolText(relaxAttempt), /^Error \(FORBIDDEN_POLICY_RELAXATION\):/u);
      assert.deepEqual(runtime.getProjectPolicy("proj_sample0001")?.gates?.fast, ["npm test"]);

      const created = await runtime.createRunFromPreset({
        presetId: "tdd-bugfix", projectId: "proj_sample0001", projectKey: "acme-app",
        hostId: "host_sample0001", environmentId: "env_sample0001", environmentPath: "/repos/acme-app",
        baseBranch: "main", runInput: { task: "lifecycle smoke" },
      });
      await state.rpcHandlers["runApproveGraph"]?.({ runId: created.runId, graphHash: created.graphHash }, verifiedClient);
      const started = await control.execute({ action: "start", runId: created.runId }, toolCtx()) as { isError?: boolean };
      assert.notEqual(started.isError, true, toolText(started));
      assert.match(toolText(started), new RegExp(`^run ${created.runId}: `, "u"));
      const paused = await control.execute({ action: "pause", runId: created.runId, reason: "smoke" }, toolCtx()) as { isError?: boolean };
      assert.notEqual(paused.isError, true, toolText(paused));
      assert.equal(toolText(paused), `run ${created.runId}: paused`);
      const resumed = await control.execute({ action: "resume", runId: created.runId }, toolCtx()) as { isError?: boolean };
      assert.notEqual(resumed.isError, true, toolText(resumed));
      assert.match(toolText(resumed), new RegExp(`^run ${created.runId}: `, "u"));
      const cancelled = await control.execute({ action: "cancel", runId: created.runId, reason: "done" }, toolCtx()) as { isError?: boolean };
      assert.equal(toolText(cancelled), `run ${created.runId}: cancelled`);
      const retry = await control.execute({ action: "retry_node", runId: created.runId, nodeId: "repro_and_fix" }, toolCtx()) as { isError?: boolean };
      assert.equal(toolText(retry), `run ${created.runId}: retry_node rejected`);

      const validGraph = compileWorkflowSpec(WorkflowSpecSchema.parse({
        schemaVersion: 1, id: "valid-sample", title: "Valid sample",
        steps: [{ kind: "agent", id: "inspect_only", label: "Inspect", profile: "researcher", skills: [], workspaceMode: "repo_tree_readonly", inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "Inspect only." }],
      }));
      const validated = await control.execute({ action: "validate_graph", graph: validGraph }, toolCtx()) as { isError?: boolean };
      assert.equal(toolText(validated), "graph_valid: ok (0 violations)");
    } finally { runtime.dispose(); state.db.close(); }
  });

  it("6. plain-text errors carry actionable hints and list available ids", async () => {
    const sdkFixture = createCatalogSdk();
    const { runtime, state } = createAciRuntime({ sdk: sdkFixture.sdk });
    try {
      const inspect = tool(state, "wh_inspect");
      const missingPreset = await inspect.execute({ target: "preset", id: "missing-preset" }, toolCtx()) as { isError?: boolean };
      assert.equal(missingPreset.isError, true);
      const presetText = toolText(missingPreset);
      assert.match(presetText, /^Error \(PRESET_NOT_FOUND\): missing-preset\nHint: available presets: .*tdd-bugfix/u);
      assert.doesNotMatch(presetText, /^\{/u);

      const missingPack = await inspect.execute({ target: "pack", id: "missing-pack" }, toolCtx()) as { isError?: boolean };
      assert.equal(missingPack.isError, true);
      assert.match(toolText(missingPack), /^Error \(NODE_PACK_NOT_FOUND\): missing-pack\nHint: available packs: .*research/u);

      const launch = tool(state, "wh_launch");
      const noPresetId = await launch.execute({ mode: "preset", task: "x" }, toolCtx()) as { isError?: boolean };
      assert.equal(noPresetId.isError, true);
      assert.match(toolText(noPresetId), /^Error \(INVALID_INPUT\): missing required field "presetId"\nHint: .*wh_inspect\(target="presets"\)/u);

      const control = tool(state, "wh_control");
      const noRun = await control.execute({ action: "pause" }, toolCtx()) as { isError?: boolean };
      assert.equal(noRun.isError, true);
      assert.match(toolText(noRun), /^Error \(INVALID_INPUT\): missing required field "runId"\nHint: call wh_inspect\(target="runs"\)/u);
    } finally { runtime.dispose(); state.db.close(); }
  });
});

describe("agent ACI skill and mentions", () => {
  it("7. SKILL.md stays compact", () => {
    const file = new URL("../skills/workflow-harness/SKILL.md", import.meta.url);
    const text = readFileSync(file, "utf8");
    const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
    const bytes = Buffer.byteLength(text, "utf8");
    assert.ok(lines <= 55, `SKILL.md has ${lines} lines`);
    assert.ok(bytes <= 3_200, `SKILL.md has ${bytes} bytes`);
    assert.match(text, /wh_inspect/u);
    assert.match(text, /wh_launch/u);
    assert.match(text, /wh_control/u);
    assert.match(text, /builtin < global < project_external < project_repo/u);
  });

  it("8. inline mentions budget all 6 skills fairly; preset and engine blocks use the new tools with no legacy leftovers", async () => {
    const dataDir = tempDir("wh-aci-mention-");
    const { bb } = createMockBb(dataDir);
    const repoHost = {
      readRepoPresets: async () => ({ presets: [] }),
      writeRepoPreset: async () => ({ path: "/repos/acme-app/.bb/workflows/x.json", created: true }),
      deleteRepoPreset: async () => ({ deleted: true }),
    };
    const nodePackStore = createNodePackStore({ dataDir, host: repoHost as never });
    const presetStore = createPresetStore({ dataDir, host: repoHost as never });
    const skillNames = ["s1", "s2", "s3", "s4", "s5", "s6"];
    const skills: WorkflowSkillPort = {
      async resolveSkills(request: SkillResolutionRequest) {
        return request.names.map((name) => ({ name, path: `/skills/${name}/SKILL.md`, body: `${name} body ${"x".repeat(4200)}` }));
      },
    };
    await nodePackStore.saveNodePack({
      id: "six-skills", title: "Six Skills", description: "six atomic skills", scope: "global", executionMode: "inline",
      node: {
        kind: "agent", id: "six", label: "Six skill probe", profile: "researcher", skills: skillNames,
        workspaceMode: "repo_tree_readonly", inputs: [{ as: "task", source: { kind: "run_input" } }], instructions: "Apply all six skills.",
      } as never,
    });
    const provider = createWorkflowMentionProvider({
      bb, nodePackStore, presetStore, skills, getDefaultProjectKey: () => "acme-app",
    });
    const inline = await provider.resolve("node:global:six-skills");
    assert.ok(inline.context.length <= 16_000, `inline context is ${inline.context.length} chars`);
    for (const [index, name] of skillNames.entries()) {
      assert.match(inline.context, new RegExp(`## 随包技能 ${index + 1}/6：${name}`, "u"));
      assert.match(inline.context, new RegExp(`read_file: /skills/${name}/SKILL\\.md`, "u"));
    }
    assert.equal((inline.context.match(/已按预算截断/gu) ?? []).length, 6);

    const presetContext = (await provider.resolve("preset:builtin:research-rfc")).context;
    assert.match(presetContext, /wh_launch\(\{ "mode": "preset", "presetId": "research-rfc"/u);
    assert.match(presetContext, /"startFromNodeId": "<下方可起跑节点id>"/u);
    assert.match(presetContext, /"mode": "node_pack", "presetId": "research-rfc"/u);
    assert.match(presetContext, /"mode": "synthesize"/u);
    const engineContext = (await provider.resolve("node-run:builtin:research")).context;
    assert.match(engineContext, /wh_launch\(\{ "mode": "node_pack", "packId": "research"/u);
    assert.match(engineContext, /wh_inspect\(\{ "target": "run", "id": "<runId>" \}\)/u);
    const liftedContext = (await provider.resolve("preset-node-run:builtin:research-rfc:rfc_synthesis")).context;
    assert.match(liftedContext, /wh_launch\(\{ "mode": "node_pack", "presetId": "research-rfc"/u);
    assert.match(liftedContext, /"nodeId": "rfc_synthesis"/u);

    const legacyPattern = new RegExp(["wh", "call"].join("_"), "u");
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const checkedExtensions = new Set([".ts", ".tsx", ".md", ".json", ".mjs"]);
    const skipped = new Set(["node_modules", "dist", ".git", "coverage", "bb-ui"]);
    const offenders: string[] = [];
    const scan = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (skipped.has(entry.name)) continue;
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) { scan(full); continue; }
        if (entry.name === "package-lock.json" || !checkedExtensions.has(path.extname(entry.name))) continue;
        if (legacyPattern.test(readFileSync(full, "utf8"))) offenders.push(path.relative(root, full));
      }
    };
    scan(root);
    assert.deepEqual(offenders, []);
  });
});
